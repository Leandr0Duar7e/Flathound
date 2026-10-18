// Injected into the reader tab, once per group page. It only reads what Facebook has already
// rendered on screen: no clicks, no requests, no changes to the page. Runs in the extension's
// isolated world, so the page's own scripts can't see it.
(() => {
  if (globalThis.__hhCollect) return;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);

  // Warnings that mean "stop everything" (English + Portuguese UI).
  const DANGER = new RegExp([
    'temporarily blocked', 'temporariamente bloquead', 'bloquead[oa] temporariamente',
    'going too fast', 'demasiado (depressa|rápido)', 'rápido demais',
    'automated behaviou?r', 'comportamento automatizado', 'we suspect', 'suspeitamos',
    "confirm (that )?it'?s you", 'confirm your identity', 'confirm(ar|a|e) (a )?(tua|sua) identidade',
    'your account (has been|is|was) (locked|suspended|restricted|disabled)',
    '(tua|sua) conta (foi|está) (bloqueada|suspensa|restringida|desativada)',
    'security check', 'verificação de segurança',
  ].join('|'), 'i');

  const SEE_MORE = /^(see more|ver mais|ver más|visa mer|se mer|voir plus)$/i;
  const SEE_MORE_TAIL = /\s*…?\s*(see more|ver mais|ver más|visa mer|se mer)\s*$/i;
  const UI_LINE = /^(like|comment|share|reply|send|follow|join|gosto|comentar|partilhar|compartilhar|responder|enviar|seguir|aderir|·)$/i;
  const TIME_LINE = /^(há\s+)?(cerca de\s+|about\s+)?(\d+|uma?|an?)\s*(s|seg|segundos?|seconds?|min|mins|minutos?|minutes?|h|hrs?|horas?|hours?|d|dias?|days?|sem|semanas?|w|weeks?)(\s+ago)?$|^(ontem|yesterday|agora mesmo|agora|just now)\b/i;

  function groupName() {
    return document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*\|\s*Facebook\s*$/i, '').trim();
  }

  function dangerCheck() {
    if (/\/checkpoint\/|\/login(\.php)?|\/recover\/|two_step_verification/.test(location.href)) {
      return `Facebook redirected to ${location.pathname}`;
    }
    if (document.querySelector('input[name="pass"]')) return 'Facebook is asking you to log in';
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].map(d => d.innerText).join('\n');
    const m = dialogs.match(DANGER);
    return m ? `Facebook showed a warning: "${m[0]}"` : null;
  }

  // Post id + clean permalink, read from links already in the page.
  function postRef(href) {
    let u;
    try { u = new URL(href); } catch { return null; }
    const slug = location.pathname.split('/')[2];
    let m = u.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/(\d+)/);
    if (m) return { id: m[2], link: `https://www.facebook.com/groups/${m[1]}/posts/${m[2]}/` };
    const fbid = u.searchParams.get('story_fbid') || u.searchParams.get('multi_permalinks');
    if (fbid && /^\d+$/.test(fbid)) return { id: fbid, link: `https://www.facebook.com/groups/${slug}/posts/${fbid}/` };
    m = (u.searchParams.get('set') || '').match(/^gm\.(\d+)$/);
    if (m) return { id: m[1], link: `https://www.facebook.com/groups/${slug}/posts/${m[1]}/` };
    return null;
  }

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // Fallback when Facebook's message container isn't marked: the outermost dir="auto" text blocks
  // of the post itself, skipping comments (nested articles), headers and the comment box.
  function fallbackText(unit, name) {
    const post = unit.querySelector('[role="article"]') || unit;
    const blocks = [];
    for (const d of post.querySelectorAll('div[dir="auto"]')) {
      if (post.matches('[role="article"]') && d.closest('[role="article"]') !== post) continue;
      if (d.closest('h2, h3, h4, form, [role="textbox"]')) continue;
      if (d.parentElement && d.parentElement.closest('div[dir="auto"]')) continue;
      const t = d.innerText.trim();
      if (t && t !== name && !UI_LINE.test(t) && !TIME_LINE.test(t)) blocks.push(t);
    }
    return blocks.join('\n');
  }

  // The poster's profile, from the link that's already on their name.
  function profileLink(nameEl) {
    const a = nameEl.querySelector('a[href]') || nameEl.closest('a[href]');
    let u;
    try { u = new URL(a.href); } catch { return ''; }
    if (!/(^|\.)facebook\.com$/.test(u.hostname)) return '';
    let m = u.pathname.match(/^\/groups\/[^/]+\/user\/(\d+)/);
    if (m) return `https://www.facebook.com/profile.php?id=${m[1]}`;
    if (u.pathname === '/profile.php' && /^\d+$/.test(u.searchParams.get('id') || '')) {
      return `https://www.facebook.com/profile.php?id=${u.searchParams.get('id')}`;
    }
    m = u.pathname.match(/^\/([A-Za-z0-9.]{3,})\/?$/);
    const reserved = ['groups', 'watch', 'marketplace', 'photo', 'photos', 'hashtag', 'events', 'pages', 'reel', 'stories'];
    return m && !reserved.includes(m[1]) ? `https://www.facebook.com/${m[1]}` : '';
  }

  // Badges Facebook prints between the name and the time ("New member", "Admin", "Top contributor"...).
  function headerBadges(unit, name) {
    const lines = unit.innerText.split('\n').map(s => s.trim()).filter(Boolean);
    const start = lines.indexOf(name);
    if (start < 0) return [];
    const badges = [];
    for (const line of lines.slice(start + 1, start + 8)) {
      if (TIME_LINE.test(line)) return [...new Set(badges)];
      if (line !== '·' && line !== name && line.length <= 40 && !UI_LINE.test(line)) badges.push(line);
    }
    return []; // no time line found: whatever we collected might be post text, so drop it
  }

  function timeText(unit) {
    for (const line of unit.innerText.split('\n').map(s => s.trim())) {
      if (TIME_LINE.test(line)) return line;
    }
    return '';
  }

  function parseUnit(unit) {
    if ((unit.innerText || '').trim().length < 15) return null; // loading skeleton or sort bar
    let ref = null;
    for (const a of unit.querySelectorAll('a[href]')) {
      if ((ref = postRef(a.href))) break;
    }
    const nameEl = unit.querySelector('[data-ad-rendering-role="profile_name"], h2, h3, h4');
    const name = nameEl ? nameEl.innerText.trim().split('\n')[0] : '';
    const msgEl = unit.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]');
    const text = (msgEl ? msgEl.innerText.trim() : fallbackText(unit, name)).replace(SEE_MORE_TAIL, '');
    if (!text && !ref) return null;
    const truncated = [...(msgEl || unit).querySelectorAll('[role="button"]')].some(b => SEE_MORE.test((b.innerText || '').trim()));
    const photos = [...unit.querySelectorAll('img')].filter(i => i.naturalWidth >= 150 && /scontent|fbcdn/.test(i.src)).length;
    return {
      key: ref ? ref.id : 'h' + hash(name + '|' + text.slice(0, 200)),
      name,
      profile: nameEl ? profileLink(nameEl) : '',
      badges: headerBadges(unit, name),
      time: timeText(unit),
      link: ref ? ref.link : '',
      text,
      truncated,
      photos,
      el: unit,
    };
  }

  // Minutes since a Facebook time label ("há 3 horas", "1 h", "há um dia"); null if unknown.
  function ageMinutes(label) {
    const t = (label || '').toLowerCase().trim();
    if (/^(agora|just now)/.test(t)) return 0;
    if (/^(ontem|yesterday)/.test(t)) return 1440;
    const m = t.match(/^(?:há\s+)?(?:cerca de\s+|about\s+)?(\d+|uma?|an?)\s*([a-zá]+)/);
    if (!m) return null;
    const n = /^\d+$/.test(m[1]) ? +m[1] : 1;
    if (/^(s|seg|segundos?|seconds?)$/.test(m[2])) return 0;
    if (/^(m|min|mins|minutos?|minutes?)$/.test(m[2])) return n;
    if (/^(h|hrs?|horas?|hours?)$/.test(m[2])) return n * 60;
    if (/^(d|dias?|days?)$/.test(m[2])) return n * 1440;
    if (/^(sem|semanas?|w|weeks?)$/.test(m[2])) return n * 10080;
    return null;
  }

  // Reads a group's newest posts down to where the last complete read ended, so nothing in between is missed:
  // - boundaryKeys: the posts at the top of the group at the last complete read
  // - boundaryAgeMin: minutes since that read (backup for when those posts were deleted)
  // - seenKeys: posts already sent; skipped, so a big burst can be caught up over several runs
  // - sinceAgeMin: without boundary posts, read everything posted within this many minutes (catch-up)
  globalThis.__hhCollect = async ({ boundaryKeys = [], boundaryAgeMin = null, seenKeys = [], sinceAgeMin = null,
                                    firstRunMax = 8, maxViewed = 60, maxScrolls = 45 } = {}) => {
    const t0 = Date.now();
    let feed = null;
    while (Date.now() - t0 < 20000) {
      const danger = dangerCheck();
      if (danger) return { status: 'alert', reason: danger, groupName: groupName() };
      feed = document.querySelector('[role="feed"]');
      if (feed && feed.querySelector('[role="article"]')) break;
      await sleep(500);
    }
    if (!feed) {
      const m = document.body.innerText.slice(0, 5000).match(DANGER);
      if (m) return { status: 'alert', reason: `Facebook showed a warning: "${m[0]}"`, groupName: groupName() };
      return { status: 'nofeed', groupName: groupName() };
    }
    if (document.visibilityState !== 'visible') return { status: 'hidden', groupName: groupName() };

    const boundary = new Set(boundaryKeys);
    const sent = new Set(seenKeys);
    const firstRun = boundary.size === 0 && sinceAgeMin == null;
    // Posts older than this are before the range we need (labels like "14 h" are rough, hence the slack).
    const oldAfterMin = boundary.size ? (boundaryAgeMin != null ? boundaryAgeMin + 180 : null)
                                      : (sinceAgeMin != null ? sinceAgeMin + 60 : null);
    const viewed = new Map();
    const skipped = new Set();
    let boundaryEl = null, complete = false, reason = '', oldInARow = 0;

    reading: for (let s = 0; ; s++) {
      for (const unit of feed.children) {
        const p = parseUnit(unit);
        if (!p || viewed.has(p.key) || skipped.has(p.key)) continue;
        if (boundary.has(p.key)) {
          boundaryEl = unit; complete = true; reason = 'reached the previous read';
          break reading;
        }
        // Two posts in a row clearly older than the range: done. (With boundary posts this is only a backup,
        // for when those posts were deleted.)
        const age = ageMinutes(p.time);
        if (oldAfterMin != null && age != null && age > oldAfterMin) {
          skipped.add(p.key);
          if (++oldInARow >= 2) {
            boundaryEl = unit; complete = true; reason = boundary.size ? 'reached posts older than the previous read' : 'reached the start of the catch-up';
            break reading;
          }
          continue;
        }
        oldInARow = 0;
        viewed.set(p.key, p);
        if (firstRun && viewed.size >= firstRunMax) { complete = true; reason = 'first read of this group'; break reading; }
        if (viewed.size >= maxViewed) { reason = `stopped after ${maxViewed} posts`; break reading; }
      }
      if (s >= maxScrolls) { reason = `stopped after ${maxScrolls} scrolls`; break; }
      const danger = dangerCheck();
      if (danger) return { status: 'alert', reason: danger, groupName: groupName() };
      window.scrollBy({ top: rand(550, 950), behavior: 'smooth' });
      await sleep(rand(2800, 6000));
      if (s % 10 === 9) await sleep(rand(6000, 14000)); // a longer pause now and then, like reading
    }

    // Posts still loading on an earlier pass get parsed late: restore page order, drop anything below the boundary.
    const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const ordered = [...viewed.values()]
      .filter(p => !boundaryEl || before(p.el, boundaryEl))
      .sort((a, b) => (before(a.el, b.el) ? -1 : 1));
    return {
      status: 'ok',
      groupName: groupName(),
      complete,
      reason,
      viewed: ordered.length,
      topKeys: ordered.slice(0, 5).map(p => p.key),
      posts: ordered.filter(p => !sent.has(p.key)).map(({ el, ...p }) => p),
    };
  };
})();

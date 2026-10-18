// HouseHunt Reader: a few times a day, visit each Facebook group (newest first) in one window,
// collect the posts that are new since the last run, and hand them to the local helper.
// Human pace, read-only, stops everything at the first sign of a Facebook warning.

const HOST = 'com.househunt.reader';
const SORT = '?sorting_setting=CHRONOLOGICAL';
// When to run is set in "schedule" in config.json and comes through the helper; this is used until it has answered.
const DEFAULT_SCHEDULE = {
  slots: [9 * 60, 14 * 60, 20 * 60],      // minutes after midnight, local time
  jitterMin: 30,                          // each slot shifts randomly by up to ±30 min
  dayStart: 8 * 60, dayEnd: 22 * 60 + 30,
  minGapMs: 3 * 3600e3,                   // never two scheduled runs within 3 h
};
const RETRY_MS = 20 * 60e3;               // window was hidden: try again in 20 min
const MAX_RETRIES = 6;
const GROUP_PAUSE_MS = [25e3, 60e3];      // between groups
const SETTLE_MS = [3e3, 6e3];             // after a page loads, before reading
const SEEN_KEPT = 300;                    // per group: posts already sent, so catch-up runs don't resend them

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = ([a, b]) => a + Math.random() * (b - a);
const shuffle = a => a.map(v => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(x => x[1]);

let running = false;

async function getState() {
  const s = await chrome.storage.local.get(['paused', 'pauseReason', 'stopKeys', 'groupState', 'lastRun', 'lastAttempt', 'nextRunAt', 'retries', 'schedule']);
  return { paused: false, stopKeys: {}, groupState: {}, retries: 0, schedule: DEFAULT_SCHEDULE, ...s };
}
const setState = patch => chrome.storage.local.set(patch);

function host(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST, msg, res => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(res);
    });
  });
}

// ---------- scheduling ----------

function nextSlot(after, { slots, jitterMin }) {
  const d = new Date(after);
  for (let day = 0; day < 3; day++) {
    for (const minutes of slots) {
      const jitter = Math.round((Math.random() * 2 - 1) * jitterMin);
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, 0, minutes + jitter).getTime();
      if (t > after + 60e3) return t;
    }
  }
}

async function scheduleAt(when) {
  await chrome.alarms.clear('run');
  await chrome.alarms.create('run', { when });
  await setState({ nextRunAt: when });
}

// config.json is read again each time the next run is planned, so a change applies from then on.
// If the helper can't answer, the schedule it sent last stays.
async function refreshSchedule() {
  try {
    const res = await host({ type: 'settings' });
    if (res && res.ok) await setState({ schedule: res.schedule });
  } catch {}
}

async function scheduleNext() {
  const { paused } = await getState();
  if (paused) {
    await chrome.alarms.clear('run');
    await setState({ nextRunAt: null });
    return;
  }
  await refreshSchedule();
  const { schedule } = await getState();
  await setState({ retries: 0 });
  await scheduleAt(nextSlot(Date.now(), schedule));
}

function inDaytime({ dayStart, dayEnd }, t = new Date()) {
  const m = t.getHours() * 60 + t.getMinutes();
  return m >= dayStart && m <= dayEnd;
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Nothing runs on a schedule until the user has watched a first run and pressed Resume.
  if (reason === 'install') {
    await setState({ paused: true, pauseReason: 'Not started yet. Press "Run now" for a first supervised run, then "Resume" to turn on the schedule.' });
  }
  await scheduleNext();
});
chrome.runtime.onStartup.addListener(async () => {
  const { nextRunAt } = await getState();
  // A run missed while Chrome was closed is caught up shortly after it opens again.
  if (nextRunAt && nextRunAt < Date.now()) await scheduleAt(Date.now() + 3 * 60e3);
  else if (!nextRunAt) await scheduleNext();
});

chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name !== 'run') return;
  const { paused, lastRun, schedule } = await getState();
  if (paused) return;
  // Alarms missed while the Mac slept fire on wake: run then, but only in daytime and not too often.
  if (!inDaytime(schedule) || (lastRun && Date.now() - lastRun.startedAt < schedule.minGapMs)) return scheduleNext();
  run('scheduled');
});

// ---------- the run ----------

function waitForComplete(tabId, timeout = 30e3) {
  return new Promise(resolve => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, timeout);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function collectIn(tabId, opts) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['collect.js'] });
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: o => globalThis.__hhCollect(o),
    args: [opts],
  });
  return res && res.result ? res.result : { status: 'error', reason: 'no result from page' };
}

// Runs inside Facebook's page, read-only. Facebook already sends the full text of every post to the browser
// (that's why "See more" expands instantly); this finds it in the page's memory for each post on screen.
// It only reads plain data properties: no clicks, no requests, no getters or function calls, no changes.
function readFullTexts() {
  const skeleton = t => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const out = [];
  const feed = document.querySelector('[role="feed"]');
  if (!feed) return out;
  for (const unit of feed.children) {
    const msgEl = unit.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]');
    if (!msgEl) continue;
    const prefix = skeleton(msgEl.innerText.replace(/…?\s*(see more|ver mais|ver más|visa mer|se mer)\s*$/i, '')).slice(0, 40);
    if (prefix.length < 15) continue;
    const fiberKey = Object.keys(msgEl).find(k => k.startsWith('__reactFiber$'));
    let fiber = fiberKey ? msgEl[fiberKey] : null;
    let best = '';
    let budget = 20000;
    const visited = new WeakSet();
    const visit = (v, depth) => {
      if (budget-- <= 0 || v == null) return;
      if (typeof v === 'string') {
        if (v.length > best.length && skeleton(v).startsWith(prefix)) best = v;
        return;
      }
      if (typeof v !== 'object' || depth > 6 || visited.has(v) || v instanceof Node) return;
      visited.add(v);
      for (const k of Object.keys(v)) {
        if (k === '_owner' || k === 'return' || k === 'child' || k === 'sibling' || k === 'stateNode') continue;
        const d = Object.getOwnPropertyDescriptor(v, k);
        if (d && 'value' in d) visit(d.value, depth + 1);
      }
    };
    for (let i = 0; fiber && i < 25; i++, fiber = fiber.return) {
      visit(fiber.memoizedProps, 0);
      let hook = fiber.memoizedState;
      for (let j = 0; hook && typeof hook === 'object' && j < 30; j++, hook = hook.next) visit(hook.memoizedState, 0);
    }
    if (best) out.push(best);
  }
  return out;
}

async function fullTextsIn(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readFullTexts });
    return (res && res.result) || [];
  } catch {
    return [];
  }
}

// Cut-off posts get their full text when the page's data has a longer text starting the same way.
function addFullTexts(posts, fulls) {
  const skeleton = t => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  for (const p of posts) {
    if (!p.truncated) continue;
    const start = skeleton(p.text).slice(0, 40);
    if (start.length < 15) continue;
    const hit = fulls.filter(f => f.length > p.text.length && skeleton(f).startsWith(start)).sort((a, b) => b.length - a.length)[0];
    if (hit) Object.assign(p, { text: hit, truncated: false, fullText: true });
  }
}

async function run(trigger) {
  if (running) return;
  running = true;
  // Extension API calls keep the service worker alive during the long pauses between groups.
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20e3);
  let win = null;
  let finished = false;
  try {
    const state = await getState();
    const cfg = await host({ type: 'config' });
    const groups = shuffle(cfg.groups);
    const startedAt = Date.now();

    // Don't grab focus while the user is typing; when they're away it's safe (and keeps the window visible).
    const idle = await chrome.idle.queryState(60);
    win = await chrome.windows.create({
      url: groups[0].url + SORT,
      focused: trigger === 'manual' || idle !== 'active',
      width: 1100,
      height: 950,
    });
    const tabId = win.tabs[0].id;

    const results = [];
    const groupState = { ...state.groupState };
    // One-time upgrade from the first version, which only kept the newest keys per group.
    for (const [url, keys] of Object.entries(state.stopKeys || {})) {
      if (!groupState[url]) groupState[url] = { boundary: keys, boundaryAt: state.lastRun ? state.lastRun.startedAt : Date.now(), seen: keys };
    }
    let alert = null, note = null;
    // One-time catch-up requested through the helper: every group is read back to that moment.
    // Saved right away, so groups a cut-short run didn't reach still catch up next time.
    if (cfg.catchUpSince) {
      for (const g of groups) groupState[g.url] = { boundary: [], boundaryAt: null, sinceAt: cfg.catchUpSince, seen: [] };
      await setState({ groupState, stopKeys: {} });
    }

    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (i > 0) {
        await sleep(rand(GROUP_PAUSE_MS));
        const loaded = waitForComplete(tabId);
        await chrome.tabs.update(tabId, { url: g.url + SORT });
        await loaded;
      } else {
        await waitForComplete(tabId);
      }
      await sleep(rand(SETTLE_MS));

      const gs = groupState[g.url] || { boundary: [], boundaryAt: null, seen: [] };
      const catchingUp = !gs.boundary.length && gs.sinceAt;
      const fullsAtTop = await fullTextsIn(tabId); // newest posts, before scrolling moves them off screen
      const res = await collectIn(tabId, {
        boundaryKeys: gs.boundary,
        boundaryAgeMin: gs.boundaryAt ? (Date.now() - gs.boundaryAt) / 60e3 : null,
        sinceAgeMin: catchingUp ? (Date.now() - gs.sinceAt) / 60e3 : null,
        seenKeys: gs.seen,
        ...(catchingUp ? { maxViewed: 100, maxScrolls: 70 } : {}),
      });

      if (res.status === 'alert') {
        alert = `${res.reason} (while opening "${res.groupName || g.url}")`;
        break;
      }
      if (res.status === 'hidden') {
        if (i === 0) {
          // Nothing read yet: retry the whole run later instead of reading blind.
          const { retries } = await getState();
          if (trigger !== 'manual' && retries < MAX_RETRIES) {
            await setState({ retries: retries + 1 });
            await scheduleAt(Date.now() + RETRY_MS);
          } else {
            await scheduleNext();
          }
          await setState({ lastAttempt: { at: Date.now(), result: 'window hidden, retrying later' } });
          return;
        }
        note = `Stopped after ${i} of ${groups.length} groups because the window got hidden; the rest will be read next run.`;
        break;
      }
      const collectedAt = Date.now();
      if (res.status === 'ok') {
        addFullTexts(res.posts, fullsAtTop.concat(await fullTextsIn(tabId)));
        // A complete read moves the boundary up to the current top; an incomplete one leaves it where it was,
        // so the next run keeps going down into the gap (skipping posts already sent).
        const seen = [...res.posts.map(p => p.key), ...gs.seen].slice(0, SEEN_KEPT);
        const top = res.topKeys.length ? res.topKeys : gs.boundary;
        groupState[g.url] = res.complete
          ? { boundary: top, boundaryAt: collectedAt, sinceAt: top.length ? null : collectedAt, seen }
          : { ...gs, seen };
      }
      results.push({ group: g, collectedAt, ...res });
    }

    await chrome.windows.remove(win.id).catch(() => {});
    win = null;

    if (alert) {
      await setState({ paused: true, pauseReason: alert });
      chrome.notifications.create('hh-alert', {
        type: 'basic',
        iconUrl: 'icon.png',
        title: 'HouseHunt paused',
        message: `${alert}. Automatic runs are stopped. Check Facebook yourself, then press Resume.`,
        requireInteraction: true,
      });
    }

    const finishedAt = Date.now();
    await host({ type: 'finish', run: { trigger, startedAt, finishedAt, alert, note }, results });
    finished = true;
    const posts = results.reduce((n, r) => n + (r.posts ? r.posts.length : 0), 0);
    await setState({ groupState, stopKeys: {}, lastRun: { startedAt, finishedAt, groups: results.length, posts, alert, note } });
  } catch (err) {
    await setState({ lastAttempt: { at: Date.now(), result: `error: ${err.message}` } });
  } finally {
    if (win) await chrome.windows.remove(win.id).catch(() => {});
    if (!finished) await host({ type: 'stop' }).catch(() => {}); // let the Mac sleep again
    clearInterval(keepAlive);
    running = false;
    const { nextRunAt } = await getState();
    if (!nextRunAt || nextRunAt <= Date.now()) await scheduleNext();
  }
}

// ---------- popup ----------

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    if (msg.cmd === 'runNow') run('manual');
    if (msg.cmd === 'pause') { await setState({ paused: true, pauseReason: 'Paused by you' }); await scheduleNext(); }
    if (msg.cmd === 'resume') { await setState({ paused: false, pauseReason: null }); await scheduleNext(); }
    reply({ ...(await getState()), running });
  })();
  return true;
});

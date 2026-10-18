const fmt = t => (t ? new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

function render(s) {
  document.getElementById('status').textContent = s.running ? 'Running…' : s.paused ? 'Paused' : 'Active';
  document.getElementById('next').textContent = s.paused ? '—' : fmt(s.nextRunAt);
  const l = s.lastRun;
  document.getElementById('last').textContent = l
    ? `${fmt(l.startedAt)} · ${l.posts} posts from ${l.groups} groups${l.note ? ' (partial)' : ''}`
    : '—';
  document.getElementById('attempt').textContent = s.lastAttempt ? `${fmt(s.lastAttempt.at)} · ${s.lastAttempt.result}` : '—';
  const alert = document.getElementById('alert');
  alert.hidden = !s.pauseReason;
  alert.textContent = s.pauseReason || '';
  document.getElementById('toggle').textContent = s.paused ? 'Resume' : 'Pause';
  document.getElementById('run').disabled = !!s.running;
}

const send = cmd => chrome.runtime.sendMessage({ cmd }).then(render);

document.getElementById('run').onclick = () => send('runNow').then(() => setTimeout(() => send('status'), 500));
document.getElementById('toggle').onclick = () => send(document.getElementById('toggle').textContent === 'Resume' ? 'resume' : 'pause');
send('status');

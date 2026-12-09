'use strict';
const readline = require('node:readline');

// Never allow data from names or logs to become terminal control sequences.
function plain(value) { return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' '); }
function fit(value, width) {
  const text = plain(value);
  return text.length > width ? text.slice(0, Math.max(0, width - 1)) + '…' : text.padEnd(width);
}

function render(snapshot, { width = 100, height = 30, tab = 'sessions', selected = 0 } = {}) {
  width = Math.max(24, Math.min(140, width));
  height = Math.max(10, height);
  const sessions = snapshot.sessions || [], runs = snapshot.runs || [];
  const rows = tab === 'sessions' ? sessions : runs;
  selected = Math.min(Math.max(0, selected), Math.max(0, rows.length - 1));
  const lines = [
    ' F L E E T  /  local agent console',
    '─'.repeat(width),
    ` ${sessions.length} sessions   ${runs.filter(r => r.status === 'running').length} running   ${runs.filter(r => r.resumable).length} resumable`,
    '',
    ` ${tab === 'sessions' ? '[ Sessions ]   Runs' : 'Sessions   [ Runs ]'}`,
    '',
  ];
  const nameWidth = Math.max(8, Math.floor((width - 5) * 0.45));
  const typeWidth = 9;
  const statusWidth = Math.max(6, width - nameWidth - typeWidth - 8);
  lines.push(`   ${fit('NAME', nameWidth)} ${fit('TYPE', typeWidth)} ${fit('STATE', statusWidth)}`);
  const count = Math.max(1, height - 14);
  const start = Math.max(0, selected - count + 1);
  if (!rows.length) lines.push('   Nothing here yet. See fleet --help to get started.');
  rows.slice(start, start + count).forEach((r, i) => {
    const status = tab === 'sessions' ? (r.live === true ? 'live' : r.live === false ? 'unavailable' : 'known') : r.status;
    lines.push(` ${start + i === selected ? '›' : ' '} ${fit(r.name, nameWidth)} ${fit(r.vendor || 'workflow', typeWidth)} ${fit(status, statusWidth)}`);
  });
  lines.push('', '─'.repeat(width));
  const current = rows[selected];
  if (current) {
    lines.push(' ' + plain(current.cwd || current.task || current.detail || current.name));
    lines.push(' ' + (tab === 'sessions' ? `fleet send ${JSON.stringify(current.name)} "message"` : current.resumable ? `fleet resume ${JSON.stringify(current.name)}` : `fleet status ${JSON.stringify(current.name)}`));
  } else lines.push(' Register a session or start a background run.');
  lines.push(' Tab: switch   ↑/↓ or j/k: select   r: refresh   q: quit');
  return lines.slice(0, height).map(l => plain(l).slice(0, width)).join('\n') + '\n';
}

function dashboard(getSnapshot, opts = {}) {
  if (opts.json) { process.stdout.write(JSON.stringify(getSnapshot(), null, 2) + '\n'); return; }
  const view = { width: process.stdout.columns || 100, height: process.stdout.rows || 30, tab: 'sessions', selected: 0 };
  if (opts.once || !process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(render(getSnapshot(), view)); return;
  }
  let closed = false;
  const previousRaw = !!process.stdin.isRaw;
  const draw = () => { if (!closed) process.stdout.write('\x1b[H\x1b[2J' + render(getSnapshot(), view)); };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    process.stdin.removeListener('keypress', onKey);
    process.stdout.removeListener('resize', onResize);
    process.removeListener('SIGTERM', cleanup);
    process.removeListener('SIGINT', cleanup);
    process.removeListener('exit', cleanup);
    process.stdin.setRawMode(previousRaw);
    process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  };
  const onKey = (text, key = {}) => {
    if (text === 'q' || (key.ctrl && key.name === 'c')) return cleanup();
    if (key.name === 'tab') { view.tab = view.tab === 'sessions' ? 'runs' : 'sessions'; view.selected = 0; }
    if (key.name === 'down' || text === 'j') view.selected++;
    if (key.name === 'up' || text === 'k') view.selected = Math.max(0, view.selected - 1);
    const rows = getSnapshot()[view.tab];
    view.selected = Math.min(view.selected, Math.max(0, rows.length - 1));
    draw();
  };
  const onResize = () => { view.width = process.stdout.columns; view.height = process.stdout.rows; draw(); };
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('keypress', onKey);
  process.stdout.on('resize', onResize);
  process.on('SIGTERM', cleanup);
  process.on('SIGINT', cleanup);
  process.on('exit', cleanup);
  const timer = setInterval(draw, 2000);
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  draw();
}

module.exports = { dashboard, render, plain };

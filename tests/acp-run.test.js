'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const fleet = path.join(__dirname, '..', 'fleet');
const fake = path.join(__dirname, 'fixtures/fake-acp-agent.js');
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
async function waitFor(pred, timeout = 10000) {
  const end = Date.now() + timeout;
  while (true) { const result = pred(); if (result) return result; if (Date.now() > end) throw new Error('wait timed out'); await new Promise(r => setTimeout(r, 30)); }
}
function fixture(t, extra = {}) {
  const tmp = fs.mkdtempSync(path.join('/tmp', 'fleet-acp-run-'));
  const data = path.join(tmp, 'data'), state = path.join(tmp, 'state'), bin = path.join(tmp, 'bin'), agentLog = path.join(tmp, 'agent.jsonl');
  const argvLog = path.join(tmp, 'argv.txt');
  fs.mkdirSync(bin);
  const help = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8');
  const output = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-1.0.107.jsonl'), 'utf8');
  fs.writeFileSync(path.join(bin, 'copilot'), `#!/bin/sh\nprintf '%s\\n' "$@" >> "$FAKE_CLI_LOG"\ncase "$1" in\n--version) printf '%s\\n' 'GitHub Copilot CLI 1.0.107.' ;;\n--help) printf '%s\\n' ${quote(help)} ;;\n--acp) exec ${quote(process.execPath)} ${quote(fake)} "$@" ;;\n*) printf '%s\\n' ${quote(output)} ;;\nesac\n`, { mode: 0o700 });
  const env = { HOME: tmp, FLEET_DATA_DIR: data, XDG_STATE_HOME: state, PATH: bin, FAKE_ACP_LOG: agentLog, FAKE_CLI_LOG: argvLog, ...extra };
  const cli = (args, overrides = {}, cwd) => spawnSync(process.execPath, [fleet, ...args], { cwd, encoding: 'utf8', env: { ...env, ...overrides }, timeout: 10000 });
  const saved = process.env.FLEET_DATA_DIR;
  process.env.FLEET_DATA_DIR = data; delete require.cache[require.resolve('../fleet')];
  const F = require('../fleet');
  if (saved === undefined) delete process.env.FLEET_DATA_DIR; else process.env.FLEET_DATA_DIR = saved;
  const read = () => F.readRun('h');
  const writeRun = records => {
    fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
    fs.writeFileSync(path.join(data, 'runs/h.jsonl'), records.map(JSON.stringify).join('\n') + '\n');
  };
  const argv = () => fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8').trim().split('\n') : [];
  const log = () => fs.existsSync(agentLog) ? fs.readFileSync(agentLog, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const start = task => { const r = cli(['spawn', 'copilot', task, '--bg', '--name', 'h']); assert.equal(r.status, 0, r.stderr); };
  const ready = async () => {
    const r = await waitFor(() => { const r = read(); return (r?.acpSocket || r?.acpError) && r; });
    if (r.acpError) {
      if (/listen EPERM:/.test(r.acpError)) { t.skip('sandbox denies Unix socket binding: ' + r.acpError); return null; }
      throw new Error(r.acpError);
    }
    return r;
  };
  t.after(async () => {
    const run = read();
    if (run?.status === 'running' && run.pid !== process.pid) { cli(['stop', 'h']); await waitFor(() => read()?.end); }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  return { F, data, state, cli, read, log, argv, writeRun, start, ready };
}
test('ACP CLI one-shot cleans its session and socket; ended send refuses', async t => {
  const f = fixture(t);
  f.start('hello');
  const r = await waitFor(() => f.read()?.end && f.read());
  assert.equal(r.meta.acp, true); assert.equal(r.end.status, 'done'); assert.equal(r.end.session, 'deleted');
  await waitFor(() => !fs.existsSync(f.F.acpSocketPath('h')));
  assert.equal(fs.existsSync(path.join(f.data, 'registry.json')), false);
  const late = f.cli(['send', 'h', 'x']);
  assert.equal(late.status, 3);
  if (r.acpError) { assert.match(late.stderr, /has no message endpoint/); assert.match(late.stderr, /fleet stop h && fleet resume h "x"/); }
  else { assert.match(late.stderr, /no longer running \(done\)/); assert.match(late.stderr, /fleet spawn copilot "x"/); }
});
test('ACP CLI socket permissions, honest steering and gate-independent send', async t => {
  const f = fixture(t);
  f.start('SLOW'); const r = await f.ready();
  if (!r) return;
  await waitFor(() => f.read().current.some(e => e.kind === 'tool_begin'));
  assert.equal(r.acpSocket, f.F.acpSocketPath('h'));
  assert.equal(fs.statSync(r.acpSocket).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(f.data, 'runs')).mode & 0o777, 0o700);
  assert.match(f.cli(['status', 'h']).stdout, /accepts messages:/);
  const sent = f.cli(['send', 'h', 'new direction', '--from', 'me'], { FLEET_FEATURES: 'copilot.acp=off' });
  assert.equal(sent.status, 0, sent.stderr); assert.match(sent.stdout, /\(interrupted the current turn\)/);
  await waitFor(() => f.read()?.end);
  const log = f.log(), prompts = log.filter(m => m.method === 'session/prompt');
  assert.ok(log.findIndex(m => m.method === 'session/cancel') < log.indexOf(prompts[1]));
  assert.equal(prompts[1].params.prompt[0].text, f.F.ACP_INTERRUPTED_NOTE + '\n\n[fleet message from me]\nnew direction');
  assert.equal(f.read().current.find(e => e.kind === '_msg').mode, 'interrupted');
  assert.equal(f.read().end.status, 'done');
  assert.match(f.read().end.finalText, /^ECHO:/);
  assert.equal(prompts.length, 2);
  assert.equal(f.read().current.filter(e => e.kind === 'turn_complete').length, 1);
  assert.equal(f.read().current.some(e => e.kind === 'turn_failed'), false);
  await waitFor(() => !fs.existsSync(f.F.acpSocketPath('h')));
});
test('ACP CLI queued messages wait for the current turn without cancelling it', async t => {
  const queued = fixture(t, { FAKE_ACP_SLOW_MS: '800' });
  queued.start('SLOW'); if (!await queued.ready()) return;
  await waitFor(() => queued.read().current.some(e => e.kind === 'tool_begin'));
  const sent = queued.cli(['send', 'h', 'next turn', '--queue']);
  assert.equal(sent.status, 0, sent.stderr); assert.match(sent.stdout, /\(queued: it will be read when the current turn ends\)/);
  await waitFor(() => queued.read()?.end);
  assert.equal(queued.log().some(m => m.method === 'session/cancel'), false);
  assert.equal(queued.read().current.filter(e => e.kind === 'turn_complete').length, 2);
  assert.equal(queued.read().end.status, 'done');
  assert.equal(queued.log().filter(m => m.method === 'session/prompt')[1].params.prompt[0].text, 'next turn');
  assert.equal(queued.read().current.find(e => e.kind === '_msg').mode, 'queued');
});
test('ACP CLI startup message appends to the first prompt without interruption', async t => {
  const idle = fixture(t, { FAKE_ACP_INIT_DELAY_MS: '1500' });
  idle.start('task'); if (!await idle.ready()) return;
  const early = idle.cli(['send', 'h', 'early']);
  assert.equal(early.status, 0, early.stderr); assert.equal(early.stdout, '✓ delivered to [h·copilot]\n');
  await waitFor(() => idle.read()?.end);
  assert.equal(idle.log().find(m => m.method === 'session/prompt').params.prompt[0].text, 'task\n\nearly');
  assert.equal(idle.log().filter(m => m.method === 'session/prompt').length, 1);
  assert.equal(idle.log().some(m => m.method === 'session/cancel'), false);
  assert.equal(idle.read().current.find(e => e.kind === '_msg').mode, 'idle');
  assert.equal(idle.read().end.status, 'done');
});
test('ACP CLI stop preserves memory; background resume loads the same session', async t => {
  const f = fixture(t);
  f.start('SLOW');
  await waitFor(() => { const r = f.read(); return r?.acpSocket || r?.acpError; });
  await waitFor(() => f.read().current.some(e => e.kind === 'tool_begin'));
  const pid = f.log()[0].pid;
  assert.equal(f.cli(['stop', 'h']).status, 0);
  await waitFor(() => f.read()?.end);
  const stopped = f.read();
  assert.equal(stopped.end.status, 'stopped'); assert.equal(stopped.end.session, 'resumable');
  assert.ok(f.log().some(m => m.method === 'session/cancel'));
  assert.ok(fs.existsSync(path.join(f.state, '.copilot/session-state', stopped.sessionId)));
  await waitFor(() => { try { process.kill(pid, 0); return false; } catch (e) { assert.equal(e.code, 'ESRCH'); return true; } }, 3000);
  await waitFor(() => !fs.existsSync(f.F.acpSocketPath('h')));
  const late = f.cli(['send', 'h', 'x']);
  assert.equal(late.status, 3); assert.match(late.stderr, /fleet resume h "x"/);
  const resumed = f.cli(['resume', 'h', 'RECALL']);
  assert.equal(resumed.status, 0, resumed.stderr);
  await waitFor(() => f.read()?.end);
  assert.equal(f.read().current[0].acp, true);
  const loads = f.log().filter(m => m.method === 'session/load');
  assert.equal(loads[0].params.sessionId, stopped.sessionId);
  assert.equal(f.log().filter(m => m.method === 'session/new').length, 1);
  assert.match(f.read().end.finalText, /SLOW/);
  assert.equal(f.read().current.some(e => e.text === 'REPLAY'), false);
});
test('ACP resume uses recorded cwd unless saved or explicit cwd takes precedence', async t => {
  const f = fixture(t), sessionId = '11111111-1111-4111-8111-111111111111';
  const original = path.join(f.data, 'original'), shell = path.join(f.data, 'shell'), override = path.join(f.data, 'override');
  const sessionDir = path.join(f.state, '.copilot/session-state', sessionId);
  for (const dir of [original, shell, override, sessionDir]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'turns.json'), '[]');
  for (const mode of ['recorded', 'saved', 'explicit']) {
    const opts = mode === 'saved' ? { cwd: override } : {};
    f.writeRun([
      { kind: '_meta', vendor: 'copilot', bg: true, persist: 'keep', cwd: original, opts },
      { kind: '_end', status: 'stopped', sessionId, session: 'resumable' },
    ]);
    const resumed = f.cli(['resume', 'h', 'RECALL', ...(mode === 'explicit' ? ['--cwd', override] : [])], {}, shell);
    assert.equal(resumed.status, 0, resumed.stderr);
    await waitFor(() => f.read()?.end);
    assert.equal(f.read().end.status, 'done');
    const load = f.log().filter(m => m.method === 'session/load').at(-1);
    assert.equal(load.params.cwd, path.resolve(mode === 'recorded' ? original : override));
    assert.deepEqual(f.read().meta.opts, opts);
    assert.equal(Object.hasOwn(f.read().meta, 'runCwd'), false);
    assert.equal(Object.hasOwn(f.read().meta.opts, 'runCwd'), false);
  }
});

test('ACP CLI doctor and off path; queue refuses other transports', async t => {
  const f = fixture(t);
  const doctor = JSON.parse(f.cli(['doctor']).stdout).vendors.copilot;
  assert.equal(doctor.joinLive, false); assert.equal(doctor.steerOwned, true); assert.equal(doctor.liveMessaging, false);
  assert.equal(doctor.features.find(x => x.id === 'copilot.acp').source, 'probe');
  const off = { FLEET_FEATURES: 'copilot.acp=off' };
  assert.equal(JSON.parse(f.cli(['doctor'], off).stdout).vendors.copilot.steerOwned, false);
  assert.equal(f.cli(['spawn', 'copilot', 'hello', '--bg', '--name', 'h'], off).status, 0);
  await waitFor(() => f.read()?.end);
  assert.equal(Object.hasOwn(f.read().meta, 'acp'), false);
  assert.equal(f.read().lines.some(e => e.kind === '_acp'), false);
  assert.ok(f.argv().includes('-p'));
  assert.equal(f.argv().includes('--acp'), false);
  assert.deepEqual(f.log(), []);
  const late = f.cli(['send', 'h', 'x'], off);
  assert.equal(late.status, 3); assert.match(late.stderr, /fleet can deliver to a Copilot agent only/);
  f.writeRun([{ kind: '_meta', vendor: 'copilot', bg: true, persist: 'auto' }, { kind: '_pid', pid: process.pid }]);
  const running = f.cli(['send', 'h', 'more'], off);
  assert.equal(running.status, 3); assert.match(running.stderr, /can't message running Copilot agent 'h'/);
  assert.match(running.stderr, /fleet stop h && fleet resume h "more"/);
  assert.equal(fs.existsSync(path.join(f.data, 'inbox/h.jsonl')), false);
  // This synthetic writer pid belongs to the test process, so restore an ended run before cleanup.
  f.writeRun([{ kind: '_meta', vendor: 'copilot' }, { kind: '_end', status: 'done' }]);
  fs.writeFileSync(path.join(f.data, 'registry.json'), JSON.stringify({ cp: { name: 'cp', vendor: 'claude' } }));
  const r = f.cli(['send', 'cp', '--queue', 'x']);
  assert.equal(r.status, 1); assert.match(r.stderr, /--queue applies only/);
});

test('ended ACP logs refuse messages with spawn or resume hints without an inbox fallback', t => {
  const f = fixture(t), sessionId = '11111111-1111-4111-8111-111111111111';
  for (const status of ['done', 'stopped']) {
    f.writeRun([
      { kind: '_meta', vendor: 'copilot', acp: true, bg: true, persist: 'auto' },
      { kind: '_acp', socket: f.F.acpSocketPath('h') },
      { kind: '_end', status, sessionId },
    ]);
    const before = fs.readFileSync(path.join(f.data, 'runs/h.jsonl'), 'utf8');
    const sent = f.cli(['send', 'h', 'x']);
    assert.equal(sent.status, 3); assert.match(sent.stderr, new RegExp('no longer running \\(' + status + '\\)'));
    assert.ok(sent.stderr.includes(status === 'done' ? 'fleet spawn copilot "x"' : 'fleet resume h "x"'));
    assert.equal(fs.readFileSync(path.join(f.data, 'runs/h.jsonl'), 'utf8'), before);
    assert.equal(fs.existsSync(path.join(f.data, 'inbox/h.jsonl')), false);
  }
});

test('ACP run socket rejects invalid wire requests without disturbing the active turn', async t => {
  const f = fixture(t); f.start('SLOW'); if (!await f.ready()) return;
  await waitFor(() => f.read().current.some(e => e.kind === 'tool_begin'));
  const request = text => new Promise((resolve, reject) => {
    const conn = net.connect(f.F.acpSocketPath('h'), () => conn.write(text));
    let reply = '';
    conn.setEncoding('utf8'); conn.setTimeout(5000, () => conn.destroy(new Error('socket timed out')));
    conn.on('data', chunk => { reply += chunk; }); conn.on('error', reject);
    conn.on('end', () => resolve(JSON.parse(reply)));
  });
  for (const wire of ['noise\n', 'null\n', '{"op":"stop","text":"x"}\n', '{"op":"send","text":""}\n',
    '{"op":"send","text":42}\n', 'x'.repeat(1024 * 1024 + 1)])
    assert.deepEqual(await request(wire), { ok: false, error: 'bad-request' });
  assert.equal(f.read().status, 'running');
  assert.equal(f.read().current.some(e => e.kind === '_msg'), false);
  assert.equal(f.log().some(m => m.method === 'session/cancel'), false);
});

'use strict';
// Shared-state safety: registry writers, inbox drain and run-handle ownership under concurrency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const FLEET = path.join(__dirname, '..', 'fleet');
const UUID = '0b6bb2a4-6f2e-4b55-9a8e-2b3c4d5e6f70';

function sandbox(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-state-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const data = path.join(tmp, 'data'), bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  const env = { HOME: tmp, FLEET_DATA_DIR: data, PATH: bin, NO_COLOR: '1' };
  const run = (args, extra = {}) => spawnSync(process.execPath, [FLEET, ...args], { encoding: 'utf8', env: { ...env, ...extra }, timeout: 20000 });
  const runAsync = (args, input) => new Promise(resolve => {
    const ch = spawn(process.execPath, [FLEET, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    ch.stdout.on('data', d => { out += d; });
    ch.on('close', code => resolve({ code, out }));
    ch.stdin.end(input || '');
  });
  return { tmp, data, bin, env, run, runAsync };
}

test('concurrent registry writers never lose an entry', async t => {
  const s = sandbox(t);
  const N = 24;
  await Promise.all(Array.from({ length: N }, (_, i) =>
    s.runAsync(['register', '--vendor', 'codex', '--name', `s${i}`, '--session', UUID.replace(/0$/, String(i % 10))])));
  const reg = JSON.parse(fs.readFileSync(path.join(s.data, 'registry.json'), 'utf8'));
  assert.equal(Object.keys(reg).length, N);
  assert.equal(fs.existsSync(path.join(s.data, 'registry.json.lock')), false);
});

test('concurrent session-start hooks in one directory get distinct names', async t => {
  const s = sandbox(t);
  const cwd = path.join(s.tmp, 'proj');
  const ids = Array.from({ length: 8 }, (_, i) => UUID.replace(/0$/, String(i)));
  // These sessions are live: missing socket paths represent dead sessions, not collisions.
  await Promise.all(ids.map(id => new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(path.join(s.tmp, `${id.slice(-1)}.sock`), resolve);
    t.after(() => new Promise(done => server.close(done)));
  })));
  await Promise.all(ids.map(id => new Promise(resolve => {
    const ch = spawn(process.execPath, [FLEET, 'register-hook', '--vendor', 'claude'], {
      env: { ...s.env, CLAUDE_CODE_MESSAGING_SOCKET: path.join(s.tmp, `${id.slice(-1)}.sock`) }, stdio: ['pipe', 'ignore', 'ignore'],
    });
    ch.on('close', resolve);
    ch.stdin.end(JSON.stringify({ session_id: id, cwd }));
  })));
  const reg = JSON.parse(fs.readFileSync(path.join(s.data, 'registry.json'), 'utf8'));
  assert.equal(Object.keys(reg).length, ids.length);
  assert.deepEqual(Object.values(reg).map(r => r.sessionId).sort(), [...ids].sort());
});

test('a stale lock left by a dead process is broken, not waited on', t => {
  const s = sandbox(t);
  fs.mkdirSync(s.data, { recursive: true });
  fs.writeFileSync(path.join(s.data, 'registry.json.lock'), '999999'); // no such pid
  const t0 = Date.now();
  const r = s.run(['register', '--vendor', 'codex', '--name', 'after-crash', '--session', UUID]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - t0 < 5000);
});

test('inbox drain never drops a message appended while draining', async t => {
  const s = sandbox(t);
  // Each send to an unreachable codex session falls back to the inbox (exit 2).
  s.run(['register', '--vendor', 'codex', '--name', 'me', '--session', UUID]);
  const sends = Array.from({ length: 30 }, (_, i) => s.runAsync(['send', 'me', `m${i}`, '--from', 'peer']));
  const seen = [];
  const drainer = (async () => {
    for (let k = 0; k < 15; k++) { const r = await s.runAsync(['inbox', '--name', 'me', '--drain']); seen.push(r.out); }
  })();
  await Promise.all([...sends, drainer]);
  seen.push(s.run(['inbox', '--name', 'me', '--drain']).stdout);
  const got = seen.join('').match(/: m\d+/g) || [];
  assert.equal(new Set(got).size, 30, `messages read: ${got.length}`);
  assert.equal(got.length, 30, 'no message read twice');
});

function fakeCodex(s, body) {
  const script = path.join(s.bin, 'fake-codex.js');
  fs.writeFileSync(script, `if (process.argv[2] === '--version') process.stdout.write('codex-cli 0.134.0');\nelse { ${body} }\n`);
  const q = x => "'" + x.replaceAll("'", "'\\''") + "'";
  fs.writeFileSync(path.join(s.bin, 'codex'), `#!/bin/sh\nexec ${q(process.execPath)} ${q(script)} "$@"\n`, { mode: 0o700 });
}

test('an explicit handle that still owns a saved session is refused, not overwritten', t => {
  const s = sandbox(t);
  fakeCodex(s, `process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(UUID)} }) + '\\n'); process.exitCode = 1;`);
  assert.equal(s.run(['spawn', 'codex', 'task', '--name', 'job', '--persist', 'auto']).status, 1);
  const before = fs.readFileSync(path.join(s.data, 'runs/job.jsonl'), 'utf8');
  const r = s.run(['spawn', 'codex', 'again', '--name', 'job', '--persist', 'auto']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /still owns a saved session.*fleet clean job/);
  assert.equal(fs.readFileSync(path.join(s.data, 'runs/job.jsonl'), 'utf8'), before);
});

test('the default handle steps aside instead of orphaning a resumable run', t => {
  const s = sandbox(t);
  fakeCodex(s, `process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(UUID)} }) + '\\n'); process.exitCode = 1;`);
  s.run(['spawn', 'codex', 'one', '--persist', 'auto']);
  s.run(['spawn', 'codex', 'two', '--persist', 'auto']);
  assert.ok(fs.existsSync(path.join(s.data, 'runs/codex-spawn.jsonl')));
  assert.ok(fs.existsSync(path.join(s.data, 'runs/codex-spawn-2.jsonl')));
});

test('a finished run with nothing saved frees its handle', t => {
  const s = sandbox(t);
  fakeCodex(s, `process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(UUID)} }) + '\\n'); process.exitCode = 1;`);
  s.run(['spawn', 'codex', 'task', '--name', 'job', '--persist', 'auto']);
  assert.equal(s.run(['clean', 'job']).status, 0);
  s.run(['spawn', 'codex', 'task', '--name', 'job', '--persist', 'auto']);
  assert.ok(fs.existsSync(path.join(s.data, 'runs/job.jsonl')));
});

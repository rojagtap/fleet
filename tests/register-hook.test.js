'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawnSync } = require('node:child_process');

const FLEET = path.join(__dirname, '..', 'fleet');
const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-hook-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  const file = path.join(data, 'registry.json');
  const dead = (vendor = 'claude', sessionId = OLD) => ({
    vendor, sessionId, cwd: '/work/project', claudeSocket: path.join(tmp, 'missing.sock'),
  });
  return {
    dead,
    seed: reg => fs.writeFileSync(file, JSON.stringify(reg)),
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    hook(vendor = 'claude', sessionId = NEW, extra = {}, cwd = '/work/project') {
      const r = spawnSync(process.execPath, [FLEET, 'register-hook', '--vendor', vendor], {
        encoding: 'utf8', timeout: 10000,
        env: { HOME: tmp, PATH: '', FLEET_DATA_DIR: data, FLEET_SOCKET_DIR: tmp,
          CLAUDE_CODE_MESSAGING_SOCKET: path.join(tmp, 'new.sock'), ...extra },
        input: JSON.stringify({ session_id: sessionId, cwd, source: 'startup' }),
      });
      assert.equal(r.status, 0, r.stderr);
    },
    async live() {
      const socket = path.join(tmp, 'live.sock');
      const server = net.createServer();
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
      t.after(() => new Promise(resolve => server.close(resolve)));
      return { ...dead(), claudeSocket: socket };
    },
  };
}

test('register-hook replaces a dead Claude base name without leaving a suffix', t => {
  const f = fixture(t);
  f.seed({ project: { ...f.dead(), claudeToken: 'old-token' } });
  f.hook();
  const reg = f.read();
  assert.deepEqual(Object.keys(reg), ['project']);
  assert.equal(reg.project.sessionId, NEW);
  assert.equal(reg.project.claudeToken, null);
  assert.match(reg.project.claudeSocket, /new\.sock$/);
});

test('register-hook keeps a dead Claude name from another working directory', t => {
  const f = fixture(t), old = { ...f.dead(), cwd: '/work/api' };
  f.seed({ api: old });
  f.hook('claude', NEW, {}, '/personal/api');
  const reg = f.read();
  assert.deepEqual(reg.api, old);
  assert.equal(reg['api-2'].sessionId, NEW);
  assert.equal(reg['api-2'].cwd, '/personal/api');
});

test('register-hook reuses the lowest dead Claude suffix while keeping the live base', async t => {
  const f = fixture(t), live = await f.live();
  f.seed({ project: live, 'project-2': f.dead(), 'project-3': f.dead() });
  f.hook();
  const reg = f.read();
  assert.equal(reg['project-2'].sessionId, NEW);
  assert.deepEqual(reg.project, live);
  assert.deepEqual(reg['project-3'], f.dead());
  assert.equal(Object.keys(reg).length, 3);
});

test('register-hook prefers a dead Claude base over a dead suffix', t => {
  const f = fixture(t);
  f.seed({ project: f.dead(), 'project-2': f.dead() });
  f.hook();
  assert.equal(f.read().project.sessionId, NEW);
  assert.deepEqual(f.read()['project-2'], f.dead());
});

test('register-hook keeps a live Claude entry and assigns a suffix', async t => {
  const f = fixture(t), live = await f.live();
  f.seed({ project: live });
  f.hook();
  assert.deepEqual(f.read().project, live);
  assert.equal(f.read()['project-2'].sessionId, NEW);
});

test('register-hook keeps the same session name before considering dead candidates', t => {
  const f = fixture(t);
  f.seed({ project: f.dead(), 'project-3': f.dead('claude', NEW) });
  f.hook();
  assert.deepEqual(Object.keys(f.read()), ['project', 'project-3']);
  assert.deepEqual(f.read().project, f.dead());
  assert.match(f.read()['project-3'].claudeSocket, /new\.sock$/);
});

test('register-hook leaves explicit Claude name precedence unchanged', t => {
  const f = fixture(t);
  for (const nameEnv of ['FLEET_SESSION_NAME', 'CLAUDE_CODE_SESSION_NAME']) {
    f.seed({ project: f.dead(), chosen: f.dead() });
    f.hook('claude', NEW, { [nameEnv]: 'chosen' });
    assert.deepEqual(f.read().project, f.dead());
    assert.equal(f.read().chosen.sessionId, NEW);
    assert.equal(Object.keys(f.read()).length, 2);
  }
});

test('register-hook never reuses another vendor entry for a Claude session', t => {
  const f = fixture(t);
  for (const vendor of ['codex', 'opencode']) {
    const old = f.dead(vendor);
    f.seed({ project: old });
    f.hook();
    assert.deepEqual(f.read().project, old);
    assert.equal(f.read()['project-2'].sessionId, NEW);
  }
});

test('register-hook preserves Codex names when liveness is unknown', t => {
  const f = fixture(t), old = f.dead('codex');
  f.seed({ project: old });
  f.hook('codex');
  assert.deepEqual(f.read().project, old);
  assert.equal(f.read()['project-2'].sessionId, NEW);
});

test('register-hook preserves OpenCode names when its shared service is down', t => {
  const f = fixture(t), old = f.dead('opencode', 'ses_1234567890abcdefghijklmnop');
  f.seed({ project: old });
  f.hook('opencode', 'ses_abcdefghijklmnop1234567890');
  assert.deepEqual(f.read().project, old);
  assert.equal(f.read()['project-2'].sessionId, 'ses_abcdefghijklmnop1234567890');
});

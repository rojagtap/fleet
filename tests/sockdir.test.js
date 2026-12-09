'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { claudeSocketDirs } = require('../fleet');
const exec = promisify(execFile);
const envKeys = ['FLEET_SOCKET_DIR', 'XDG_RUNTIME_DIR', 'CLAUDE_CODE_TMPDIR', 'TERMUX_VERSION', 'PREFIX'];
const uid = process.getuid ? process.getuid() : '';
const fallback = process.getuid ? [path.join('/tmp', `cc-socks-${uid}`)] : [];

function socketEnv(t, values = {}) {
  const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  t.after(() => {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  });
  for (const k of envKeys) delete process.env[k];
  Object.assign(process.env, values);
}

for (const [name, env, expected] of [
  ['default uses /tmp', {}, ['/tmp/cc-socks', ...fallback]],
  ['XDG_RUNTIME_DIR changes only the primary directory', { XDG_RUNTIME_DIR: '/runtime' }, ['/runtime/cc-socks', ...fallback]],
  ['CLAUDE_CODE_TMPDIR sets the primary directory', { CLAUDE_CODE_TMPDIR: '/claude-tmp' }, ['/claude-tmp/cc-socks', ...fallback]],
  ['XDG_RUNTIME_DIR wins over CLAUDE_CODE_TMPDIR', { XDG_RUNTIME_DIR: '/runtime', CLAUDE_CODE_TMPDIR: '/claude-tmp' }, ['/runtime/cc-socks', ...fallback]],
  ['Termux fallback uses PREFIX/tmp', { TERMUX_VERSION: '1', PREFIX: '/termux', XDG_RUNTIME_DIR: '/runtime' }, ['/runtime/cc-socks', ...(process.getuid ? [`/termux/tmp/cc-socks-${uid}`] : [])]],
  ['Termux without PREFIX falls back to /tmp', { TERMUX_VERSION: '1' }, ['/tmp/cc-socks', ...fallback]],
  ['FLEET_SOCKET_DIR overrides both directories', { FLEET_SOCKET_DIR: '/override', XDG_RUNTIME_DIR: '/runtime', CLAUDE_CODE_TMPDIR: '/claude-tmp', TERMUX_VERSION: '1', PREFIX: '/termux' }, ['/override', ...(process.getuid ? [`/override-${uid}`] : [])]],
]) {
  test(`claudeSocketDirs: ${name}; no duplicates`, t => {
    socketEnv(t, env);
    const dirs = claudeSocketDirs();
    assert.deepEqual(dirs, expected);
    assert.equal(new Set(dirs).size, dirs.length);
  });
}

test('claudeSocketDirs: reads environment at call time', t => {
  socketEnv(t);
  assert.deepEqual(claudeSocketDirs(), ['/tmp/cc-socks', ...fallback]);
  process.env.XDG_RUNTIME_DIR = '/changed';
  assert.deepEqual(claudeSocketDirs(), ['/changed/cc-socks', ...fallback]);
});

test('claudeSocketDirs: omits uid entry without getuid', t => {
  socketEnv(t);
  const getuid = process.getuid;
  t.after(() => { process.getuid = getuid; });
  process.getuid = undefined;
  assert.deepEqual(claudeSocketDirs(), ['/tmp/cc-socks']);
  process.env.FLEET_SOCKET_DIR = '/override';
  assert.deepEqual(claudeSocketDirs(), ['/override']);
});

test('fleet list --json discovers a live Claude socket under XDG_RUNTIME_DIR', { skip: process.platform === 'win32' }, async t => {
  const tmp = fs.mkdtempSync('/tmp/fleet-sockdir-');
  const sock = path.join(tmp, 'cc-socks', `${process.pid}.sock`);
  const server = net.createServer();
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  socketEnv(t, { XDG_RUNTIME_DIR: tmp });
  fs.mkdirSync(path.dirname(sock));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(sock, resolve);
    });
  } catch (e) {
    if (e.code === 'EPERM' && e.syscall === 'listen') { t.skip('sandbox denies Unix socket binding: ' + e.message); return; }
    throw e;
  }
  const { stdout } = await exec(process.execPath, [path.join(__dirname, '..', 'fleet'), 'list', '--json'], {
    env: { ...process.env, FLEET_DATA_DIR: path.join(tmp, 'data') }, timeout: 10000,
  });
  const row = JSON.parse(stdout).find(r => r.detail === sock);
  assert.ok(row, 'the unregistered socket appears in fleet list');
  assert.equal(row.vendor, 'claude');
  assert.equal(row.live, true);
  assert.equal(row.discovered, true);
  assert.equal(row.name, `pid-${process.pid}`);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fleet = path.join(__dirname, '..', 'fleet');
const fake = path.join(__dirname, 'fixtures/fake-acp-agent.js');
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
async function waitFor(pred, timeout = 10000) {
  const end = Date.now() + timeout;
  while (true) { const result = pred(); if (result) return result; if (Date.now() > end) throw new Error('wait timed out'); await new Promise(r => setTimeout(r, 30)); }
}
function fixture(t, delay = 750) {
  const tmp = fs.mkdtempSync(path.join('/tmp', 'fleet-startup-'));
  const data = path.join(tmp, 'data'), state = path.join(tmp, 'state'), bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  const help = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8');
  fs.writeFileSync(path.join(bin, 'copilot'), `#!/bin/sh\ncase "$1" in\n--version) printf '%s\\n' 'GitHub Copilot CLI 1.0.107.' ;;\n--help) printf '%s\\n' ${quote(help)} ;;\n--acp) exec ${quote(process.execPath)} ${quote(fake)} "$@" ;;\nesac\n`, { mode: 0o700 });
  const preload = path.join(tmp, 'delay.cjs');
  fs.writeFileSync(preload, `if (process.argv[2] === '_bgrun') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delay});\n`);
  const env = { HOME: tmp, FLEET_DATA_DIR: data, XDG_STATE_HOME: state, PATH: bin,
    NODE_OPTIONS: `--require=${preload}`, FAKE_ACP_INIT_DELAY_MS: '1000' };
  const cli = args => spawnSync(process.execPath, [fleet, ...args], { encoding: 'utf8', env, timeout: 20000 });
  const saved = process.env.FLEET_DATA_DIR;
  process.env.FLEET_DATA_DIR = data; delete require.cache[require.resolve('../fleet')];
  const F = require('../fleet');
  if (saved === undefined) delete process.env.FLEET_DATA_DIR; else process.env.FLEET_DATA_DIR = saved;
  const read = () => F.readRun('h');
  const writeRun = records => {
    fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
    fs.writeFileSync(path.join(data, 'runs/h.jsonl'), records.map(JSON.stringify).join('\n') + '\n');
  };
  const start = () => { const r = cli(['spawn', 'copilot', 'SLOW', '--bg', '--name', 'h']); assert.equal(r.status, 0, r.stderr); };
  const assertRunning = () => {
    const r = read(), pid = r.current.find(l => l.kind === '_pid')?.pid;
    assert.equal(typeof pid, 'number');
    assert.doesNotThrow(() => process.kill(pid, 0));
    assert.equal(r.pid, pid);
    assert.equal(r.status, 'running');
    const status = cli(['status', 'h']);
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /running/);
    assert.doesNotMatch(status.stdout, /interrupted/);
  };
  t.after(async () => {
    const r = read();
    if (r?.status === 'running' && r.pid !== process.pid) {
      // Let the delayed writer install its stop handler before stopping it.
      await waitFor(() => read()?.acpSocket || read()?.acpError || read()?.end);
      cli(['stop', 'h']); await waitFor(() => read()?.end);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  return { F, cli, read, writeRun, start, assertRunning };
}

test('readRun reports running with only _meta and a live _pid', t => {
  const f = fixture(t);
  f.writeRun([{ kind: '_meta', vendor: 'copilot', bg: true }, { kind: '_pid', pid: process.pid }]);
  assert.equal(f.read().status, 'running');
});

test('background spawn records a live writer pid and reports running immediately', t => {
  const f = fixture(t);
  f.start();
  assert.equal(f.read().current[0].kind, '_meta');
  f.assertRunning();
});

test('send immediately after background spawn waits for the ACP endpoint', t => {
  const f = fixture(t, 3000);
  f.start();
  const sent = f.cli(['send', 'h', 'x']);
  if (/listen EPERM:/.test(f.read()?.acpError || '')) {
    t.skip('sandbox denies Unix socket binding: ' + f.read().acpError);
    return;
  }
  assert.equal(sent.status, 0, sent.stderr);
  assert.match(sent.stdout, /delivered to/);
});

test('background resume records a live writer pid after _resume immediately', async t => {
  const f = fixture(t);
  f.start();
  await waitFor(() => f.read()?.current.some(l => l.kind === 'tool_begin'));
  const stopped = f.cli(['stop', 'h']);
  assert.equal(stopped.status, 0, stopped.stderr);
  await waitFor(() => f.read()?.end);
  assert.equal(f.read().status, 'stopped');
  const oldPid = f.read().pid;
  await waitFor(() => !fs.existsSync(f.F.acpSocketPath('h')));
  const resumed = f.cli(['resume', 'h', 'SLOW']);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(f.read().current[0].kind, '_resume');
  f.assertRunning();
  assert.notEqual(f.read().pid, oldPid);
});

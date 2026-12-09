'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const F = require('../fleet');
const fleet = path.join(__dirname, '..', 'fleet');

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-missing-cli-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), bin = path.join(tmp, 'bin');
  for (const dir of [home, data, bin]) fs.mkdirSync(dir);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const cli = (args, extra = {}) => spawnSync(process.execPath, [fleet, ...args], {
    encoding: 'utf8', timeout: 10000,
    env: { HOME: home, FLEET_DATA_DIR: data, PATH: bin, ...extra },
  });
  const records = () => {
    try { return fs.readFileSync(path.join(data, 'runs/h.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); }
    catch { return []; }
  };
  return { tmp, data, bin, cli, records };
}
async function ended(f) {
  const deadline = Date.now() + 10000;
  while (!f.records().some(r => r.kind === '_end')) {
    if (Date.now() > deadline) throw new Error('run did not finish: ' + JSON.stringify(f.records()));
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  return f.records();
}
const missing = (display, bin) => `${display} isn't installed (\`${bin}\` not found on PATH)`;

test('commands without a vendor stay silent and doctor reports missing CLIs', t => {
  const f = fixture(t);
  for (const args of [['list'], ['status'], ['--help']]) {
    const r = f.cli(args);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.doesNotMatch(r.stdout, /isn't installed|not found on PATH/);
  }
  const r = f.cli(['doctor']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  for (const vendor of ['codex', 'copilot']) assert.equal(JSON.parse(r.stdout).vendors[vendor].available, false);
});

for (const [vendor, display] of [['codex', 'Codex'], ['copilot', 'Copilot']]) {
  test(`foreground missing ${vendor} exits 1 with the install reason`, t => {
    const r = fixture(t).cli(['spawn', vendor, 'hello']);
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes('fleet: ' + missing(display, vendor)), r.stderr);
  });
}

test('mixed workflow returns the successful result and null, and prints the missing CLI reason', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.bin, 'codex'), `#!/usr/bin/env node
if (process.argv.includes('--version')) console.log('codex-cli 0.166.0');
else if (process.argv.includes('--help')) console.log('--json --ephemeral');
else {
  console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:'fake result'}}));
  console.log(JSON.stringify({type:'turn.completed', usage:{}}));
}
`, { mode: 0o700 });
  const script = path.join(f.tmp, 'mixed.js');
  fs.writeFileSync(script, "return await parallel([() => agent('a', {vendor:'codex'}), () => agent('b', {vendor:'copilot'})]);");
  const r = f.cli(['workflow', script]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['fake result', null]);
  assert.ok(r.stderr.includes(missing('Copilot', 'copilot')), r.stderr);
});

for (const [vendor, display, flags, features] of [
  ['codex', 'Codex', ['--bg'], ''],
  ['copilot', 'Copilot', ['--persist', 'keep'], ''],
  ['codex', 'Codex', ['--bg', '--persist', 'keep'], ''],
  ['copilot', 'Copilot', ['--bg'], 'copilot.acp=on'],
  ['opencode', 'OpenCode', ['--bg', '--persist', 'keep'], 'opencode.acp=on'],
  // Adapters that choose the session id before spawning (prepareRun) must not leave it behind as resumable.
  ['opencode', 'OpenCode', ['--persist', 'keep'], ''],
  ['opencode', 'OpenCode', ['--bg', '--persist', 'keep'], 'opencode.acp=off'],
]) {
  test(`${vendor} ${flags.join(' ')} ${features} records failed once, with no resume hint`, async t => {
    const f = fixture(t), reason = missing(display, vendor);
    const r = f.cli(['spawn', vendor, 'hello', '--name', 'h', ...flags], { FLEET_FEATURES: features });
    assert.equal(r.status, flags.includes('--bg') ? 0 : 1, r.stderr);
    const records = await ended(f), ends = records.filter(e => e.kind === '_end');
    assert.equal(ends.length, 1);
    assert.equal(ends[0].status, 'failed');
    assert.equal(ends[0].code, 1);
    assert.equal(ends[0].session, 'none');
    assert.equal(ends[0].sessionId, null);
    assert.deepEqual(records.filter(e => e.kind === 'turn_failed').map(e => e.text), flags.includes('--bg') ? [reason] : []);
    if (/\.acp=on\b/.test(features)) assert.equal(records[0].acp, true);
    const status = f.cli(['status', 'h']);
    assert.match(status.stdout, /● failed/);
    assert.ok((status.stdout + status.stderr).includes(reason));
    assert.doesNotMatch(status.stdout + status.stderr + r.stderr, /↻|continue with: fleet resume/);
    assert.doesNotMatch(f.cli(['status']).stdout, /↻/);
  });
}

test('foreground resume with a missing CLI exits 1 loudly', t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.data, 'runs'));
  fs.writeFileSync(path.join(f.data, 'runs/h.jsonl'), [
    { kind: '_meta', vendor: 'codex', persist: 'keep', bg: true, opts: {} },
    { kind: '_end', status: 'failed', sessionId: '11111111-1111-4111-8111-111111111111' },
  ].map(JSON.stringify).join('\n') + '\n');
  const r = f.cli(['resume', 'h', '--fg']);
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes('fleet: ' + missing('Codex', 'codex')), r.stderr);
});

for (const start of ['startSpawnChild', 'startAcpChild']) {
  test(`${start} handles EACCES and later close events exactly once`, async t => {
    const f = fixture(t), bin = path.join(f.bin, 'denied');
    fs.writeFileSync(bin, '#!/usr/bin/env node\n', { mode: 0o600 });
    F.ADAPTERS.fake = { id: 'fake', displayName: 'Fake', bin, steps: [], head: () => [],
      parser: () => ({ line: () => [] }), acp: { head: () => [], steps: [] } };
    F.primeVendorInfo('fake', null);
    t.after(() => { delete F.ADAPTERS.fake; });
    const events = [], closes = [];
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    const run = F[start]('fake', 'hello', 'h', {}, e => events.push(e), (...args) => { closes.push(args); finish(); });
    await done;
    const child = run.child || run;
    await new Promise(resolve => setImmediate(resolve));
    child.emit('close', 0);
    assert.equal(closes.length, 1);
    assert.equal(closes[0][0], 1);
    assert.equal(closes[0][1].turnOk, false);
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, 'turn_failed');
    assert.ok(events[0].text.startsWith(bin + ' failed to start: '));
    assert.match(events[0].text, /EACCES/);
  });
}

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const U1 = '11111111-1111-4111-8111-111111111111';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-copilot-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), state = path.join(tmp, 'state'), empty = path.join(tmp, 'empty');
  for (const dir of [home, data, state, empty]) fs.mkdirSync(dir);
  const run = (args, env = {}) => spawnSync(process.execPath, [path.join(__dirname, '..', 'fleet'), ...args], {
    env: { HOME: home, FLEET_DATA_DIR: data, XDG_STATE_HOME: state, PATH: empty, ...env }, encoding: 'utf8',
  });
  const writeRun = (records) => {
    fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
    const file = path.join(data, 'runs', 'h.jsonl');
    fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n') + '\n');
    return file;
  };
  const fakeCopilot = (version = '1.0.107') => {
    const help = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8');
    const output = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-1.0.107.jsonl'), 'utf8');
    fs.writeFileSync(path.join(empty, 'copilot'), `#!/bin/sh\ncase "$1" in\n--version) printf '%s\\n' 'GitHub Copilot CLI ${version}.' ;;\n--help) printf '%s\\n' '${help}' ;;\n*) printf '%s\\n' '${output}' ;;\nesac\n`, { mode: 0o700 });
  };
  return { data, state, run, writeRun, fakeCopilot };
}

function runningRun(f) {
  return f.writeRun([{ kind: '_meta', vendor: 'copilot', persist: 'auto', bg: true, opts: {} }, { kind: '_pid', pid: process.pid }]);
}

test('send to copilot record refuses, writes nothing', t => {
  const f = fixture(t);
  const registry = JSON.stringify({ cp: { name: 'cp', vendor: 'copilot' } });
  fs.writeFileSync(path.join(f.data, 'registry.json'), registry);
  const r = f.run(['send', 'cp', 'hi', '--from', 'me']);
  assert.equal(r.status, 3);
  assert.ok(r.stderr.includes("can't message 'cp'"));
  assert.ok(r.stderr.includes('fleet spawn copilot "hi" --from me'));
  assert.ok(!fs.existsSync(path.join(f.data, 'inbox', 'cp.jsonl')));
  assert.equal(fs.readFileSync(path.join(f.data, 'registry.json'), 'utf8'), registry);
});

test('send to running copilot handle refuses', t => {
  const f = fixture(t); runningRun(f);
  const r = f.run(['send', 'h', 'more']);
  assert.equal(r.status, 3);
  assert.ok(r.stderr.includes("can't message running Copilot agent 'h'"));
  assert.ok(r.stderr.includes('fleet stop h && fleet resume h "more"'));
  assert.ok(!fs.existsSync(path.join(f.data, 'inbox', 'h.jsonl')));
});

test('register copilot refuses', t => {
  const f = fixture(t), r = f.run(['register', '--vendor', 'copilot', '--name', 'x']);
  assert.equal(r.status, 3);
  assert.ok(!fs.existsSync(path.join(f.data, 'registry.json')));
});

test('rename to copilot refuses', t => {
  const f = fixture(t);
  for (const env of [
    {},
    { CLAUDE_CODE_SESSION_ID: 'claude-session' },
    { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude.sock' },
    { CLAUDE_CODE_SESSION_ID: 'claude-session', CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude.sock' },
  ]) {
    const r = f.run(['rename', 'x', '--vendor', 'copilot', '--session', 'abc'], env);
    assert.equal(r.status, 3);
    assert.ok(!fs.existsSync(path.join(f.data, 'registry.json')));
  }
});

test('spawn --effort refuses before spawning', t => {
  const f = fixture(t);
  for (const extra of [[], ['--bg']]) {
    const r = f.run(['spawn', 'copilot', 't', '--effort', 'high', ...extra]);
    assert.equal(r.status, 3);
    assert.ok(r.stderr.includes('--effort needs copilot >= 1.0.107'));
    assert.ok(!fs.existsSync(path.join(f.data, 'runs', 'copilot-spawn.jsonl')));
  }
});

test('context default refuses missing Copilot for foreground, background, resume and workflow', t => {
  const f = fixture(t);
  const message = '--context needs copilot >= 1.0.107 (copilot not found on PATH).';
  const hint = '  Install copilot, or drop --context.';
  for (const extra of [[], ['--bg']]) {
    const r = f.run(['spawn', 'copilot', 't', '--context', 'default', '--name', 'h', ...extra]);
    assert.equal(r.status, 3); assert.equal(r.stderr, `fleet: ${message}\n${hint}\n`);
    assert.ok(!fs.existsSync(path.join(f.data, 'runs', 'h.jsonl')));
  }
  fs.mkdirSync(path.join(f.state, '.copilot', 'session-state', U1), { recursive: true });
  for (const [saved, args] of [[{}, ['--context', 'default']], [{ context: 'default' }, []]]) {
    const file = f.writeRun([{ kind: '_meta', vendor: 'copilot', persist: 'auto', bg: false, opts: saved }, { kind: '_end', status: 'failed', sessionId: U1 }]);
    const before = fs.readFileSync(file, 'utf8');
    const r = f.run(['resume', 'h', ...args]);
    assert.equal(r.status, 3); assert.equal(r.stderr, `fleet: ${message}\n${hint}\n`);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
  const script = path.join(f.data, 'workflow.js');
  fs.writeFileSync(script, "try { await agent('t', {vendor:'copilot', context:'default', label:'context-probe'}); } catch (e) { return e.message; }");
  const r = f.run(['workflow', script, '--persist', 'ephemeral']);
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), `${message} ${hint.trim()}`);
  assert.ok(r.stderr.includes(`context-probe: ${message}`), r.stderr);
});

test('unknown spawn vendor', t => {
  const r = fixture(t).run(['spawn', 'gpt', 't']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('claude | codex | copilot'));
});

test('resume with missing session refuses', t => {
  const f = fixture(t);
  const file = f.writeRun([{ kind: '_meta', vendor: 'copilot', persist: 'auto', bg: false, opts: {} }, { kind: '_end', status: 'failed', sessionId: U1 }]);
  const before = fs.readFileSync(file, 'utf8'), r = f.run(['resume', 'h']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('no longer exists'));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('resume effort refuses before changing the run', t => {
  const f = fixture(t);
  const state = path.join(f.state, '.copilot', 'session-state'); fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, `${U1}.jsonl`), '');
  const file = f.writeRun([{ kind: '_meta', vendor: 'copilot', persist: 'auto', bg: false, opts: {} }, { kind: '_end', status: 'failed', sessionId: U1 }]);
  const before = fs.readFileSync(file, 'utf8'), r = f.run(['resume', 'h', '--effort', 'high']);
  assert.equal(r.status, 3);
  assert.ok(r.stderr.includes('--effort needs copilot >= 1.0.107'));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('status shows the no-progress note', t => {
  const f = fixture(t); runningRun(f);
  const r = f.run(['status', 'h']);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('Copilot CLI reports no live progress'));
});

test('doctor reads the table', t => {
  const r = fixture(t).run(['doctor']);
  assert.equal(r.status, 0);
  const result = JSON.parse(r.stdout);
  for (const vendor of Object.keys(F.ADAPTERS)) {
    F.primeVendorInfo(vendor, null);
    const { available, installed, tested, status, features, ...caps } = result.vendors[vendor];
    assert.equal(available, false); assert.equal(installed, null); assert.equal(status, 'missing');
    assert.deepEqual(tested, F.ADAPTERS[vendor].testedVersions);
    assert.equal(features.length, F.ADAPTERS[vendor].features.length);
    assert.ok(features.every(f => f.source === 'missing'));
    assert.deepEqual(caps, F.capsOf(vendor));
  }
  assert.equal(r.stderr, '');
});

test('workflow copilot effort fails the call visibly inside parallel', t => {
  const f = fixture(t), script = path.join(f.data, 'workflow.js');
  fs.writeFileSync(script, "return await parallel([() => agent('t', {vendor:'copilot', effort:'high', label:'probe'})]);");
  const r = f.run(['workflow', script, '--persist', 'ephemeral']);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), [null]);
  assert.ok(r.stderr.includes('probe: --effort needs copilot >= 1.0.107'));
});

test('Copilot 1.0 detected flags allow effort and stream the answer', t => {
  const f = fixture(t); f.fakeCopilot();
  const r = f.run(['spawn', 'copilot', 't', '--effort', 'high']);
  assert.equal(r.status, 0, r.stderr); assert.ok(r.stdout.includes('OK'));
  assert.ok(r.stdout.includes('premium requests=1')); assert.equal(r.stderr, '');
  const blocked = f.run(['spawn', 'copilot', 't', '--effort', 'high'], { FLEET_FEATURES: 'copilot.reasoning-effort=off' });
  assert.equal(blocked.status, 3); assert.ok(blocked.stderr.includes('disabled for copilot by FLEET_FEATURES'));
});

test('context feature override permits long best effort and refuses explicit default', t => {
  const f = fixture(t); f.fakeCopilot();
  const env = { FLEET_FEATURES: 'copilot.context=off' };
  for (const context of [[], ['--context', 'long']]) {
    const r = f.run(['spawn', 'copilot', 't', ...context], env);
    assert.equal(r.status, 0, r.stderr); assert.ok(r.stdout.includes('OK'));
  }
  const r = f.run(['spawn', 'copilot', 't', '--context', 'default'], env);
  assert.equal(r.status, 3);
  assert.equal(r.stderr, 'fleet: --context is disabled for copilot by FLEET_FEATURES (copilot.context=off).\n  Remove that entry, or drop --context.\n');
});

test('doctor reports an untested newer Copilot and overrides', t => {
  const f = fixture(t); f.fakeCopilot('1.1.0');
  const r = f.run(['doctor'], { FLEET_FEATURES: 'copilot.json-stream=off,unknown.x=on' });
  assert.equal(r.status, 0);
  const result = JSON.parse(r.stdout), v = result.vendors.copilot;
  assert.equal(v.status, 'newer-than-tested'); assert.equal(v.installed, '1.1.0');
  assert.equal(v.liveProgress, false); assert.equal(v.effort, true); assert.equal(v.context, true);
  assert.deepEqual(result.featureOverrides, { applied: ['copilot.json-stream'], ignored: ['unknown.x'] });
  assert.equal(r.stderr, '');
});

test('status uses recorded stream capability without probing', t => {
  const f = fixture(t);
  f.writeRun([{ kind: '_meta', vendor: 'copilot', stream: true, persist: 'auto', bg: true }, { kind: '_pid', pid: process.pid }]);
  const r = f.run(['status', 'h']);
  assert.equal(r.status, 0); assert.ok(!r.stdout.includes('Copilot CLI reports no live progress'));
});

test('persisted Copilot run records chosen id, explicit context and streaming', t => {
  const f = fixture(t); f.fakeCopilot();
  const r = f.run(['spawn', 'copilot', 't', '--name', 'h', '--persist', 'keep', '--context', 'default']);
  assert.equal(r.status, 0, r.stderr);
  const records = fs.readFileSync(path.join(f.data, 'runs', 'h.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(records[0].stream, true); assert.equal(records[0].opts.context, 'default');
  const session = records.find(x => x.kind === '_session');
  assert.match(session.sessionId, /^[0-9a-f-]{36}$/);
  assert.ok(r.stdout.includes(`session ${session.sessionId}`));
  assert.equal(records.at(-1).sessionId, session.sessionId); assert.equal(records.at(-1).finalText, 'OK');
});

test('workflow validates context by throwing inside the call', t => {
  const f = fixture(t), script = path.join(f.data, 'workflow.js');
  fs.writeFileSync(script, "try { await agent('t', {context:'huge'}); } catch (e) { return e.message; }");
  const r = f.run(['workflow', script, '--persist', 'ephemeral']);
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), "invalid context 'huge': use long or default");
});

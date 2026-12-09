'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const UUID = '11111111-1111-4111-8111-111111111111';

test('adapter identity and capabilities contract', () => {
  const ids = new Set();
  for (const [id, a] of Object.entries(F.ADAPTERS)) {
    assert.equal(a.id, id);
    for (const k of ['displayName', 'color', 'bin']) assert.equal(typeof a[k], 'string');
    for (const k of ['spawn', 'resume', 'liveMessaging', 'joinLive', 'steerOwned', 'liveProgress', 'effort', 'nativeEphemeral']) assert.equal(typeof a.caps[k], 'boolean');
    assert.equal(typeof a.caps.sandbox, 'string');
    assert.equal(F.VENDOR_CAPS[id], a.caps);
    F.primeVendorInfo(id, null);
    const baseline = F.detectVendor(a, null), expectedCaps = { ...a.caps };
    for (const f of a.features) if (baseline.on(f.id)) Object.assign(expectedCaps, f.caps);
    assert.deepEqual(F.capsOf(id), expectedCaps);
    assert.equal(typeof a.caps.context, 'boolean');
    assert.equal(F.parseVersion(a.testedVersions.min), a.testedVersions.min);
    assert.equal(F.parseVersion(a.testedVersions.max), a.testedVersions.max);
    assert.ok(F.cmpVersion(a.testedVersions.min, a.testedVersions.max) <= 0);
    assert.ok(Array.isArray(a.features));
    for (const f of a.features) {
      assert.ok(f.id.startsWith(`${id}.`)); assert.ok(!ids.has(f.id)); ids.add(f.id);
      assert.equal(F.parseVersion(f.since), f.since); assert.equal(F.parseVersion(f.verified), f.verified);
      assert.ok(F.cmpVersion(f.verified, a.testedVersions.max) <= 0);
      if (f.probe !== undefined) assert.ok(f.probe instanceof RegExp);
      for (const k of Object.keys(f.caps || {})) assert.ok(Object.hasOwn(a.caps, k));
      if (f.param !== undefined) assert.ok(['--effort', '--context'].includes(f.param));
    }
    assert.equal(!!a.deliver, a.caps.joinLive);
    assert.equal(a.caps.liveMessaging, a.caps.joinLive);
    if (a.acp) {
      assert.equal(typeof a.acp.head, 'function');
      assert.ok(a.acp.steps.every(k => a.steps.some(([key]) => key === k)));
      if (a.acp.feature) assert.ok(a.features.some(f => f.id === a.acp.feature));
    }
    for (const k of ['head', 'parser', 'deleteSession']) assert.equal(typeof a[k], 'function');
    assert.ok(['stdin', 'argv'].includes(a.prompt));
    assert.ok(Array.isArray(a.steps));
    for (const step of a.steps) {
      assert.equal(step.length, 2);
      const [key, fn] = step;
      assert.equal(typeof key, 'string');
      assert.equal(typeof fn, 'function');
    }
    const vi = F.detectVendor(a, null);
    const head = a.head('task', vi);
    assert.ok(Array.isArray(head));
    assert.notEqual(head, a.head('task', vi));
    assert.deepEqual(head, a.head('task', vi));
    const parser = a.parser(undefined);
    assert.equal(typeof (parser.line || parser.whole), 'function');
    assert.ok(!!parser.line !== !!parser.whole);
    if (a.tail) assert.ok(Array.isArray(a.tail));
    if (a.env) {
      const env = typeof a.env === 'function' ? a.env(F.spawnSpec({}), vi) : a.env;
      for (const value of Object.values(env)) assert.equal(typeof value, 'string');
    }
    if (a.caps.resume) assert.ok(a.steps.some(([k]) => k === 'resume'));
  }
  assert.equal(F.capsOf('unknown'), undefined);
});

test('vendor ids stay inside the adapter section', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'fleet'), 'utf8');
  const begin = '// ===== vendor adapters: BEGIN =====', end = '// ===== vendor adapters: END =====';
  assert.equal(source.split(begin).length, 2);
  assert.equal(source.split(end).length, 2);
  const start = source.indexOf(begin), stop = source.indexOf(end);
  assert.ok(start < stop);
  const core = source.slice(0, start) + source.slice(stop + end.length);
  assert.doesNotMatch(core, /(['"`])(claude|codex|copilot|opencode)\1/);
  assert.doesNotMatch(core, /vendor\s*(?:===|!==)\s*(['"`])[^'"`]+\1/);
});

function fakeAdapter(t, overrides = {}) {
  const a = {
    id: 'fake', displayName: 'Fake', color: '', bin: process.execPath,
    caps: { spawn: true, resume: true, liveMessaging: false, joinLive: false, steerOwned: false, liveProgress: true, effort: false, nativeEphemeral: true, sandbox: 'test', context: false },
    testedVersions: { min: '0.0.0', max: '1.0.0' },
    features: [{ id: 'fake.x', since: '1.0.0', verified: '1.0.0', caps: { effort: true }, param: '--effort', fix: 'fake update' }],
    prompt: 'stdin', head: () => ['run'],
    steps: [
      ['model', m => ['model', m]],
      ['writable', w => ['writable', String(w)]],
      ['keep', k => ['keep', String(k)]],
      ['resume', id => ['resume', id]],
    ],
    parser: () => ({ line: () => [] }), deleteSession: () => false,
    text: { refusals: { effort: () => ({ head: 'fake effort refused', hint: '  fake hint' }) } },
    ...overrides,
  };
  F.ADAPTERS.fake = a;
  F.primeVendorInfo('fake', null);
  t.after(() => { delete F.ADAPTERS.fake; });
  return a;
}

test('core translates and refuses a fake adapter without vendor branches', t => {
  let deleted = 0;
  fakeAdapter(t, { deleteSession: () => { deleted++; return true; } });
  assert.deepEqual(F.buildSpawnCommand('fake', 'task', { model: 'verbatim', sandbox: 'workspace-write', resumeId: UUID }), {
    cmd: process.execPath, args: ['run', 'model', 'verbatim', 'writable', 'true', 'keep', 'true', 'resume', UUID], stdin: 'task',
  });
  let stderr = '';
  const stopped = {};
  const exit = t.mock.method(process, 'exit', code => { assert.equal(code, 3); throw stopped; });
  const write = t.mock.method(process.stderr, 'write', s => { stderr += s; return true; });
  try { assert.throws(() => F.cmdSpawn(['fake', 't'], { effort: 'x' }), e => e === stopped); }
  finally { exit.mock.restore(); write.mock.restore(); }
  assert.equal(stderr, `fleet: --effort needs fake >= 1.0.0 (${process.execPath} not found on PATH).\n  Install ${process.execPath}, or drop --effort.\n`);
  for (const id of ['../x', '', null]) assert.equal(F.deleteVendorSession('fake', id), false);
  assert.equal(deleted, 0);
  assert.equal(F.deleteVendorSession('fake', UUID), true);
  assert.equal(deleted, 1);
  assert.equal(F.deleteVendorSession('unknown', UUID), false);
});

test('adapter env supports objects and functions in both command builders', t => {
  const a = fakeAdapter(t, { acp: { head: () => ['--acp'], steps: [] }, env: { STATIC: 'value' } });
  assert.deepEqual(F.buildSpawnCommand('fake', 'task', {}).env, { STATIC: 'value' });
  assert.deepEqual(F.buildAcpCommand('fake', {}).env, { STATIC: 'value' });
  a.env = (spec, vi) => {
    assert.equal(vi.id, 'fake');
    return { MODEL: spec.model || 'probe', WRITE: String(spec.writable) };
  };
  const opts = { model: 'chosen', sandbox: 'workspace-write' };
  assert.deepEqual(F.buildSpawnCommand('fake', 'task', opts).env, { MODEL: 'chosen', WRITE: 'true' });
  assert.deepEqual(F.buildAcpCommand('fake', opts).env, { MODEL: 'chosen', WRITE: 'true' });
  for (const env of [{}, () => ({}), undefined]) {
    a.env = env;
    assert.equal(Object.hasOwn(F.buildSpawnCommand('fake', 'task', {}), 'env'), false);
    assert.equal(Object.hasOwn(F.buildAcpCommand('fake', {}), 'env'), false);
  }
});

test('non-ACP command building ignores recorded run cwd', () => {
  for (const vendor of ['claude', 'codex', 'copilot']) {
    assert.deepEqual(F.buildSpawnCommand(vendor, 'task', { runCwd: '/recorded/run' }), F.buildSpawnCommand(vendor, 'task', {}));
  }
});

test('vendor detection evaluates a function env with a spec and version info', t => {
  const id = 'env-probe';
  F.ADAPTERS[id] = {
    id, bin: process.execPath, testedVersions: { min: '1.0.0', max: '1.0.0' }, features: [],
    versionArgs: ['-e', 'process.stdout.write(process.env.FAKE_VERSION)'],
    env(spec, vi) {
      assert.equal(typeof spec.writable, 'boolean');
      assert.equal(vi.id, id);
      return { FAKE_VERSION: '1.0.0' };
    },
  };
  t.after(() => { delete F.ADAPTERS[id]; });
  assert.equal(F.vendorInfo(id).version, '1.0.0');
});

test('capsOf derives the legacy messaging alias after feature overlays', t => {
  fakeAdapter(t, { features: [{ id: 'fake.messaging', since: '1.0.0', verified: '1.0.0',
    caps: { joinLive: true, liveMessaging: false, steerOwned: true } }] });
  F.primeVendorInfo('fake', { versionText: '1.0.0' });
  assert.equal(F.capsOf('fake').joinLive, true);
  assert.equal(F.capsOf('fake').liveMessaging, true);
  assert.equal(F.capsOf('fake').steerOwned, true);
  F.primeVendorInfo('fake', null);
  assert.equal(F.capsOf('fake').joinLive, false);
  assert.equal(F.capsOf('fake').liveMessaging, false);
  assert.equal(F.capsOf('fake').steerOwned, false);
});

function runChild(t, opts = {}) {
  const events = [];
  let child;
  return new Promise(resolve => {
    child = F.startSpawnChild('fake', 'task', 'test-run', opts, ev => events.push(ev),
      (code, state, stderr, ctx) => resolve({ child, code, state, stderr, ctx, events }));
    t.after(() => { if (child.exitCode === null) child.kill(); });
  });
}

test('line runner tracks state and emits the unterminated line', async t => {
  const input = [{ kind: 'assistant_text', text: 'answer' }, { kind: 'turn_complete', finalText: 'final answer' }, { kind: 'turn_failed', text: 'leftover' }];
  const output = input.map(x => JSON.stringify(x)).join('\n');
  const script = `process.stdout.write(${JSON.stringify(output)})`;
  fakeAdapter(t, {
    head: () => ['-e', script], steps: [],
    parser: vi => { assert.equal(vi.id, 'fake'); return { line: (line, ctx) => [{ vendor: 'fake', name: ctx.name, ...JSON.parse(line) }] }; },
  });
  const r = await runChild(t);
  assert.equal(r.code, 0);
  assert.deepEqual(r.events.map(({ vendor, name, ...ev }) => ev), input);
  assert.deepEqual(r.state, { finalText: 'final answer', turnOk: false, sessionId: null });
  assert.equal(r.stderr, '');
});

test('Codex unterminated thread record preserves the session id in final run state', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-last-line-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin'), data = path.join(tmp, 'data');
  fs.mkdirSync(bin);
  const script = path.join(bin, 'fake-codex.js');
  fs.writeFileSync(script, `if (process.argv[2] === '--version') process.stdout.write('codex-cli 0.134.0');
else { process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(UUID)} })); process.exitCode = 1; }
`);
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o700 });
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'fleet'), 'spawn', 'codex', 'task', '--name', 'last-line', '--persist', 'auto'], {
    encoding: 'utf8', env: { HOME: tmp, FLEET_DATA_DIR: data, PATH: bin, NO_COLOR: '1' }, timeout: 10000,
  });
  assert.equal(r.status, 1, r.stderr);
  const records = fs.readFileSync(path.join(data, 'runs/last-line.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(records.find(e => e.kind === '_session').sessionId, UUID);
  assert.equal(records.find(e => e.kind === '_end').sessionId, UUID);
  assert.equal(records.find(e => e.kind === '_end').session, 'resumable');
});

test('whole runner discovers a session before output, merges run args and cleans once', async t => {
  let prepared = 0, discovered = 0, cleaned = 0;
  const script = "process.stdout.write('whole answer'); process.stderr.write('noise')";
  fakeAdapter(t, {
    prompt: 'argv', head: () => ['-e', script],
    steps: [['runArg', (value, spec, vi) => { assert.equal(value, 'from-run'); assert.equal(vi.id, 'fake'); return []; }]],
    prepareRun: (opts, vi) => {
      assert.equal(vi.id, 'fake'); prepared++;
      return { args: { runArg: 'from-run' }, discover: () => { discovered++; return UUID; }, cleanup: () => { cleaned++; } };
    },
    parser: vi => {
      assert.equal(vi.id, 'fake');
      return { whole: (stdout, code, ctx) => {
        assert.equal(ctx.sessionId, UUID); assert.equal(code, 0);
        return [{ kind: 'assistant_text', vendor: 'fake', name: ctx.name, text: stdout }, { kind: 'turn_complete', vendor: 'fake', name: ctx.name }];
      } };
    },
    cleanStderr: s => { assert.equal(s, 'noise'); return 'clean'; },
  });
  const r = await runChild(t, { runArg: 'from-opts' });
  assert.equal(r.code, 0);
  assert.deepEqual(r.events.map(ev => ev.kind), ['session', 'assistant_text', 'turn_complete']);
  assert.deepEqual(r.events[0], { kind: 'session', vendor: 'fake', name: 'test-run', sessionId: UUID });
  assert.deepEqual(r.state, { finalText: 'whole answer', turnOk: true, sessionId: UUID });
  assert.equal(r.stderr, 'clean');
  assert.equal(prepared, 1); assert.equal(discovered, 1); assert.equal(cleaned, 1);
  r.child.fleetRun.cleanup();
  assert.equal(cleaned, 1);
});

test('rename with an unknown vendor uses the default self adapter and preserves record key order', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-adapter-rename-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const data = path.join(home, 'data');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'fleet'), 'rename', 'named', '--vendor', 'unknown', '--session', UUID, '--socket', '/fake/socket', '--token', 'opaque'], {
    encoding: 'utf8', env: { HOME: home, FLEET_DATA_DIR: data, PATH: home, NO_COLOR: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const rec = JSON.parse(fs.readFileSync(path.join(data, 'registry.json'), 'utf8')).named;
  assert.equal(rec.vendor, 'claude');
  assert.equal(rec.sessionId, UUID);
  assert.equal(rec.claudeSocket, '/fake/socket');
  assert.equal(rec.claudeToken, 'opaque');
  assert.deepEqual(Object.keys(rec), ['name', 'vendor', 'sessionId', 'cwd', 'pid', 'lastSeen', 'renamed', 'claudeSocket', 'claudeToken']);
});

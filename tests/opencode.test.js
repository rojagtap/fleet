'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const A = F.ADAPTERS.opencode;
const fixtures = path.join(__dirname, 'fixtures/opencode');
const fixture = name => fs.readFileSync(path.join(fixtures, name), 'utf8');
const probe = { versionText: fixture('version.txt'), helpText: fixture('help-run.txt') };
const vi = () => F.detectVendor(A, probe);
const S = 'ses_fleetgolden' + '0'.repeat(15);
const R = 'ses_fleetresume' + '0'.repeat(15);
const UUID = '11111111-1111-4111-8111-111111111111';

function parse(name, code = 0, ctx = { name: 'probe', sessionId: null }) {
  const p = A._test.jsonParser();
  const events = fixture(name).trim().split('\n').flatMap(line => p.line(line, ctx));
  return { p, ctx, events, end: p.end(code, ctx) };
}
const usage = (input, output, read = 0, write = 0, reasoning = 0) => ({
  input_tokens: input, output_tokens: output, reasoning_tokens: reasoning, cache_read_tokens: read, cache_write_tokens: write,
});

test('OpenCode real JSON stream completes only on exit, with usage and cost', () => {
  const { events, end, ctx } = parse('run-json.jsonl');
  assert.deepEqual(events.map(e => e.kind), ['session', 'assistant_text']);
  assert.deepEqual(events[1], { kind: 'assistant_text', vendor: 'opencode', name: 'probe', text: 'pong' });
  assert.equal(ctx.sessionId, events[0].sessionId);
  assert.deepEqual(end, [{ kind: 'turn_complete', vendor: 'opencode', name: 'probe', usage: usage(2, 5, 0, 12053), costUsd: 0.03320515, finalText: 'pong' }]);
});

test('OpenCode tool steps aggregate usage and keep the last answer', () => {
  const { events, end } = parse('tool.jsonl');
  assert.deepEqual(events.filter(e => e.kind !== 'session'), [
    { kind: 'tool_begin', vendor: 'opencode', name: 'probe', tool: 'shell', text: 'pwd' },
    { kind: 'tool_end', vendor: 'opencode', name: 'probe', tool: 'shell', ok: true },
    { kind: 'assistant_text', vendor: 'opencode', name: 'probe', text: 'OK' },
  ]);
  assert.equal(end[0].finalText, 'OK');
  assert.deepEqual(end[0].usage, usage(4, 22, 12094, 12134));
  assert.ok(Math.abs(end[0].costUsd - 0.03494964) < 1e-12);
  assert.equal(parse('resume.jsonl').end[0].finalText, '`pwd`');
});

test('OpenCode real variant, model and auth failures emit one failure without exit duplication', () => {
  for (const [name, text] of [
    ['bad-variant.jsonl', 'provider.no-route: Variant unavailable for example/model-a: nosuchvariant'],
    ['bad-model.jsonl', 'provider.no-route: Model unavailable: nosuchprov/x'],
    ['auth-401.jsonl', 'provider.auth: Token Expired'],
  ]) {
    const { events, end } = parse(name, 1);
    assert.deepEqual(events.filter(e => e.kind === 'turn_failed'), [{ kind: 'turn_failed', vendor: 'opencode', name: 'probe', text }]);
    assert.deepEqual(end, []);
  }
});

test('OpenCode signal exits, empty answers and nonzero exits fail', () => {
  for (const [code, text] of [
    [130, 'opencode was interrupted (SIGINT)'], [143, 'opencode was stopped (SIGTERM)'],
    [null, 'opencode was stopped by a signal'], [0, 'opencode returned an empty answer'], [7, 'opencode exited 7'],
  ]) {
    const p = A._test.jsonParser(), ctx = { name: 'probe' };
    p.line(fixture('tool.jsonl').split('\n')[0], ctx);
    assert.deepEqual(p.end(code, ctx), [{ kind: 'turn_failed', vendor: 'opencode', name: 'probe', text }]);
  }
  const p = A._test.jsonParser(), ctx = { name: 'probe' };
  p.line(JSON.stringify({ type: 'text', part: { text: 'unfinished' } }), ctx);
  assert.equal(p.end(0, ctx)[0].text, 'opencode returned an empty answer');
  assert.equal(parse('run-json.jsonl', 1).end[0].kind, 'turn_failed');
});

test('OpenCode parser covers retry, background wait, reasoning, malformed and changed ids', () => {
  const p = A._test.jsonParser(), ctx = { name: 'probe', sessionId: S };
  const line = o => p.line(JSON.stringify(o), ctx);
  assert.deepEqual(line({ type: 'retry', attempt: 2, error: { message: 'busy' } }), [{ kind: 'log', vendor: 'opencode', name: 'probe', text: 'retry 2: busy' }]);
  assert.equal(line({ type: 'background_wait', jobs: [{ id: 'job' }] })[0].text, 'waiting for 1 background job(s)');
  assert.deepEqual(line({ type: 'reasoning', part: { text: 'thinking' } }), [{ kind: 'reasoning', vendor: 'opencode', name: 'probe', text: 'thinking' }]);
  assert.deepEqual(p.line('  plain output  ', ctx), [{ kind: 'log', vendor: 'opencode', name: 'probe', text: 'plain output' }]);
  for (const raw of [' ', 'null', '42', 'true', '"text"', '[]', '{}']) assert.deepEqual(p.line(raw, ctx), []);
  assert.deepEqual(line({ sessionID: R }), [{ kind: 'session', vendor: 'opencode', name: 'probe', sessionId: R }]);
  assert.equal(ctx.sessionId, R);
  assert.deepEqual(line({ sessionID: R }), []);
  assert.deepEqual(line({ sessionID: UUID }), []);
  assert.equal(line({ type: 'tool_use', part: { tool: 'read', state: { status: 'error', title: 'missing', input: {} } } })[1].ok, false);
  assert.equal(A._test.jsonParser().end(0, ctx)[0].kind, 'turn_failed'); // independent parser state
});

test('OpenCode session ids use the adapter seam and descending time with random-tail short names', () => {
  assert.equal(F.deleteVendorSession('opencode', UUID), false);
  assert.equal(F.deleteVendorSession('claude', S), false);
  assert.equal(F.validSessionId('opencode', A._test.sessionId()), true);
  assert.equal(F.sessionMissing('opencode', UUID), true);
  const ids = [1000, 1001, 1002].map(now => A._test.sessionId(now));
  for (const id of ids) assert.match(id, /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.deepEqual([...ids].sort(), [...ids].reverse());
  assert.equal(F.shortIdOf('opencode', 'ses_' + 'a'.repeat(18) + 'TAIL1234', 8), 'TAIL1234');
  assert.deepEqual(A.prepareRun({ resumeId: R }, vi()), { sessionId: R });
  const run = A.prepareRun({}, vi());
  assert.equal(F.validSessionId('opencode', run.sessionId), true);
  assert.deepEqual(run.args, { newSessionId: run.sessionId });
});

function envForTest(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) if (v == null) delete process.env[k]; else process.env[k] = v;
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
}

test('OpenCode six representative commands pin argv, stdin, PWD, permissions and lifetimes', t => {
  t.mock.method(process, 'cwd', () => '/fleet-golden/here');
  envForTest(t, { OPENCODE_CONFIG_CONTENT: undefined });
  const head = ['run', '--standalone', '--format', 'json'];
  const read = ['--agent', 'fleet-read-only'], write = ['--agent', 'build', '--auto'];
  const readEnv = { OPENCODE_DISABLE_AUTOUPDATE: '1', PWD: '/fleet-golden/here', OPENCODE_CONFIG_CONTENT: A._test.configContent({}) };
  for (const [opts, args, env] of [
    [{ persist: 'ephemeral', newSessionId: S }, [...head, ...read, '--archived', '-s', S], readEnv],
    [{ bg: true, model: 'example/model-x', effort: 'high', newSessionId: S }, [...head, '-m', 'example/model-x#high', ...read, '--archived', '-s', S], readEnv],
    [{ sandbox: 'read-only', persist: 'auto', newSessionId: S }, [...head, ...read, '--archived', '-s', S], readEnv],
    [{ sandbox: 'workspace-write', cwd: '/fleet-golden/work', persist: 'auto', newSessionId: S }, [...head, ...write, '--archived', '-s', S], { OPENCODE_DISABLE_AUTOUPDATE: '1', PWD: '/fleet-golden/work' }],
    [{ resumeId: R, persist: 'auto' }, [...head, ...read, '-s', R], readEnv],
    [{ persist: 'keep', sandbox: 'workspace-write', newSessionId: S }, [...head, ...write, '-s', S], { OPENCODE_DISABLE_AUTOUPDATE: '1', PWD: '/fleet-golden/here' }],
  ]) assert.deepEqual(F.buildSpawnCommand('opencode', '-a task\nwith two lines', opts, vi()), { cmd: 'opencode', args, stdin: '-a task\nwith two lines', env: { ...env, FLEET_OPENCODE_OWNED: '1' } });
  assert.ok(!F.buildSpawnCommand('opencode', 'task', { keep: true }, vi()).args.includes('--archived'));
});

test('OpenCode config merge preserves all user keys and overrides only fleet-read-only', t => {
  const ro = JSON.parse(A._test.configContent({})).agents['fleet-read-only'];
  const original = { model: 'p/m', agents: { mine: {}, 'fleet-read-only': { permissions: [] } }, custom: { untouched: true } };
  envForTest(t, { OPENCODE_CONFIG_CONTENT: JSON.stringify(original) });
  const built = F.buildSpawnCommand('opencode', 'task', {}, vi());
  assert.deepEqual(JSON.parse(built.env.OPENCODE_CONFIG_CONTENT), { ...original, agents: { mine: {}, 'fleet-read-only': ro } });
  assert.equal(built.env.OPENCODE_CONFIG_CONTENT, JSON.stringify({ ...original, agents: { mine: {}, 'fleet-read-only': ro } }));
  assert.equal(F.buildSpawnCommand('opencode', 'task', { sandbox: 'workspace-write' }, vi()).env.OPENCODE_CONFIG_CONTENT, undefined);
  assert.deepEqual(ro.permissions.map(rule => [rule.action, rule.resource, rule.effect]), [
    ['*', '*', 'deny'], ['read', '*', 'allow'], ['glob', '*', 'allow'], ['grep', '*', 'allow'],
    ['read', '*.env', 'deny'], ['read', '*.env.*', 'deny'], ['read', '*.env.example', 'allow'],
  ]);
});

test('OpenCode preflight validates syntax and fails closed on non-JSON read-only config', t => {
  envForTest(t, { OPENCODE_CONFIG_CONTENT: undefined });
  F.primeVendorInfo('opencode', probe);
  t.after(() => F.primeVendorInfo('opencode', null));
  const check = opts => A.check(F.spawnSpec(opts));
  for (const [opts, code] of [
    [{ model: 'bare-model' }, 1], [{ effort: 'high' }, 3], [{ model: 'p/m#v', effort: 'high' }, 1],
    [{ model: 'p/m', effort: 'bad variant' }, 1],
  ]) assert.equal(check(opts).code, code);
  for (const model of ['-p/m', '/m', 'p/m#', 'p/m#v#x']) assert.equal(check({ model }).code, 1);
  for (const model of ['p/m', 'p/m/submodel#custom', 'p/m#unknown']) assert.equal(check({ model }), null);
  assert.equal(check({ model: 'p/m', effort: 'custom.variant-1' }), null);
  for (const content of ['invalid', 'null', '[]', '42']) {
    process.env.OPENCODE_CONFIG_CONTENT = content;
    assert.equal(check({}).code, 1);
    assert.equal(check({ sandbox: 'workspace-write' }), null);
    assert.throws(() => A._test.configContent(), /not a JSON object/);
  }
});

test('OpenCode feature probes and overrides control standalone, variants, auto, archive and id creation', () => {
  const all = vi();
  assert.equal(all.version, '2.2.7');
  for (const f of A.features) assert.equal(all.on(f.id), true, f.id);
  assert.match(fixture('help-root.txt'), /acp/);
  const noArchive = F.detectVendor(A, { ...probe, helpText: probe.helpText.replace('--archived', '') });
  assert.ok(!F.buildSpawnCommand('opencode', 'task', {}, noArchive).args.includes('--archived'));
  for (const feature of ['standalone', 'auto', 'model-variant', 'session-create']) {
    const split = F.detectVendor(A, probe, F.parseFeatureOverrides(`opencode.${feature}=off`));
    const command = F.buildSpawnCommand('opencode', 'task', { model: 'p/m', effort: 'high', sandbox: 'workspace-write' }, split);
    assert.equal(command.args.includes('--standalone'), feature !== 'standalone');
    assert.equal(command.args.includes('--auto'), feature !== 'auto');
    assert.equal(command.args.includes('p/m#high'), feature !== 'model-variant');
    if (feature === 'session-create') assert.deepEqual(A.prepareRun({}, split), {});
  }
  assert.equal(F.detectVendor(A, { ...probe, versionText: 'opencode v2.2.8' }).status, 'newer-than-tested');
  assert.equal(A.caps.joinLive, true); assert.equal(A.caps.steerOwned, true);
  for (const key of ['deliver', 'installHooks']) assert.equal(typeof A[key], 'function');
  assert.equal(typeof A.self.fromEnv, 'function');
  for (const key of ['tail', 'cleanStderr']) assert.equal(A[key], undefined);
  assert.equal(A.acp.feature, 'opencode.acp');
  assert.equal(A.steps.some(([key]) => key === 'cwd'), false);
});

// Every CLI test uses this fake executable and an isolated HOME/PATH/data directory.
// It replays captures with the chosen id and records argv, relevant env, cwd and stdin.
function fakeBinary(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-opencode-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin'), data = path.join(tmp, 'data'), state = path.join(tmp, 'sessions');
  const home = path.join(tmp, 'home'), cwd = path.join(tmp, 'work'), log = path.join(tmp, 'calls.jsonl');
  for (const dir of [bin, data, state, home, cwd]) fs.mkdirSync(dir);
  const executable = path.join(bin, 'opencode');
  fs.writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), env = process.env;
const fixture = name => fs.readFileSync(path.join(${JSON.stringify(fixtures)}, name), 'utf8');
function record(stdin) { fs.appendFileSync(env.FAKE_LOG, JSON.stringify({args, stdin, cwd:process.cwd(), env:{PWD:env.PWD, OPENCODE_CONFIG_CONTENT:env.OPENCODE_CONFIG_CONTENT, OPENCODE_DISABLE_AUTOUPDATE:env.OPENCODE_DISABLE_AUTOUPDATE}})+'\\n'); }
if (args[0] === '--version') { process.stdout.write(fixture('version.txt')); process.exit(0); }
if (args.includes('--help')) { process.stdout.write(fixture(args[0] === 'run' ? 'help-run.txt' : 'help-root.txt')); process.exit(0); }
if (args[0] === 'api') {
  record(null);
  const id = args.at(-1).slice('sessionID='.length);
  const rc = Number(env.FAKE_GET_RC ?? env.FAKE_RC ?? (env.FAKE_STATE && !fs.existsSync(path.join(env.FAKE_STATE,id)) ? 1 : 0));
  process.stdout.write(fixture(rc ? 'p4-get-missing.json' : 'p4-get-exists.json')); process.exit(rc);
}
if (args[0] === 'session') {
  record(null); const rc = Number(env.FAKE_DELETE_RC ?? env.FAKE_RC ?? 0);
  if (!rc && env.FAKE_STATE) fs.rmSync(path.join(env.FAKE_STATE,args.at(-1)),{force:true});
  process.stdout.write(fixture(rc ? 'p4-del-missing.out' : 'p4-del.out')); process.exit(rc);
}
let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  record(input); const index = args.indexOf('-s'), id = index < 0 ? ${JSON.stringify(S)} : args[index+1];
  if (env.FAKE_STATE) fs.writeFileSync(path.join(env.FAKE_STATE,id),'saved');
  let lines = fixture(env.FAKE_OUTPUT || 'run-json.jsonl').trim().split('\\n');
  if (env.FAKE_FIRST_ONLY) lines = lines.slice(0, 1);
  const text = lines.map(line => JSON.stringify({...JSON.parse(line),sessionID:id})).join('\\n');
  process.stdout.write(text + (env.FAKE_NO_NEWLINE ? '' : '\\n')); process.exit(Number(env.FAKE_RC || 0));
});
`, { mode: 0o700 });
  // These tests pin the run/JSON path; ACP behavior has its own transcript-backed suite.
  const env = { HOME: home, FLEET_DATA_DIR: data, PATH: bin, FAKE_LOG: log, FAKE_STATE: state, NO_COLOR: '1', FLEET_FEATURES: 'opencode.acp=off' };
  const cli = (args, extra = {}) => {
    const r = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'fleet'), ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 15000 });
    assert.ifError(r.error); return r;
  };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { tmp, bin, data, state, cwd, executable, env, cli, calls };
}

test('OpenCode existence and deletion use exact standalone argv and handle 0, 1 and missing binary', t => {
  const f = fakeBinary(t);
  envForTest(t, { PATH: f.bin, FAKE_LOG: f.env.FAKE_LOG, FAKE_STATE: undefined, FAKE_RC: '0', FAKE_GET_RC: undefined, FAKE_DELETE_RC: undefined });
  for (const rc of [0, 1]) {
    process.env.FAKE_RC = String(rc);
    assert.equal(A.sessionExists(S), rc === 0);
    assert.equal(A.deleteSession(S), rc === 0);
    const calls = f.calls();
    assert.deepEqual(calls.at(-2).args, ['api', '--standalone', 'session.get', '--param', `sessionID=${S}`]);
    assert.deepEqual(calls.at(-1).args, ['session', 'delete', '--standalone', S]);
    for (const call of calls.slice(-2)) assert.equal(call.env.OPENCODE_DISABLE_AUTOUPDATE, '1');
  }
  fs.unlinkSync(f.executable);
  assert.equal(A.sessionExists(S), true);
  assert.equal(A.deleteSession(S), false);
});

test('OpenCode foreground failure stays resumable with saved model, effort and the same id', t => {
  const f = fakeBinary(t);
  let r = f.cli(['spawn', 'opencode', '--task', '-task', '--persist', 'auto', '--name', 'h', '--model', 'p/m', '--effort', 'high'], { FAKE_RC: '1' });
  assert.equal(r.status, 1, r.stderr);
  const file = path.join(f.data, 'runs/h.jsonl');
  const records = () => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const id = records().find(e => e.kind === '_session').sessionId;
  assert.equal(F.validSessionId('opencode', id), true);
  assert.ok(fs.existsSync(path.join(f.state, id)));
  r = f.cli(['status', 'h', '--json']); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"session":\s*"resumable"/);
  r = f.cli(['resume', 'h', 'continue'], { FAKE_RC: '1', FAKE_GET_RC: '0' });
  assert.equal(r.status, 1, r.stderr);
  const runs = f.calls().filter(call => call.args[0] === 'run');
  assert.equal(runs.length, 2);
  for (const run of runs) {
    assert.equal(run.args[run.args.indexOf('-s') + 1], id);
    assert.ok(run.args.includes('p/m#high'));
  }
  assert.ok(runs[0].args.includes('--archived'));
  assert.ok(!runs[1].args.includes('--archived'));
  assert.equal(runs[1].stdin, 'continue');
  r = f.cli(['clean', 'h']); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.calls().at(-1).args, ['session', 'delete', '--standalone', id]);
  assert.ok(!fs.existsSync(path.join(f.state, id))); assert.ok(!fs.existsSync(file));
});

test('OpenCode startSpawnChild applies child cwd and PWD and finalizes an unterminated JSON line', t => {
  const f = fakeBinary(t);
  const r = f.cli(['spawn', 'opencode', 'task', '--name', 'h', '--persist', 'keep', '--sandbox', 'workspace-write', '--cwd', f.cwd], { PWD: '/stale/inherited/path', FAKE_NO_NEWLINE: '1' });
  assert.equal(r.status, 0, r.stderr);
  const call = f.calls()[0];
  assert.equal(call.cwd, fs.realpathSync(f.cwd));
  assert.equal(call.env.PWD, f.cwd);
  assert.equal(call.env.OPENCODE_CONFIG_CONTENT, undefined);
  assert.ok(call.args.includes('build')); assert.ok(call.args.includes('--auto')); assert.ok(!call.args.includes('--archived'));
  const records = fs.readFileSync(path.join(f.data, 'runs/h.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records.find(e => e.kind === '_end').finalText, 'pong');
  assert.equal(records.find(e => e.kind === '_end').turnOk, true);
});

test('OpenCode lifetimes delete ephemeral and successful auto sessions and retain failed auto or keep', t => {
  const f = fakeBinary(t);
  for (const persist of ['ephemeral', 'auto', 'keep']) for (const rc of [0, 1]) {
    const before = f.calls().length;
    const r = f.cli(['spawn', 'opencode', 'task', '--persist', persist, '--name', `${persist}-${rc}`], { FAKE_RC: String(rc), FAKE_DELETE_RC: '0' });
    assert.equal(r.status, rc, r.stderr);
    const calls = f.calls().slice(before), run = calls.find(call => call.args[0] === 'run');
    const id = run.args[run.args.indexOf('-s') + 1], deleted = persist === 'ephemeral' || (persist === 'auto' && rc === 0);
    assert.equal(calls.some(call => call.args[0] === 'session'), deleted);
    assert.equal(fs.existsSync(path.join(f.state, id)), !deleted);
    assert.equal(run.args.includes('--archived'), persist !== 'keep');
  }
});

test('OpenCode spawn refusals happen before runs or workers, including background', t => {
  const f = fakeBinary(t);
  for (const bg of [[], ['--bg']]) for (const [extra, code, text] of [
    [['--model', 'bare'], 1, 'provider/model'], [['--effort', 'high'], 3, 'needs --model'],
    [['--model', 'p/m#v', '--effort', 'high'], 1, 'already names a variant'],
    [['--context', 'default'], 3, "--context default isn't supported for opencode"],
    [['--model', 'p/m', '--effort', 'high'], 3, '--effort is disabled'],
  ]) {
    const r = f.cli(['spawn', 'opencode', 'task', '--name', 'h', ...extra, ...bg], text === '--effort is disabled' ? { FLEET_FEATURES: 'opencode.model-variant=off' } : {});
    assert.equal(r.status, code, r.stderr); assert.ok(r.stderr.includes(text), r.stderr);
    assert.ok(!fs.existsSync(path.join(f.data, 'runs/h.jsonl')));
  }
  const r = f.cli(['spawn', 'opencode', 'task'], { OPENCODE_CONFIG_CONTENT: 'not JSON' });
  assert.equal(r.status, 1); assert.match(r.stderr, /not a JSON object/);
  assert.deepEqual(f.calls(), []);
});

test('OpenCode background runs stream progress, finalize and delete successful auto sessions without ACP', async t => {
  const f = fakeBinary(t);
  const r = f.cli(['spawn', 'opencode', 'task', '--bg', '--name', 'h', '--model', 'p/m', '--effort', 'high']);
  assert.equal(r.status, 0, r.stderr);
  const file = path.join(f.data, 'runs/h.jsonl');
  let records;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    records = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (records.some(e => e.kind === '_end')) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const meta = records.find(e => e.kind === '_meta'), end = records.find(e => e.kind === '_end');
  assert.ok(end, 'background writer did not finish');
  assert.equal(meta.persist, 'auto'); assert.equal(meta.bg, true); assert.equal(!!meta.acp, false);
  assert.equal(end.status, 'done'); assert.equal(end.session, 'deleted');
  assert.equal(records.find(e => e.kind === 'assistant_text').text, 'pong');
  const complete = records.find(e => e.kind === 'turn_complete');
  assert.equal(complete.finalText, 'pong'); assert.deepEqual(complete.usage, usage(2, 5, 0, 12053));
  assert.equal(complete.costUsd, 0.03320515);
  assert.ok(!fs.existsSync(path.join(f.state, end.sessionId)));
  assert.ok(!records.some(e => e.kind === '_acp'));
  const run = f.calls().find(call => call.args[0] === 'run');
  assert.ok(run.args.includes('p/m#high')); assert.ok(run.args.includes('--archived'));
});

test('OpenCode resume preflight refuses invalid overrides without changing the run log', t => {
  const f = fakeBinary(t);
  const r = f.cli(['spawn', 'opencode', 'task', '--persist', 'auto', '--name', 'h'], { FAKE_RC: '1' });
  assert.equal(r.status, 1, r.stderr);
  const file = path.join(f.data, 'runs/h.jsonl'), before = fs.readFileSync(file, 'utf8');
  const bad = f.cli(['resume', 'h', '--effort', 'high']);
  assert.equal(bad.status, 3, bad.stderr); assert.match(bad.stderr, /needs --model/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  const missing = f.cli(['resume', 'h'], { FAKE_GET_RC: '1' });
  assert.equal(missing.status, 1); assert.match(missing.stderr, /no longer exists/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('OpenCode workflow agents use the adapter and surface preflight failures as exceptions', t => {
  const f = fakeBinary(t), script = path.join(f.tmp, 'workflow.js');
  fs.writeFileSync(script, "return await agent('task', {vendor:'opencode', model:'p/m', effort:'custom', label:'worker'});\n");
  let r = f.cli(['workflow', script, '--name', 'wf']);
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), 'pong');
  assert.ok(f.calls().find(call => call.args[0] === 'run').args.includes('p/m#custom'));
  assert.ok(f.calls().some(call => call.args[0] === 'session'));
  fs.writeFileSync(script, "try { await agent('task', {vendor:'opencode', effort:'high', label:'invalid-worker'}); } catch (e) { return e.message; }\n");
  const before = f.calls().length;
  r = f.cli(['workflow', script, '--name', 'wf-bad', '--persist', 'ephemeral']);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /needs --model/);
  assert.match(r.stderr, /invalid-worker: --effort/); assert.equal(f.calls().length, before);
});

test('OpenCode help, doctor and messaging refusals describe this adapter scope', t => {
  const f = fakeBinary(t);
  let r = f.cli(['--help']); assert.equal(r.status, 0);
  assert.match(r.stdout, /spawn <claude\|codex\|copilot\|opencode>/);
  r = f.cli(['doctor']); assert.equal(r.status, 0, r.stderr);
  const doctor = JSON.parse(r.stdout), row = doctor.vendors.opencode;
  assert.equal(row.installed, '2.2.7'); assert.equal(row.joinLive, true); assert.equal(row.steerOwned, false);
  assert.ok(doctor.notes.some(note => note.includes('--standalone')));
  r = f.cli(['register', '--vendor', 'opencode', '--name', 'h'], { FLEET_FEATURES: 'opencode.live=off' });
  assert.equal(r.status, 3); assert.match(r.stderr, /Remove FLEET_FEATURES opencode.live=off/);
  assert.equal(F.refusalMessage('send', { vendor: 'opencode', name: 'h', message: 'task' }).hint, '  Remove FLEET_FEATURES opencode.live=off.');
  assert.equal(F.refusalMessage('send-running', { vendor: 'opencode', name: 'h', message: 'task' }).hint.includes('fleet stop h && fleet resume h "task"'), true);
});

test('OpenCode each captured help marker gates only its own feature, and overrides win', () => {
  const markers = {
    'run-json': 'choices: default, json', standalone: '--standalone',
    'session-create': 'or to create if it does not exist', 'model-variant': 'provider/model#variant',
    archived: '--archived', auto: '--auto',
  };
  for (const [name, marker] of Object.entries(markers)) {
    // --standalone also occurs in the --print-logs description.
    const partial = { ...probe, helpText: probe.helpText.replaceAll(marker, '') };
    const detected = F.detectVendor(A, partial);
    for (const feature of A.features) {
      assert.equal(detected.on(feature.id), feature.id !== `opencode.${name}`, feature.id);
      assert.equal(detected.features[feature.id].source, feature.probe ? 'probe' : 'version');
    }
    const forced = F.detectVendor(A, partial, F.parseFeatureOverrides(`opencode.${name}=on`));
    assert.equal(forced.on(`opencode.${name}`), true);
    assert.equal(forced.features[`opencode.${name}`].source, 'override');
  }
  const versionOnly = F.detectVendor(A, { versionText: 'opencode v2.2.6', helpText: null });
  for (const feature of A.features) assert.equal(versionOnly.on(feature.id), false, feature.id);
});

test('OpenCode parser joins whole text parts and preserves the last answer across a tool-only step', () => {
  const p = A._test.jsonParser(), ctx = { name: 'parts', sessionId: S };
  const line = value => p.line(JSON.stringify(value), ctx);
  line({ type: 'step_start' });
  line({ type: 'text', part: { text: 'first' } });
  line({ type: 'text', part: { text: 'second' } });
  line({ type: 'step_finish', part: { tokens: { reasoning: 3 }, cost: 0 } });
  line({ type: 'step_start' });
  const fallback = line({ type: 'tool_use' });
  assert.deepEqual(fallback.map(e => [e.kind, e.tool, e.text, e.ok]), [
    ['tool_begin', 'tool', '{}', undefined], ['tool_end', 'tool', undefined, false],
  ]);
  const title = line({ type: 'tool_use', part: { state: { title: 'x'.repeat(130), status: 'completed' } } });
  assert.equal(title[0].text, 'x'.repeat(120)); assert.equal(title[1].ok, true);
  const input = line({ type: 'tool_use', part: { state: { input: { file: '/work/file' } } } });
  assert.equal(input[0].text, '{"file":"/work/file"}');
  line({ type: 'step_finish' });
  assert.deepEqual(p.end(0, ctx), [{ kind: 'turn_complete', vendor: 'opencode', name: 'parts',
    usage: usage(0, 0, 0, 0, 3), costUsd: 0, finalText: 'first\nsecond' }]);
  assert.equal(line({ type: 'retry' })[0].text, 'retry :');
  assert.equal(line({ type: 'background_wait' })[0].text, 'waiting for 0 background job(s)');
  assert.equal(line({ type: 'error' })[0].text, 'error');
  assert.deepEqual(p.end(1, ctx), []);
});

test('OpenCode unknown CLI outcomes preserve existence but never report deletion success', t => {
  let outcome;
  const mock = t.mock.method(cp, 'spawnSync', () => outcome);
  const modulePath = require.resolve('../fleet'), previous = require.cache[modulePath];
  delete require.cache[modulePath];
  let fresh;
  try { fresh = require('../fleet'); }
  finally { mock.mock.restore(); require.cache[modulePath] = previous; }
  for (outcome of [{ error: { code: 'ETIMEDOUT' }, status: null }, { status: null }, { status: 2 }]) {
    assert.equal(fresh.ADAPTERS.opencode.sessionExists(S), outcome.status !== 2);
    assert.equal(fresh.ADAPTERS.opencode.deleteSession(S), false);
  }
});

test('OpenCode parser discovers an unchosen id and keeps deletion/status correct when id creation is off', t => {
  const f = fakeBinary(t);
  const r = f.cli(['spawn', 'opencode', 'task', '--name', 'fallback', '--persist', 'auto'],
    { FLEET_FEATURES: 'opencode.acp=off,opencode.session-create=off' });
  assert.equal(r.status, 0, r.stderr);
  const run = f.calls().find(call => call.args[0] === 'run');
  assert.ok(!run.args.includes('-s'));
  assert.deepEqual(f.calls().at(-1).args, ['session', 'delete', '--standalone', S]);
  const status = f.cli(['status', 'fallback', '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /"session":\s*"deleted"/);
});

test('OpenCode failed deletion remains visible and clean retries the same opaque id', t => {
  const f = fakeBinary(t);
  const r = f.cli(['spawn', 'opencode', 'task', '--name', 'retry-delete', '--persist', 'auto'], { FAKE_DELETE_RC: '1' });
  assert.equal(r.status, 0, r.stderr);
  const records = fs.readFileSync(path.join(f.data, 'runs/retry-delete.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const end = records.find(e => e.kind === '_end');
  assert.equal(end.session, 'delete-failed');
  assert.ok(fs.existsSync(path.join(f.state, end.sessionId)));
  const clean = f.cli(['clean', 'retry-delete']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(f.calls().at(-1).args, ['session', 'delete', '--standalone', end.sessionId]);
  assert.ok(!fs.existsSync(path.join(f.state, end.sessionId)));
});

test('OpenCode durable workflow resumes the failed call, caches completed calls and deletes sessions', t => {
  const f = fakeBinary(t), script = path.join(f.tmp, 'durable.js');
  fs.writeFileSync(script, `
const result = await agent('remember task', {vendor:'opencode', model:'p/m', effort:'custom'});
if (result === null) throw new Error('agent failed');
if (!args.finish) throw new Error('after agent');
return result;
`);
  let r = f.cli(['workflow', script, '--name', 'durable', '--persist', 'keep'], { FAKE_RC: '1' });
  assert.equal(r.status, 1, r.stderr);
  const dir = path.join(f.data, 'wf-runs/durable');
  const journal = () => fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const saved = journal().find(e => e.kind === 'call_session');
  assert.equal(saved.vendor, 'opencode'); assert.ok(F.validSessionId('opencode', saved.sessionId));
  r = f.cli(['status', 'durable', '--json']);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /resumable — continue with: fleet resume durable/);
  r = f.cli(['resume', 'durable']);
  assert.equal(r.status, 1, r.stderr); assert.match(r.stderr, /after agent/);
  const resumed = f.calls().filter(call => call.args[0] === 'run').at(-1);
  assert.equal(resumed.args[resumed.args.indexOf('-s') + 1], saved.sessionId);
  assert.ok(!resumed.args.includes('--archived')); assert.ok(resumed.args.includes('p/m#custom'));
  assert.match(resumed.stdin, /interrupted before finishing/);
  assert.ok(journal().some(e => e.kind === 'call_done' && e.sessionId === saved.sessionId));
  assert.ok(!fs.existsSync(path.join(f.state, saved.sessionId)));
  // Change workflow input in its saved metadata, preserving the call identity and journal.
  const metaFile = path.join(dir, 'meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  fs.writeFileSync(metaFile, JSON.stringify({ ...meta, args: { finish: true } }));
  const before = f.calls().length;
  r = f.cli(['resume', 'durable']);
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), 'pong');
  assert.equal(f.calls().length, before);
  assert.deepEqual(JSON.parse(fs.readFileSync(metaFile, 'utf8')).counts, { cached: 1, resumed: 0, fresh: 0 });
});

test('OpenCode workflow clean deletes unfinished ids, and a missing saved session runs fresh', t => {
  const f = fakeBinary(t), script = path.join(f.tmp, 'failed.js');
  fs.writeFileSync(script, "await agent('task', {vendor:'opencode'}); throw new Error('unfinished');\n");
  for (const name of ['clean-wf', 'missing-wf']) {
    const r = f.cli(['workflow', script, '--name', name], { FAKE_RC: '1' });
    assert.equal(r.status, 1, r.stderr);
  }
  const journalId = name => fs.readFileSync(path.join(f.data, `wf-runs/${name}/journal.jsonl`), 'utf8').trim().split('\n').map(JSON.parse).find(e => e.kind === 'call_session').sessionId;
  const cleanId = journalId('clean-wf'), missingId = journalId('missing-wf');
  const clean = f.cli(['clean', 'clean-wf']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(f.calls().at(-1).args, ['session', 'delete', '--standalone', cleanId]);
  assert.ok(!fs.existsSync(path.join(f.state, cleanId)));
  assert.ok(!fs.existsSync(path.join(f.data, 'wf-runs/clean-wf')));
  fs.unlinkSync(path.join(f.state, missingId));
  const resumed = f.cli(['resume', 'missing-wf'], { FAKE_RC: '1' });
  assert.equal(resumed.status, 1, resumed.stderr); assert.match(resumed.stderr, /session is gone — running fresh/);
  const run = f.calls().filter(call => call.args[0] === 'run').at(-1);
  assert.notEqual(run.args[run.args.indexOf('-s') + 1], missingId);
  assert.equal(run.stdin, 'task'); assert.ok(run.args.includes('--archived'));
});

test('OpenCode read-only refuses when the standalone gate is off (shared service would drop the read-only agent)', t => {
  const f = fakeBinary(t);
  const r = f.cli(['spawn', 'opencode', 'task'], { FLEET_FEATURES: 'opencode.acp=off,opencode.standalone=off' });
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /read-only for opencode needs feature opencode.standalone/);
  assert.deepEqual(f.calls(), []);
  const w = f.cli(['spawn', 'opencode', 'task', '--sandbox', 'workspace-write'], { FLEET_FEATURES: 'opencode.acp=off,opencode.standalone=off' });
  assert.equal(w.status, 0, w.stderr);
  const run = f.calls().filter(call => call.args[0] === 'run').at(-1);
  assert.ok(!run.args.includes('--standalone'));
});

test('OpenCode disabled JSON feature refuses the line transport before spawning',
  t => {
    const f = fakeBinary(t);
    const r = f.cli(['spawn', 'opencode', 'task'], { FLEET_FEATURES: 'opencode.acp=off,opencode.run-json=off' });
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /needs feature opencode.run-json.*no plain-text parser/);
    assert.match(r.stderr, /remove FLEET_FEATURES opencode.run-json=off/);
    assert.deepEqual(f.calls(), []);
  });

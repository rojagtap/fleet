'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const F = require('../fleet');
const fixtures = path.join(__dirname, 'fixtures/opencode');
const fake = path.join(fixtures, 'fake-opencode-acp.js');
const fleet = path.join(__dirname, '..', 'fleet');
const transcript = fs.readFileSync(path.join(fixtures, 'acp-transcript.jsonl'), 'utf8').trim().split('\n')
  .filter(line => line.startsWith('<< ')).map(line => JSON.parse(line.slice(3)));
const sessionId = transcript.find(m => m.id === 2).result.sessionId;
const vi = () => F.detectVendor(F.ADAPTERS.opencode, {
  versionText: fs.readFileSync(path.join(fixtures, 'version.txt'), 'utf8'),
  helpText: fs.readFileSync(path.join(fixtures, 'help-run.txt'), 'utf8'),
});
async function waitFor(pred) {
  const until = Date.now() + 10000;
  while (true) { const value = pred(); if (value) return value; if (Date.now() > until) throw new Error('wait timed out'); await new Promise(r => setTimeout(r, 20)); }
}
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
function fixture(t, extra = {}) {
  // Keep Unix socket paths below the platform limit; use the canonical path for cwd matching.
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', 'fleet-oc-acp-')));
  const bin = path.join(tmp, 'bin'), data = path.join(tmp, 'data'), logFile = path.join(tmp, 'acp.jsonl'), cliLog = path.join(tmp, 'cli.jsonl');
  const cwd = path.join(tmp, 'a'), otherCwd = path.join(tmp, 'b');
  for (const dir of [bin, cwd, otherCwd]) fs.mkdirSync(dir);
  const executable = path.join(bin, 'opencode');
  fs.writeFileSync(executable, `#!/bin/sh
case "$1" in
--version) printf '%s' ${quote(fs.readFileSync(path.join(fixtures, 'version.txt'), 'utf8'))} ;;
run) printf '%s' ${quote(fs.readFileSync(path.join(fixtures, 'help-run.txt'), 'utf8'))} ;;
acp) exec ${quote(process.execPath)} ${quote(fake)} "$@" ;;
*) exec ${quote(process.execPath)} -e 'require("node:fs").appendFileSync(process.env.FAKE_CLI_LOG,JSON.stringify(process.argv.slice(1))+"\\n")' -- "$@" ;;
esac
`, { mode: 0o700 });
  const env = { HOME: tmp, FLEET_DATA_DIR: data, PATH: bin, NO_COLOR: '1', FAKE_ACP_LOG: logFile, FAKE_CLI_LOG: cliLog, ...extra };
  const readLines = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const log = () => readLines(logFile), cliCalls = () => readLines(cliLog), records = () => readLines(path.join(data, 'runs/h.jsonl'));
  const cli = (args, overrides = {}, dir = cwd) => {
    const r = spawnSync(process.execPath, [fleet, ...args], { env: { ...env, ...overrides }, cwd: dir, encoding: 'utf8', timeout: 10000 });
    assert.ifError(r.error); return r;
  };
  t.after(async () => {
    const all = records();
    if (all.length && all.at(-1).kind !== '_end') {
      cli(['stop', 'h']); await waitFor(() => records().some(m => m.kind === '_end'));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  return { env, executable, cwd, otherCwd, log, cliCalls, records, cli };
}
let runnerId = 0;
function runner(t, task, opts = {}, extra = {}) {
  const f = fixture(t, extra), a = F.ADAPTERS.opencode;
  const vendor = `oc-test-${runnerId++}`;
  F.ADAPTERS[vendor] = { ...a, bin: f.executable, env: (spec, vi) => ({ ...a.env(spec, vi), ...f.env }) };
  F.primeVendorInfo(vendor, vi());
  t.after(() => { F.primeVendorInfo(vendor, null); delete F.ADAPTERS[vendor]; });
  const events = [];
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const run = F.startAcpChild(vendor, task, 'h', { bg: true, cwd: f.cwd, ...opts }, e => events.push(e), (code, state) => finish({ code, state }));
  t.after(() => { if (run.child.exitCode === null) run.child.kill(); });
  return { ...f, run, done, events };
}
const setters = f => f.log().filter(m => m.method === 'session/set_config_option').map(m => [m.params.configId, m.params.value]);
test('OpenCode read-only ACP uses no flags and configures the primary visible agent before prompting', async t => {
  const f = runner(t, 'task');
  assert.equal((await f.done).code, 0);
  assert.deepEqual(f.log()[0].argv, ['acp']);
  const env = f.log()[0].env, agent = JSON.parse(env.OPENCODE_CONFIG_CONTENT).agents['fleet-read-only'];
  assert.equal(agent.mode, 'primary'); assert.ok(!agent.hidden);
  assert.equal(env.FLEET_OPENCODE_OWNED, '1'); assert.equal(env.PWD, f.cwd);
  assert.deepEqual(f.log().filter(m => m.method).map(m => m.method), ['initialize', 'session/new', 'session/set_config_option', 'session/prompt']);
  assert.deepEqual(f.log()[2].params, { cwd: f.cwd, mcpServers: [] });
  assert.deepEqual(setters(f), [['mode', 'fleet-read-only']]);
  assert.equal(f.events.at(-1).usage.inputTokens, 2);
  assert.equal(f.events.at(-1).costUsd, 0.034644499999999995);
});
test('OpenCode ACP re-reads effort options after model selection and splits #variant', async t => {
  for (const opts of [{ model: 'example/model-a', effort: 'high' }, { model: 'example/model-a#high' }]) {
    const f = runner(t, 'task', { ...opts, sandbox: 'workspace-write' });
    assert.equal((await f.done).code, 0);
    assert.deepEqual(setters(f), [['model', 'example/model-a'], ['effort', 'high'], ['mode', 'build']]);
  }
});
test('OpenCode ACP fails closed for unavailable effort, bare model, missing read-only mode and RPC errors', async t => {
  for (const [opts, extra, text] of [
    [{ model: 'example/model-b', effort: 'high' }, {}, /--effort high can't be applied/],
    [{ effort: 'high' }, {}, /offers no effort setting/],
    [{ model: 'gpt-x' }, {}, /choices: example\//],
    [{}, { FAKE_MISSING_AGENT: '1' }, /--sandbox fleet-read-only isn't available/],
    [{}, { FAKE_CONFIG_ERROR: '1' }, /configuration rejected/],
  ]) {
    const f = runner(t, 'task', opts, extra);
    const result = await f.done;
    assert.equal(result.code, 1); assert.equal(result.state.sessionId, sessionId);
    assert.equal(f.events[0].kind, 'session'); assert.match(f.events.at(-1).text, text);
    assert.ok(!f.log().some(m => m.method === 'session/prompt'));
  }
});
test('OpenCode ACP permissions reject read-only asks and select allow_once for writable asks', async t => {
  for (const [sandbox, optionId] of [['read-only', 'reject_once'], ['workspace-write', 'allow_once']]) {
    const f = runner(t, 'PERMISSION', { sandbox });
    assert.equal((await f.done).code, 0);
    assert.deepEqual(f.log().find(m => m.id === 'permission').result, { outcome: { outcome: 'selected', optionId } });
  }
  const permission = F.ADAPTERS.opencode.acp.permission;
  assert.deepEqual(permission([], { writable: false }), { outcome: 'cancelled' });
  assert.deepEqual(permission([{ kind: 'allow_always', optionId: 'a' }], { writable: false }), { outcome: 'cancelled' });
});
test('OpenCode ACP interrupted steering and queued steering replay cancel and end_turn', async t => {
  for (const queue of [false, true]) {
    const f = runner(t, 'SLEEP', {}, { FAKE_SLEEP_MS: '200' });
    await waitFor(() => f.events.some(e => e.kind === 'tool_begin'));
    assert.equal(f.run.deliver('direction', queue), queue ? 'queued' : 'interrupted');
    assert.equal((await f.done).code, 0);
    const log = f.log(), prompts = log.filter(m => m.method === 'session/prompt');
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1].params.prompt[0].text, (queue ? '' : F.ACP_INTERRUPTED_NOTE + '\n\n') + 'direction');
    assert.equal(log.some(m => m.method === 'session/cancel'), !queue);
    assert.equal(f.events.filter(e => e.kind === 'turn_complete').length, queue ? 2 : 1);
    if (!queue) assert.ok(f.events.some(e => e.kind === 'tool_end' && e.ok === false));
    assert.equal(f.events.at(-1).costUsd, 0.03781249999999999);
  }
});
test('OpenCode transcript normalizes tool failure and cumulative USD cost without summing', () => {
  const turn = { text: '', thought: '', last: '', tools: new Map(), cancelSent: false, costUsd: null };
  const events = transcript.filter(m => m.method === 'session/update').flatMap(m => F.normalizeAcpUpdate(m.params, turn, {}));
  assert.ok(events.some(e => e.kind === 'tool_begin' && e.text === 'shell'));
  assert.ok(events.some(e => e.kind === 'tool_end' && e.ok === false));
  assert.equal(turn.costUsd, 0.03781249999999999);
  F.normalizeAcpUpdate({ update: { sessionUpdate: 'usage_update', cost: { currency: 'EUR', amount: 100 } } }, turn, {});
  assert.equal(turn.costUsd, 0.03781249999999999);
});
test('OpenCode ACP feature is version-gated independently of run help', () => {
  const a = F.ADAPTERS.opencode;
  assert.equal(vi().on('opencode.acp'), true);
  assert.equal(F.detectVendor(a, { versionText: 'opencode v2.2.6', helpText: 'acp' }).on('opencode.acp'), false);
  const off = F.detectVendor(a, { versionText: 'opencode v2.2.7' }, F.parseFeatureOverrides('opencode.acp=off'));
  assert.equal(F.acpEnabled('opencode', off), false);
});
test('OpenCode --bg ACP successful auto sessions are deleted with the captured id', async t => {
  const f = fixture(t);
  const r = f.cli(['spawn', 'opencode', 'task', '--bg', '--name', 'h']);
  assert.equal(r.status, 0, r.stderr);
  const end = await waitFor(() => f.records().find(m => m.kind === '_end'));
  assert.equal(f.records()[0].acp, true); assert.equal(end.status, 'done'); assert.equal(end.session, 'deleted');
  assert.deepEqual(f.cliCalls(), [['session', 'delete', '--standalone', sessionId]]);
});
test('OpenCode failed ACP startup records a resumable id and resumes in stored cwd from another directory', async t => {
  const f = fixture(t);
  let r = f.cli(['spawn', 'opencode', 'task', '--bg', '--name', 'h'], { FAKE_CONFIG_ERROR: '1' });
  assert.equal(r.status, 0, r.stderr);
  const end = await waitFor(() => f.records().find(m => m.kind === '_end'));
  assert.equal(end.code, 1); assert.equal(end.session, 'resumable'); assert.equal(end.sessionId, sessionId);
  assert.ok(!f.log().some(m => m.method === 'session/prompt'));
  r = f.cli(['resume', 'h', 'continue'], { FAKE_STORED_CWD: f.cwd }, f.otherCwd);
  assert.equal(r.status, 0, r.stderr);
  await waitFor(() => f.records().filter(m => m.kind === '_end').length === 2);
  assert.deepEqual(f.log().find(m => m.method === 'session/load').params, { sessionId, cwd: f.cwd, mcpServers: [] });
  assert.equal(f.records().at(-1).status, 'done');
});
test('OpenCode CLI bare models fail at ACP startup, while context is refused before spawn', async t => {
  const f = fixture(t);
  let r = f.cli(['spawn', 'opencode', 'task', '--bg', '--name', 'h', '--model', 'gpt-x']);
  assert.equal(r.status, 0, r.stderr);
  await waitFor(() => f.records().find(m => m.kind === '_end'));
  assert.match(f.records().find(m => m.kind === 'turn_failed').text, /choices:/);
  assert.ok(!f.log().some(m => m.method === 'session/prompt'));
  r = f.cli(['spawn', 'opencode', 'task', '--bg', '--name', 'context', '--context', 'default']);
  assert.equal(r.status, 3, r.stderr);
});
for (const queue of [false, true]) test(`OpenCode fleet send ${queue ? '--queue waits' : 'interrupts'} an ACP background agent`, async t => {
  const f = fixture(t, { FAKE_SLEEP_MS: '1500' });
  assert.equal(f.cli(['spawn', 'opencode', 'SLEEP', '--bg', '--name', 'h']).status, 0);
  const endpoint = await waitFor(() => f.records().find(m => m.kind === '_acp'));
  if (endpoint.error) {
    assert.match(endpoint.error, /listen EPERM:/);
    t.skip('sandbox denies Unix socket binding: ' + endpoint.error); return;
  }
  await waitFor(() => f.records().some(m => m.kind === 'tool_begin'));
  const sent = f.cli(['send', 'h', 'direction', ...(queue ? ['--queue'] : [])]);
  assert.equal(sent.status, 0, sent.stderr);
  await waitFor(() => f.records().find(m => m.kind === '_end'));
  const prompts = f.log().filter(m => m.method === 'session/prompt');
  assert.equal(prompts[1].params.prompt[0].text, (queue ? '' : F.ACP_INTERRUPTED_NOTE + '\n\n') + 'direction');
  assert.equal(f.log().some(m => m.method === 'session/cancel'), !queue);
});

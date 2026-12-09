'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const U = '11111111-1111-4111-8111-111111111111';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oldProbe = { versionText: '0.0.369\nCommit: 83653a1', helpText: fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-0.0.369.txt'), 'utf8') };
const vi = id => F.detectVendor(F.ADAPTERS[id], id === 'copilot' ? { versionText: 'GitHub Copilot CLI 1.0.107.', helpText: fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8') } : null);
function refusal(t, args, opts, code, text) {
  let stderr = '';
  const stopped = {};
  const exit = t.mock.method(process, 'exit', n => { assert.equal(n, code); throw stopped; });
  const write = t.mock.method(process.stderr, 'write', s => { stderr += s; return true; });
  try { assert.throws(() => F.cmdSpawn(args, opts), e => e === stopped); }
  finally { exit.mock.restore(); write.mock.restore(); }
  assert.ok(stderr.includes(text), stderr);
}

test('Claude context transforms aliases only, or strips an explicit suffix', () => {
  for (const [model, context, expected] of [['opus', 'long', 'opus[1m]'], ['sonnet', undefined, 'sonnet[1m]'], ['sonnet[1m]', 'default', 'sonnet'], ['opus[1M]', 'default', 'opus'], ['claude-opus-5-5', 'long', 'claude-opus-5-5'], ['arbitrary[1m]', 'long', 'arbitrary[1m]']]) {
    const args = F.buildSpawnCommand('claude', 'T', { model, context }, vi('claude')).args;
    assert.equal(args[args.indexOf('--model') + 1], expected);
  }
  assert.ok(!F.buildSpawnCommand('claude', 'T', {}, vi('claude')).args.includes('--model'));
});

test('Codex long keeps argv and placement; default is refused; invalid context is an error', t => {
  F.primeVendorInfo('codex', null);
  assert.deepEqual(F.buildSpawnCommand('codex', 'T', { model: 'm', effort: 'high', context: 'long', cwd: '/work', resumeId: U }), {
    cmd: 'codex', args: ['exec', '--json', '--skip-git-repo-check', '--model', 'm', '--config', 'model_reasoning_effort="high"', '-s', 'read-only', '-C', '/work', 'resume', U, '-'], stdin: 'T',
  });
  refusal(t, ['codex', 't'], { context: 'default' }, 3, "--context default isn't supported for codex");
  refusal(t, ['codex', 't'], { context: 'huge' }, 1, "invalid --context 'huge': use long or default");
  assert.deepEqual(F.parseArgs(['spawn', 'codex', 't', '--context', 'default']).opts, { context: 'default' });
});

test('Copilot chooses a fresh UUID and translates fresh/write/resume independently', () => {
  const a = F.ADAPTERS.copilot, v = vi('copilot');
  const run = a.prepareRun({}, v);
  assert.match(run.sessionId, UUID_RE); assert.equal(run.args.newSessionId, run.sessionId);
  assert.equal(run.discover, undefined); assert.equal(run.cleanup, undefined);
  assert.deepEqual(a.prepareRun({ resumeId: U }, v), { sessionId: U });
  const head = ['-p', 'T', '--allow-all-tools', '--no-color', '--output-format', 'json', '--model', 'm', '--reasoning-effort', 'high', '--context', 'long_context'];
  const deny = ['--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps'];
  for (const [opts, expected] of [
    [{ newSessionId: U }, [...head, ...deny, '--session-id', U]],
    [{ newSessionId: U, sandbox: 'workspace-write' }, [...head, '--session-id', U]],
    [{ resumeId: U }, [...head, ...deny, '--session-id', U]],
  ]) assert.deepEqual(F.buildSpawnCommand('copilot', 'T', { model: 'm', effort: 'high', ...opts }, v).args, expected);
  assert.ok(F.buildSpawnCommand('copilot', 'T', { context: 'default', effort: 'anything' }, v).args.includes('default'));
  assert.ok(F.buildSpawnCommand('copilot', 'T', { effort: 'anything' }, v).args.includes('anything'));
});

test('Copilot missing/old preserves argv and independently falls back each feature', t => {
  const a = F.ADAPTERS.copilot;
  F.primeVendorInfo('copilot', null);
  for (const probe of [null, oldProbe]) {
    const v = F.detectVendor(a, probe);
    assert.deepEqual(F.buildSpawnCommand('copilot', 'T', { logDir: '/logs', resumeId: U, context: 'long' }, v).args,
      ['-p', 'T', '-s', '--allow-all-tools', '--no-color', '--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps', '--log-dir', '/logs', '--resume', U]);
    assert.equal(typeof a.parser(v).whole, 'function');
  }
  refusal(t, ['copilot', 't'], { context: 'default' }, 3, '--context needs copilot >= 1.0.107 (copilot not found on PATH).');
  F.primeVendorInfo('copilot', oldProbe);
  refusal(t, ['copilot', 't'], { context: 'default' }, 3, '--context needs copilot >= 1.0.107 (installed: 0.0.369). Update with: copilot update');
  for (const f of a.features) {
    const split = F.detectVendor(a, { versionText: '1.0.107', helpText: '--output-format --session-id --reasoning-effort --context' }, F.parseFeatureOverrides(`${f.id}=off`));
    const args = F.buildSpawnCommand('copilot', 'T', { effort: 'high', resumeId: U }, split).args;
    assert.equal(args.includes('--output-format'), f.id !== 'copilot.json-stream');
    assert.equal(args.includes('--session-id'), f.id !== 'copilot.session-id');
    assert.equal(args.includes('--reasoning-effort'), f.id !== 'copilot.reasoning-effort');
    assert.equal(args.includes('--context'), f.id !== 'copilot.context');
    if (f.id === 'copilot.session-id') {
      const run = a.prepareRun({}, split);
      assert.ok(run.args.logDir); assert.equal(typeof run.discover, 'function'); run.cleanup();
    }
  }
});

test('Claude and Codex translate verbatim model/effort, sandbox, cwd and resume', () => {
  const opts = { model: 'vendor-model', effort: 'vendor-effort', context: 'long', sandbox: 'workspace-write', cwd: '/work', resumeId: U, persist: 'ephemeral' };
  assert.deepEqual(F.buildSpawnCommand('claude', 'T', opts, vi('claude')), {
    cmd: 'claude', args: ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'vendor-model', '--effort', 'vendor-effort', '--permission-mode', 'auto', '--resume', U], stdin: 'T',
  });
  assert.deepEqual(F.buildSpawnCommand('codex', 'T', opts, vi('codex')), {
    cmd: 'codex', args: ['exec', '--json', '--skip-git-repo-check', '--model', 'vendor-model', '--config', 'model_reasoning_effort="vendor-effort"', '-s', 'workspace-write', '-C', '/work', 'resume', U, '-'], stdin: 'T',
  });
});

test('persistence and both sandboxes translate per vendor and Copilot version', () => {
  const cases = [
    ['claude', vi('claude'), '--no-session-persistence', ['--permission-mode', 'plan'], ['--permission-mode', 'auto']],
    ['codex', vi('codex'), '--ephemeral', ['-s', 'read-only'], ['-s', 'workspace-write']],
    ['copilot', vi('copilot'), null, ['--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps'], []],
    ['copilot', F.detectVendor(F.ADAPTERS.copilot, oldProbe), null, ['--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps'], []],
  ];
  for (const [id, v, ephemeral, readOnly, writable] of cases) {
    const defaultArgs = F.buildSpawnCommand(id, 'T', {}, v).args;
    const readArgs = F.buildSpawnCommand(id, 'T', { sandbox: 'read-only' }, v).args;
    assert.deepEqual(defaultArgs, readArgs);
    const writeArgs = F.buildSpawnCommand(id, 'T', { sandbox: 'workspace-write' }, v).args;
    const at = readArgs.indexOf(readOnly[0]);
    assert.deepEqual(readArgs.slice(at, at + readOnly.length), readOnly);
    assert.deepEqual(writeArgs, [...readArgs.slice(0, at), ...writable, ...readArgs.slice(at + readOnly.length)]);
    for (const persist of ['ephemeral', 'auto', 'keep']) {
      const args = F.buildSpawnCommand(id, 'T', { persist }, v).args;
      if (ephemeral) assert.equal(args.includes(ephemeral), persist === 'ephemeral');
      else assert.deepEqual(args, defaultArgs);
      const resumed = F.buildSpawnCommand(id, 'T', { persist, resumeId: U }, v).args;
      assert.ok(resumed.includes(U));
      if (ephemeral) assert.ok(!resumed.includes(ephemeral));
      else assert.deepEqual(resumed, F.buildSpawnCommand(id, 'T', { persist: 'keep', resumeId: U }, v).args);
    }
  }
});

test('workspace-write uses each vendor auto-approval mode only where the installed CLI has it', () => {
  const claudeHelp = '--permission-mode <mode>  (choices: "acceptEdits", "auto", "plan")';
  const codexHelp = '-s, --sandbox <SANDBOX_MODE>\n--approve-for-me\n--json\n--ephemeral';
  const cases = [
    ['claude', { versionText: '2.1.311 (Claude Code)', helpText: claudeHelp }, ['--permission-mode', 'auto']],
    ['claude', { versionText: '2.1.311 (Claude Code)', helpText: claudeHelp.replace('"auto", ', '') }, ['--permission-mode', 'acceptEdits']],
    ['codex', { versionText: 'codex-cli 0.169.0', helpText: codexHelp }, ['--approve-for-me']],
    ['codex', { versionText: 'codex-cli 0.166.0', helpText: codexHelp.replace('--approve-for-me\n', '') }, ['-s', 'workspace-write']],
  ];
  for (const [id, probe, writable] of cases) {
    const v = F.detectVendor(F.ADAPTERS[id], probe);
    const args = F.buildSpawnCommand(id, 'T', { sandbox: 'workspace-write' }, v).args;
    const at = args.indexOf(writable[0]);
    assert.deepEqual(args.slice(at, at + writable.length), writable, `${id}: ${args.join(' ')}`);
    assert.ok(!args.includes('--approve-for-me') || !args.includes('-s'), 'codex rejects --approve-for-me alongside -s');
    // Read-only never auto-approves.
    const ro = F.buildSpawnCommand(id, 'T', { sandbox: 'read-only' }, v).args;
    assert.ok(!ro.includes('auto') && !ro.includes('--approve-for-me'), ro.join(' '));
  }
  // FLEET_FEATURES=…=off restores the previous mapping.
  const off = F.parseFeatureOverrides('claude.auto-mode=off');
  assert.ok(F.buildSpawnCommand('claude', 'T', { sandbox: 'workspace-write' }, F.detectVendor(F.ADAPTERS.claude, null, off)).args.includes('acceptEdits'));
});

test('context defaults to long and explicit overrides translate or refuse exactly', t => {
  assert.equal(F.contextOf({}), 'long');
  assert.equal(F.contextOf({ context: 'long' }), 'long');
  assert.equal(F.contextOf({ context: 'default' }), 'default');
  const v = vi('copilot');
  assert.deepEqual(F.buildSpawnCommand('copilot', 'T', {}, v), F.buildSpawnCommand('copilot', 'T', { context: 'long' }, v));
  const longArgs = F.buildSpawnCommand('copilot', 'T', {}, v).args;
  const defaultArgs = [...longArgs]; defaultArgs[defaultArgs.indexOf('long_context')] = 'default';
  assert.deepEqual(F.buildSpawnCommand('copilot', 'T', { context: 'default' }, v).args, defaultArgs);
  F.primeVendorInfo('codex', null);
  assert.deepEqual(F.paramRefusal('codex', 'context'), {
    head: "--context default isn't supported for codex (Codex takes its context window from model_context_window in ~/.codex/config.toml; fleet can't reset it for one run).",
    hint: '  Drop --context, or change model_context_window in ~/.codex/config.toml.',
  });
  process.env.FLEET_FEATURES = 'copilot.context=off';
  t.after(() => { delete process.env.FLEET_FEATURES; F.primeVendorInfo('copilot', null); });
  F.primeVendorInfo('copilot', { versionText: '1.0.107', helpText: '--context --output-format --session-id --reasoning-effort' });
  refusal(t, ['copilot', 't'], { context: 'default' }, 3, '--context is disabled for copilot by FLEET_FEATURES (copilot.context=off).');
  assert.ok(!F.buildSpawnCommand('copilot', 'T', {}, F.vendorInfo('copilot')).args.includes('--context'));
});

test('workflow hash preserves old journals unless context is non-default', () => {
  const h = F.workflowCallHash('T', {});
  assert.equal(h, F.workflowCallHash('T', { context: 'long' }));
  assert.notEqual(h, F.workflowCallHash('T', { context: 'default' }));
  assert.equal(h, 'b684cd1221a16692');
});

test('disabled native ephemeral and effort gates omit only their flags', () => {
  for (const [id, ephemeral, effort, flag] of [
    ['claude', 'claude.no-session-persistence', 'claude.effort', '--no-session-persistence'],
    ['codex', 'codex.ephemeral', 'codex.reasoning-effort', '--ephemeral'],
  ]) {
    const v = F.detectVendor(F.ADAPTERS[id], null, F.parseFeatureOverrides(`${ephemeral}=off,${effort}=off`));
    const args = F.buildSpawnCommand(id, 'T', { effort: 'high' }, v).args;
    assert.ok(!args.includes(flag)); assert.ok(!args.includes('--effort')); assert.ok(!args.includes('--config'));
    assert.ok(args.includes(id === 'claude' ? '--permission-mode' : '-s'));
  }
});

const opencodeProbe = {
  versionText: fs.readFileSync(path.join(__dirname, 'fixtures/opencode/version.txt'), 'utf8'),
  helpText: fs.readFileSync(path.join(__dirname, 'fixtures/opencode/help-run.txt'), 'utf8'),
};

test('OpenCode long context is an exact no-op; default and invalid windows refuse before spawning', t => {
  F.primeVendorInfo('opencode', opencodeProbe);
  const v = F.vendorInfo('opencode');
  assert.deepEqual(F.buildSpawnCommand('opencode', 'T', {}, v), F.buildSpawnCommand('opencode', 'T', { context: 'long' }, v));
  refusal(t, ['opencode', 'T'], { context: 'default' }, 3, "--context default isn't supported for opencode");
  refusal(t, ['opencode', 'T'], { context: 'huge' }, 1, "invalid --context 'huge': use long or default");
  assert.deepEqual(F.paramRefusal('opencode', 'context'), {
    head: "--context default isn't supported for opencode (OpenCode takes its context limit from limit.context in its provider config; fleet can't choose a window for one run).",
    hint: '  Drop --context, or set limit.context for the model in opencode.json.',
  });
});

test('OpenCode variant omission gates effort independently of ACP and joinLive', t => {
  const saved = process.env.FLEET_FEATURES;
  t.after(() => {
    if (saved === undefined) delete process.env.FLEET_FEATURES; else process.env.FLEET_FEATURES = saved;
    F.primeVendorInfo('opencode', opencodeProbe);
  });
  for (const [probe, override, message] of [
    [{ ...opencodeProbe, helpText: opencodeProbe.helpText.replace('provider/model#variant', 'provider/model') }, '', 'whose --help does not list it'],
    [{ versionText: 'opencode v2.2.6', helpText: null }, '', 'Update with: opencode upgrade'],
    [opencodeProbe, 'opencode.model-variant=off', 'is disabled for opencode by FLEET_FEATURES'],
  ]) {
    process.env.FLEET_FEATURES = override;
    F.primeVendorInfo('opencode', probe);
    assert.equal(F.capsOf('opencode').effort, false);
    refusal(t, ['opencode', 'T'], { model: 'p/m', effort: 'high' }, 3, message);
  }
  process.env.FLEET_FEATURES = 'opencode.acp=off,opencode.live=off';
  F.primeVendorInfo('opencode', opencodeProbe);
  assert.equal(F.capsOf('opencode').effort, true);
  assert.equal(F.capsOf('opencode').joinLive, false);
  assert.equal(F.capsOf('opencode').steerOwned, false);
  assert.ok(F.buildSpawnCommand('opencode', 'T', { model: 'p/m', effort: 'custom-variant' }, F.vendorInfo('opencode')).args.includes('p/m#custom-variant'));
});

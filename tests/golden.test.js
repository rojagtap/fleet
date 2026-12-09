'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
delete process.env.FLEET_FEATURES;

const fixture = path.join(__dirname, 'fixtures', 'golden.json');
const fakeHome = '/fleet-golden/home';
const fakeCwd = '/fleet-golden/work';
const fakeLog = '/fleet-golden/logs';
const fakeHere = '/fleet-golden/here';
const opencodeId = 'ses_fleetgolden' + '0'.repeat(15);
const opencodeResumeId = 'ses_fleetresume' + '0'.repeat(15);
const sessionId = '11111111-1111-4111-8111-111111111111';
const otherId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const task = 'Review "fleet"\nwithout changing files.';
const mcpFile = path.join(__dirname, 'fixtures', 'mcp', 'servers.json');

// Preserve undefined fields as well as JSON values; replace only our fixed fake paths.
function stable(value) {
  if (value === undefined) return { $undefined: true };
  if (typeof value === 'string') return value.replaceAll(fakeHome, '<HOME>').replaceAll(fakeCwd, '<CWD>').replaceAll(fakeLog, '<LOG_DIR>').replaceAll(fakeHere, '<HERE>').replaceAll(mcpFile, '<MCP_FILE>');
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
}

// Throw from exit so a refused command cannot fall through into spawning a vendor.
function captureExit(t, fn) {
  const stopped = {};
  let stderr = '', exitCode;
  const exit = t.mock.method(process, 'exit', code => { exitCode = code; throw stopped; });
  const write = t.mock.method(process.stderr, 'write', chunk => { stderr += String(chunk); return true; });
  try {
    fn();
    assert.fail('expected process.exit');
  } catch (e) {
    if (e !== stopped) throw e;
  } finally {
    exit.mock.restore();
    write.mock.restore();
  }
  return { exitCode, stderr };
}

function spawnMatrix(t, F) {
  const cases = [];
  for (const vendor of ['claude', 'codex', 'copilot', 'opencode'])
    for (const sandbox of [undefined, 'read-only', 'workspace-write'])
      for (const model of [undefined, 'example-model'])
        for (const effort of [undefined, 'high'])
          for (const persist of ['ephemeral', 'auto', 'keep'])
            for (const bg of [false, true])
              for (const resumeId of [undefined, sessionId])
                for (const cwd of [undefined, fakeCwd]) {
                  const opts = { persist, bg };
                  const vendorModel = vendor === 'opencode' && model ? 'example/model-x' : model;
                  const vendorResume = vendor === 'opencode' && resumeId ? opencodeResumeId : resumeId;
                  for (const [k, v] of Object.entries({ sandbox, model: vendorModel, effort, resumeId: vendorResume, cwd })) if (v !== undefined) opts[k] = v;
                  if (vendor === 'copilot') opts.logDir = fakeLog;
                  if (vendor === 'opencode' && !resumeId) opts.newSessionId = opencodeId;
                  const entry = { vendor, opts, command: F.buildSpawnCommand(vendor, task, opts, vendor === 'opencode' ? F.vendorInfo(vendor) : undefined) };
                  if (vendor === 'copilot' && effort) entry.refusal = captureExit(t, () => F.cmdSpawn([vendor, task], opts));
                  if (vendor === 'opencode' && effort && !model) {
                    entry.refusal = captureExit(t, () => F.cmdSpawn([vendor, task], opts));
                    assert.equal(entry.refusal.exitCode, 3);
                  }
                  cases.push(entry);
                }
  assert.equal(cases.length, 1152);
  // Also pin omitted persist defaults and Copilot's optional log-dir flag.
  for (const vendor of ['claude', 'codex', 'copilot']) {
    for (const opts of [{}, { bg: true }, { keep: true }, { resumeId: sessionId }]) cases.push({ vendor, opts, command: F.buildSpawnCommand(vendor, task, opts) });
  }
  return cases;
}

function stream(normalize, inputs) {
  const ctx = { name: 'golden-agent', sessionId: null };
  return inputs.map(input => {
    const line = typeof input === 'string' ? input : JSON.stringify(input);
    return { line, events: normalize(line, ctx), ctx: { ...ctx } };
  });
}

function normalizers(F) {
  const invalid = ['garbage output', '  ', 'null', '123', 'true', '"a string"', '[1,2,3]', '{}', '{broken'];
  const claude = [
    { type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-example', tools: ['Read', 'Bash'] },
    { type: 'system', subtype: 'hook_response', session_id: otherId },
    { type: 'assistant', message: { model: 'claude-example', content: 'Plain answer' } },
    { type: 'assistant', message: { model: 'claude-example', content: [
      { type: 'thinking', thinking: 'Inspect the tests first.' },
      { type: 'text', text: 'I will check the baseline.' },
      { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } },
      { type: 'tool_use', id: 'tool-2', name: 'Read', input: { file_path: 'fleet', note: 'x'.repeat(140) } },
      { type: 'tool_use', name: 'Read' },
      { type: 'unknown' }, null, 'ignored',
    ] } },
    { type: 'assistant', message: { content: '' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'No model field' }] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'tool-1', content: 'ALL PASS', is_error: false },
      { type: 'tool_result', tool_use_id: 'tool-2', content: 'missing', is_error: true },
      { type: 'tool_result' }, null, { type: 'text', text: 'ignored' },
    ] } },
    { type: 'user', message: { content: 'ignored user text' } },
    { type: 'result', subtype: 'success', usage: { input_tokens: 42, output_tokens: 12 }, total_cost_usd: 0.0123, result: 'Tests pass.' },
    { type: 'result', total_cost_usd: 0, result: '' },
    { type: 'result', is_error: true, subtype: 'error_max_turns' },
    { type: 'result', is_error: true },
    { type: 'stream_event', event: { type: 'content_block_delta' } },
    ...invalid,
  ];
  const codex = [
    { type: 'thread.started', thread_id: sessionId }, { type: 'turn.started' },
  ];
  for (const item of [
    { type: 'agent_message', text: 'Tests pass.' },
    { type: 'reasoning', text: 'Check the baseline.' },
    { type: 'command_execution', command: 'npm test', aggregated_output: 'ALL PASS', exit_code: 0 },
    { type: 'command_execution', command: 'false', exit_code: 1 },
    { type: 'command_execution', command: 'ls' },
    { type: 'file_change', changes: [{ path: 'test.js', kind: 'update' }] },
    { type: 'mcp_tool_call', server: 'docs', tool: 'search', arguments: { query: 'fleet' } },
    { type: 'web_search', query: 'node test' },
    { type: 'todo_list', items: [{ text: 'Run tests', completed: true }] },
    { type: 'error', message: 'Tool failed' },
    { type: 'unknown_tool' }, { type: 'agent_message' }, { type: 'reasoning' }, { type: 'error' },
  ]) {
    codex.push({ type: 'item.started', item }, { type: 'item.completed', item });
  }
  codex.push(
    { type: 'turn.completed', usage: { input_tokens: 42, cached_input_tokens: 10, output_tokens: 12 } },
    { type: 'turn.completed' },
    { type: 'turn.failed', error: { message: 'Network disconnected' } }, { type: 'turn.failed' },
    { type: 'error', message: 'Authentication required' }, { type: 'error' },
    { type: 'item.started' }, { type: 'item.completed' }, ...invalid,
  );
  const outputs = [
    ['  Answer with\nmultiple lines.\n', 0], ['', 0], ['  \n', 0],
    ['partial answer', 1], ['partial answer', 3], ['partial answer', null], [null, 0],
  ];
  const stderr = [
    '', null, 'Now using node v24.3.0 (npm v11.4.2)\n',
    'Now using node v24.3.0 (npm v11.4.2)\nreal error\n',
    ' first error\nNow using node v24.3.0 (npm v11.4.2) \nsecond error\n',
    'prefix Now using node v24.3.0 (npm v11.4.2)\nNow using node broken\n',
  ];
  return {
    claude: stream(F.normalizeClaudeLine, claude), codex: stream(F.normalizeCodexLine, codex),
    copilot: outputs.map(([stdout, code]) => ({ stdout, code, events: F.normalizeCopilotOutput(stdout, code, { name: 'golden-agent' }) })),
    stderr: stderr.map(input => ({ input, output: F.cleanCopilotStderr(input) })),
  };
}

function copilotModern(t, F) {
  const vi = F.detectVendor(F.ADAPTERS.copilot, { versionText: 'GitHub Copilot CLI 1.0.107.', helpText: fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8') });
  const random = t.mock.method(crypto, 'randomUUID', () => sessionId);
  let run;
  try { run = F.ADAPTERS.copilot.prepareRun({}, vi); } finally { random.mock.restore(); }
  const p = F.ADAPTERS.copilot.parser(vi);
  return {
    run, resumeRun: F.ADAPTERS.copilot.prepareRun({ resumeId: otherId }, vi),
    spawn: [{ model: 'example-model', effort: 'high' }, { model: 'm', effort: 'max', sandbox: 'workspace-write' }, { context: 'default' }, { resumeId: otherId, effort: 'low' }].map(opts => ({
      opts, command: F.buildSpawnCommand('copilot', task, opts.resumeId ? opts : { ...opts, ...run.args }, vi),
    })),
    stream: stream(p.line, fs.readFileSync(path.join(__dirname, 'fixtures/copilot-1.0.107.jsonl'), 'utf8').trim().split('\n')),
  };
}

// --mcp / --mcp-config per vendor; added keys only, every earlier entry stays byte-identical.
function mcpSpawn(t, F) {
  const cases = [];
  for (const vendor of ['claude', 'codex', 'copilot'])
    for (const mcp of [undefined, 'docs', 'docs,search', 'none'])
      for (const sandbox of ['read-only', 'workspace-write'])
        for (const resumeId of [undefined, sessionId]) {
          const opts = { mcpConfig: mcpFile, sandbox, persist: 'auto' };
          if (vendor === 'codex') opts.codexMcpDefined = ['docs', 'notes', 'other']; // what prepareRun gets from `codex mcp list`
          if (vendor === 'copilot') opts.copilotMcpDefined = { docs: 'user', mine: 'user', 'github-mcp-server': 'builtin' }; // what `copilot mcp list` reports
          if (mcp) opts.mcp = mcp;
          if (resumeId) opts.resumeId = resumeId;
          cases.push({ vendor, opts, command: F.buildSpawnCommand(vendor, task, opts) });
        }
  cases.push({ vendor: 'claude', opts: { mcp: 'none' }, command: F.buildSpawnCommand('claude', task, { mcp: 'none' }) });
  cases.push({ vendor: 'codex', opts: { mcp: 'none', codexMcpDefined: ['docs', 'other'] }, command: F.buildSpawnCommand('codex', task, { mcp: 'none', codexMcpDefined: ['docs', 'other'] }) });
  cases.push({ vendor: 'copilot', opts: { mcp: 'none', copilotMcpDefined: { mine: 'user' } }, command: F.buildSpawnCommand('copilot', task, { mcp: 'none', copilotMcpDefined: { mine: 'user' } }) });
  cases.push({ vendor: 'opencode', opts: { mcp: 'none' }, refusal: captureExit(t, () => F.cmdSpawn(['opencode', task], { mcp: 'none' })) });
  cases.push({ vendor: 'opencode', opts: { mcp: 'docs' }, refusal: captureExit(t, () => F.cmdSpawn(['opencode', task], { mcp: 'docs', mcpConfig: mcpFile })) });
  return cases;
}

function copilotTimeout(t) {
  const mock = t.mock.method(cp, 'spawnSync', (bin, args) => {
    assert.equal(bin, 'copilot');
    return { error: { code: args[0] === '--version' ? 'ETIMEDOUT' : 'ENOENT' } };
  });
  delete require.cache[require.resolve('../fleet')];
  let F;
  try { F = require('../fleet'); } finally { mock.mock.restore(); delete require.cache[require.resolve('../fleet')]; }
  const vi = F.vendorInfo('copilot');
  return {
    installed: vi.installed, rawVersion: vi.rawVersion, version: vi.version, status: vi.status,
    features: vi.features, effort: F.capsOf('copilot').effort,
    command: F.buildSpawnCommand('copilot', task, { effort: 'high', newSessionId: sessionId }, vi),
  };
}

function logListings(t, F) {
  const inputs = [null, [], ['other.txt'], ['session-notauuid.log'],
    [`session-${sessionId}.log`, 'other.txt'], [`session-${sessionId}.log`, `session-${otherId}.log`],
    [`session-${sessionId}.log.bak`, `prefix-session-${sessionId}.log`],
    [`session-${otherId.toUpperCase()}.log`],
  ];
  const read = t.mock.method(fs, 'readdirSync');
  try {
    return inputs.map(names => {
      read.mock.mockImplementation(dir => { assert.equal(dir, fakeLog); if (names === null) throw new Error('ENOENT'); return names; });
      return { names, sessionId: F.copilotSessionFromLogDir(fakeLog) };
    });
  } finally { read.mock.restore(); }
}

function opencodeMergedReadOnly(F) {
  const saved = process.env.OPENCODE_CONFIG_CONTENT;
  process.env.OPENCODE_CONFIG_CONTENT = '{"model":"p/m","agents":{"mine":{}}}';
  try { return F.buildSpawnCommand('opencode', task, { sandbox: 'read-only', persist: 'auto', newSessionId: opencodeId }, F.vendorInfo('opencode')); }
  finally { if (saved === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = saved; }
}

function lifetimes(t, F, deletion) {
  const calls = [];
  const read = t.mock.method(fs, 'readdirSync', dir => { calls.push(['readdir', dir]); return ['project']; });
  const exists = t.mock.method(fs, 'existsSync', file => { calls.push(['exists', file]); return deletion.success; });
  const rm = t.mock.method(fs, 'rmSync', (file, opts) => { calls.push(['rm', file, opts]); });
  const savedXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = fakeHome;
  deletion.calls = calls;
  try {
    const cases = [];
    for (const vendor of ['claude', 'codex', 'copilot'])
      for (const mode of ['ephemeral', 'auto', 'keep'])
        for (const ok of [false, true])
          for (const id of [null, 'invalid-id', sessionId])
            for (const success of [false, true]) {
              deletion.success = success;
              calls.length = 0;
              const result = F.finishSession(vendor, mode, ok, id);
              cases.push({ vendor, mode, ok, sessionId: id, deletionSucceeds: success, result, calls: calls.slice() });
            }
    return cases;
  } finally {
    read.mock.restore(); exists.mock.restore(); rm.mock.restore();
    if (savedXdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedXdg;
  }
}

test('current fleet behavior matches the golden snapshot', t => {
  // fleet captures these at require time. Never invoke an installed vendor or touch real session files.
  const deletion = { success: false, calls: [] };
  const exec = t.mock.method(cp, 'execFileSync', (cmd, args, opts) => {
    assert.equal(cmd, 'codex');
    assert.deepEqual(args, ['delete', '--force', sessionId]);
    deletion.calls.push(['exec', cmd, args, opts]);
    if (!deletion.success) throw new Error('mock deletion failed');
    return '';
  });
  const home = t.mock.method(os, 'homedir', () => fakeHome);
  let F;
  try { F = require('../fleet'); } finally { exec.mock.restore(); home.mock.restore(); }
  for (const id of ['claude', 'codex', 'copilot']) F.primeVendorInfo(id, null);
  // Pin the legacy run/JSON command matrix; ACP is verified in opencode-acp.test.js.
  process.env.FLEET_FEATURES = 'opencode.acp=off';
  t.after(() => { delete process.env.FLEET_FEATURES; });
  F.primeVendorInfo('opencode', {
    versionText: fs.readFileSync(path.join(__dirname, 'fixtures/opencode/version.txt'), 'utf8'),
    helpText: fs.readFileSync(path.join(__dirname, 'fixtures/opencode/help-run.txt'), 'utf8'),
  });
  t.mock.method(process, 'cwd', () => fakeHere);
  const config = process.env.OPENCODE_CONFIG_CONTENT;
  delete process.env.OPENCODE_CONFIG_CONTENT;
  t.after(() => { if (config === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = config; });

  const persistOpts = [{}, { bg: false }, { bg: true }, { keep: true }, { bg: true, keep: true },
    { persist: 'ephemeral', bg: true, keep: true }, { persist: 'auto', keep: true }, { persist: 'keep' },
    { persist: '' }, { persist: 'invalid' }];
  const names = ['claude-main', 'codex_fresh', 'a.b', 'Session1', 'a'.repeat(128), 'a'.repeat(129),
    '', '../x', '..', '.hidden', 'a/b', 'a\\b', '-name', '_name', 'with space', 'x\0y', 'x\ny', 'é', null, 123];
  const matrix = spawnMatrix(t, F);
  const helpChild = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'fleet'), '--help'], {
    encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  assert.ifError(helpChild.error);
  assert.equal(helpChild.status, 0);
  const help = { status: helpChild.status, stdout: helpChild.stdout, stderr: helpChild.stderr };
  // Keep the existing vendors' baselines byte-identical; pin additions under opencode* keys.
  const legacyHelp = { ...help, stdout: help.stdout.replaceAll('|opencode>', '>').replace(F.ADAPTERS.opencode.text.help.join('\n') + '\n', '') };
  const snapshot = stable({
    spawn: matrix.filter(row => row.vendor !== 'opencode'), normalizers: normalizers(F), logListings: logListings(t, F),
    opencodeSpawn: matrix.filter(row => row.vendor === 'opencode'),
    opencodeCaps: F.VENDOR_CAPS.opencode,
    opencodeHelp: help,
    opencodeMergedReadOnly: opencodeMergedReadOnly(F),
    opencodeRepresentative: [
      { persist: 'ephemeral', newSessionId: opencodeId },
      { bg: true, model: 'example/model-x', effort: 'high', newSessionId: opencodeId },
      { sandbox: 'read-only', persist: 'auto', newSessionId: opencodeId },
      { sandbox: 'workspace-write', cwd: fakeCwd, persist: 'auto', newSessionId: opencodeId },
      { resumeId: opencodeResumeId, persist: 'auto' },
      { persist: 'keep', sandbox: 'workspace-write', newSessionId: opencodeId },
    ].map(opts => ({ opts, command: F.buildSpawnCommand('opencode', task, opts, F.vendorInfo('opencode')) })),
    mcpSpawn: mcpSpawn(t, F),
    copilotModern: copilotModern(t, F),
    copilotTimeout: copilotTimeout(t),
    workflowHash: F.workflowCallHash('T', {}),
    refusalMessages: ['send', 'send-running', 'effort', 'register', 'unknown'].flatMap(kind =>
      [undefined, 'sender'].map(from => ({ kind, from, output: F.refusalMessage(kind, { name: 'cp-review', message: task, from }) }))),
    vendorCaps: Object.fromEntries(Object.entries(F.VENDOR_CAPS).filter(([id]) => id !== 'opencode')),
    persist: persistOpts.map(opts => ({ opts, result: opts.persist === 'invalid' ? captureExit(t, () => F.persistMode(opts)) : F.persistMode(opts) })),
    finishSession: lifetimes(t, F, deletion),
    validNames: names.map(name => ({ name, valid: F.validName(name) })),
    help: legacyHelp,
  });
  if (process.env.GOLDEN_UPDATE === '1') {
    fs.mkdirSync(path.dirname(fixture), { recursive: true });
    fs.writeFileSync(fixture, JSON.stringify(snapshot, null, 2) + '\n');
  }
  const expected = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  assert.deepEqual(Object.keys(snapshot), Object.keys(expected));
  for (const key of Object.keys(snapshot)) assert.deepEqual(snapshot[key], expected[key], `golden mismatch: ${key}`);
});

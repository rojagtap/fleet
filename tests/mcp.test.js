'use strict';
// --mcp / --mcp-config: per-vendor argv, refusals, workflow parity and resume. Stub vendor binaries only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const fleet = path.join(__dirname, '..', 'fleet');
const servers = path.join(__dirname, 'fixtures', 'mcp', 'servers.json');
const U = '11111111-1111-4111-8111-111111111111';
const defs = JSON.parse(fs.readFileSync(servers, 'utf8')).mcpServers;
const vi = id => F.detectVendor(F.ADAPTERS[id], id === 'copilot' ? { versionText: 'GitHub Copilot CLI 1.0.107.', helpText: fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8') } : null);
// What `copilot mcp list --json` reports (names and sources only), preset so no test runs a real copilot.
const copilotDefined = { docs: 'user', mine: 'user', ws: 'workspace', 'github-mcp-server': 'builtin' };
const args = (vendor, opts) => F.buildSpawnCommand(vendor, 'T', vendor === 'copilot' ? { copilotMcpDefined: copilotDefined, ...opts } : opts, vi(vendor)).args;
const after = (a, flag) => a.slice(a.indexOf(flag));
// Never probe an installed vendor CLI from in-process tests.
for (const id of ['claude', 'codex', 'copilot', 'opencode']) F.primeVendorInfo(id, null);

function exitOf(t, fn) {
  const stopped = {};
  let stderr = '', code;
  const exit = t.mock.method(process, 'exit', n => { code = n; throw stopped; });
  const write = t.mock.method(process.stderr, 'write', s => { stderr += s; return true; });
  try { assert.throws(fn, e => e === stopped); } finally { exit.mock.restore(); write.mock.restore(); }
  return { code, stderr };
}

test('no --mcp and no --mcp-config leaves every vendor argv unchanged', () => {
  for (const v of ['claude', 'codex', 'copilot']) assert.doesNotMatch(args(v, {}).join(' '), /mcp-config|mcp_servers|mcp-server/);
  assert.equal(F.mcpSelection({}), null);
});

test('Claude: strict config with joined --mcp-config=<json> of the chosen definitions, or the file itself', () => {
  const a = args('claude', { mcp: 'docs,search', mcpConfig: servers, resumeId: U });
  const i = a.indexOf('--strict-mcp-config');
  assert.ok(i > 0);
  assert.ok(a[i + 1].startsWith('--mcp-config='));
  assert.deepEqual(JSON.parse(a[i + 1].slice('--mcp-config='.length)), { mcpServers: { docs: defs.docs, search: defs.search } });
  assert.deepEqual(a.slice(-2), ['--resume', U]); // the value can't swallow what follows
  assert.ok(!a.includes('--mcp-config'));
  assert.ok(args('claude', { mcpConfig: servers }).includes('--mcp-config=' + servers));
  assert.ok(args('claude', { mcp: 'none' }).includes('--mcp-config={"mcpServers":{}}'));
  assert.ok(args('claude', { mcp: 'none', mcpConfig: servers }).includes('--mcp-config={"mcpServers":{}}'));
});

test('Codex: touches only names Codex defines; chosen ones true, every other defined one false', () => {
  const defined = ['docs', 'notes', 'other']; // as prepareRun reads them from `codex mcp list --json`
  const a = args('codex', { mcp: 'docs', mcpConfig: servers, resumeId: U, codexMcpDefined: defined });
  assert.deepEqual(a.slice(a.indexOf('-c'), a.indexOf('resume')), ['-c', 'mcp_servers.docs.enabled=true', '-c', 'mcp_servers.notes.enabled=false', '-c', 'mcp_servers.other.enabled=false']);
  assert.deepEqual(a.slice(-3), ['resume', U, '-']);
  const mcpArgs = o => args('codex', { ...o, codexMcpDefined: defined }).filter(x => x.startsWith('mcp_servers.'));
  assert.deepEqual(mcpArgs({ mcp: 'none' }), defined.map(n => `mcp_servers.${n}.enabled=false`)); // no file needed
  // 'search' is in the file but not in Codex: no -c for it, ever.
  assert.deepEqual(mcpArgs({ mcpConfig: servers }), ['mcp_servers.docs.enabled=true', 'mcp_servers.notes.enabled=true', 'mcp_servers.other.enabled=false']);
  assert.ok(!mcpArgs({ mcpConfig: servers }).some(x => x.includes('search')));
});

test('Codex: plugin servers (listed, no config entry) are turned off with a placeholder of their transport', () => {
  // As `codex mcp list --json` reports them: docs/notes from config.toml (off after setup), plug/web from a plugin (on).
  const entry = (name, enabled, type = 'stdio') => ({ name, enabled, transport: { type } });
  const live = [entry('docs', false), entry('notes', false, 'streamable_http'), entry('plug', true), entry('web', true, 'streamable_http')];
  const mcpArgs = o => { const a = args('codex', { ...o, codexMcpDefined: live.map(x => x.name), codexMcpServers: live }); return a.slice(a.indexOf('-c'), a.lastIndexOf('-c') + 2); };
  const offPlug = ['-c', 'mcp_servers.plug.command="true"', '-c', 'mcp_servers.plug.enabled=false'];
  const offWeb = ['-c', 'mcp_servers.web.url="http://127.0.0.1:9"', '-c', 'mcp_servers.web.enabled=false'];
  // `enabled` alone on a plugin server makes Codex refuse to start; servers already off get no flag.
  assert.deepEqual(mcpArgs({ mcp: 'none' }), [...offPlug, ...offWeb]);
  assert.deepEqual(mcpArgs({ mcp: 'docs' }), ['-c', 'mcp_servers.docs.enabled=true', ...offPlug, ...offWeb]);
  // A chosen server that is already on needs no flag.
  assert.deepEqual(mcpArgs({ mcp: 'plug' }), offWeb);
  // A transport fleet has no placeholder for keeps the plain flag, as before placeholders existed.
  const ws = args('codex', { mcp: 'none', codexMcpDefined: ['ws'], codexMcpServers: [entry('ws', true, 'websocket')] });
  assert.deepEqual(ws.filter(x => x.startsWith('mcp_servers.')), ['mcp_servers.ws.enabled=false']);
});

test('Copilot: built-ins off, chosen definitions added and enabled, every other server it or the file has disabled', () => {
  const ro = args('copilot', { mcp: 'docs', mcpConfig: servers, newSessionId: U });
  assert.equal(ro.filter(x => x === '--disable-builtin-mcps').length, 1);
  assert.deepEqual(after(ro, '--additional-mcp-config').slice(0, 2), ['--additional-mcp-config', JSON.stringify({ mcpServers: { docs: defs.docs } })]);
  assert.deepEqual(after(ro, '--enable-mcp-server').slice(0, 12), ['--enable-mcp-server', 'docs', ...['search', 'notes', 'mine', 'ws', 'github-mcp-server'].flatMap(n => ['--disable-mcp-server', n])]);
  const rw = args('copilot', { mcp: 'docs', mcpConfig: servers, sandbox: 'workspace-write', newSessionId: U });
  assert.equal(rw.filter(x => x === '--disable-builtin-mcps').length, 1);
  assert.deepEqual(after(args('copilot', { mcpConfig: servers }), '--additional-mcp-config').slice(0, 2), ['--additional-mcp-config', '@' + servers]);
  const none = args('copilot', { mcp: 'none', mcpConfig: servers, sandbox: 'workspace-write' });
  assert.ok(!none.includes('--additional-mcp-config'));
  assert.deepEqual(after(none, '--disable-builtin-mcps'), ['--disable-builtin-mcps', ...['docs', 'search', 'notes', 'mine', 'ws', 'github-mcp-server'].flatMap(n => ['--disable-mcp-server', n])]);
  // Copilot holds its own definitions: no file needed to pick one of its servers, or none.
  assert.deepEqual(after(args('copilot', { mcp: 'mine' }), '--disable-builtin-mcps'), ['--disable-builtin-mcps', '--enable-mcp-server', 'mine', ...['docs', 'ws', 'github-mcp-server'].flatMap(n => ['--disable-mcp-server', n])]);
  assert.deepEqual(after(args('copilot', { mcp: 'none' }), '--disable-builtin-mcps'), ['--disable-builtin-mcps', ...Object.keys(copilotDefined).flatMap(n => ['--disable-mcp-server', n])]);
  F.primeVendorInfo('copilot', { versionText: 'GitHub Copilot CLI 1.0.107.', helpText: fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8') });
  const acp = F.buildAcpCommand('copilot', { mcp: 'docs', mcpConfig: servers, bg: true, copilotMcpDefined: copilotDefined }, vi('copilot')).args;
  assert.ok(acp.includes('--acp') && acp.includes('--enable-mcp-server'), acp.join(' '));
  assert.ok(acp.includes('mine') && acp.includes('ws'), 'ACP runs disable the same servers');
});

test('errors: unknown server, missing or malformed file, names without a file, none mixed with names', t => {
  const bad = (opts, re) => { const r = exitOf(t, () => F.cmdSpawn(['claude', 'T'], opts)); assert.equal(r.code, 1); assert.match(r.stderr, re); };
  bad({ mcp: 'docs,nope', mcpConfig: servers }, /unknown MCP server 'nope': not in .*servers\.json \(it has: docs, search, notes\)/);
  bad({ mcp: 'docs', mcpConfig: '/nonexistent/fleet-mcp.json' }, /cannot read --mcp-config \/nonexistent\/fleet-mcp\.json: no such file/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-mcp-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.writeFileSync(path.join(tmp, 'bad.json'), '{"servers": {}}');
  bad({ mcpConfig: path.join(tmp, 'bad.json') }, /must be \{"mcpServers"/);
  t.mock.method(F.ADAPTERS.claude, 'mcpDefinitions', () => ({ from: '~/.claude.json', servers: {} }));
  bad({ mcp: 'docs' }, /unknown MCP server for claude: docs \(~\/\.claude\.json has: none\)/);
  bad({ mcp: 'none,docs', mcpConfig: servers }, /--mcp none can't be combined/);
  bad({ mcp: 'a b', mcpConfig: servers }, /invalid MCP server name 'a b'/);
});

test('refusals exit 3: OpenCode always; Copilot for a built-in it cannot turn back on', t => {
  for (const [vendor, opts, re] of [
    ['opencode', { mcp: 'docs', mcpConfig: servers }, /aren't supported for opencode/],
    ['opencode', { mcpConfig: servers, bg: true }, /aren't supported for opencode/],
    ['opencode', { mcp: 'none' }, /aren't supported for opencode/],
    ['copilot', { mcp: 'github-mcp-server', copilotMcpDefined: copilotDefined }, /can't select Copilot built-in MCP server github-mcp-server/],
  ]) {
    const r = exitOf(t, () => F.cmdSpawn([vendor, 'T'], opts));
    assert.equal(r.code, 3, r.stderr); assert.match(r.stderr, re);
  }
});

test('an adapter with no mcp step and no refusal text gets the generic exit-3 refusal', t => {
  F.ADAPTERS.fake = { id: 'fake', displayName: 'Fake', bin: 'fleet-no-such-bin', caps: { spawn: true }, features: [], steps: [], head: () => [], parser: () => ({ line: () => [] }) };
  F.primeVendorInfo('fake', null);
  t.after(() => { delete F.ADAPTERS.fake; });
  const r = exitOf(t, () => F.cmdSpawn(['fake', 'T'], { mcp: 'none' }));
  assert.equal(r.code, 3); assert.match(r.stderr, /--mcp\/--mcp-config aren't supported for fake\. Nothing was started\./);
});

// ---- end to end through the CLI with a stub codex that records its argv
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-mcp-e2e-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), bin = path.join(tmp, 'bin'), log = path.join(tmp, 'argv.jsonl');
  for (const d of [home, data, bin]) fs.mkdirSync(d);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a.includes('--version')) console.log('codex-cli 0.166.0');
else if (a[0] === 'mcp' && a[1] === 'list') {
  if (process.env.FAKE_MCP_LIST === 'fail') { console.error('Error: invalid transport in \`mcp_servers.x\`'); process.exit(1); }
  console.log(JSON.stringify([{ name: 'docs', enabled: true }, { name: 'notes', enabled: true }, { name: 'other', enabled: true }]));
}
else if (a.includes('--help')) console.log('--json --ephemeral');
else {
  require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: '${U}' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: {} }));
}
`, { mode: 0o700 });
  const cli = (argv, extra = {}) => spawnSync(process.execPath, [fleet, ...argv], { encoding: 'utf8', timeout: 15000, cwd: tmp, env: { HOME: home, FLEET_DATA_DIR: data, PATH: bin, ...extra } });
  const calls = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
  const mcpArgs = a => a.filter(x => x.startsWith('mcp_servers.'));
  return { tmp, data, cli, calls, mcpArgs };
}

test('workflow agent({mcp, mcpConfig}) builds the same argv as spawn --mcp/--mcp-config', t => {
  const f = fixture(t);
  assert.equal(f.cli(['spawn', 'codex', 'a', '--mcp', 'docs,notes', '--mcp-config', servers]).status, 0);
  const script = path.join(f.tmp, 'wf.js');
  fs.writeFileSync(script, `return await parallel([
    () => agent('a', { vendor: 'codex', mcp: ['docs', 'notes'], mcpConfig: ${JSON.stringify(servers)} }),
    () => agent('b', { vendor: 'codex', mcp: [], mcpConfig: ${JSON.stringify(servers)} }),
    () => agent('c', { vendor: 'codex', mcp: ['nope'], mcpConfig: ${JSON.stringify(servers)} }),
    () => agent('d', { vendor: 'opencode', mcp: ['docs'], mcpConfig: ${JSON.stringify(servers)} }),
  ]);`);
  const r = f.cli(['workflow', script, '--persist', 'ephemeral']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['ok', 'ok', null, null]);
  assert.match(r.stderr, /unknown MCP server 'nope'/);
  assert.match(r.stderr, /aren't supported for opencode/);
  const [spawned, ...wf] = f.calls().map(f.mcpArgs);
  assert.deepEqual(spawned, ['mcp_servers.docs.enabled=true', 'mcp_servers.notes.enabled=true', 'mcp_servers.other.enabled=false']);
  assert.equal(wf.length, 2); // c and d were refused before anything started
  assert.ok(wf.some(a => JSON.stringify(a) === JSON.stringify(spawned)), JSON.stringify(wf));
  assert.ok(wf.some(a => JSON.stringify(a) === JSON.stringify(['docs', 'notes', 'other'].map(n => `mcp_servers.${n}.enabled=false`))), JSON.stringify(wf)); // mcp: [] = none
  assert.notEqual(F.workflowCallHash('p', { mcp: ['docs'] }), F.workflowCallHash('p', { mcp: ['search'] }));
  assert.equal(F.workflowCallHash('p', { mcpConfig: path.relative(process.cwd(), servers) }), F.workflowCallHash('p', { mcpConfig: servers }));
  assert.equal(F.workflowCallHash('p', {}), F.workflowCallHash('p', { label: 'x' }));
});

test('resume keeps the saved selection; --mcp on resume overrides it', t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.data, 'runs'));
  const record = () => fs.writeFileSync(path.join(f.data, 'runs/h.jsonl'), [
    { kind: '_meta', vendor: 'codex', persist: 'keep', bg: false, opts: { mcp: 'docs', mcpConfig: servers } },
    { kind: '_end', status: 'failed', sessionId: U },
  ].map(JSON.stringify).join('\n') + '\n');
  record();
  let r = f.cli(['resume', 'h']);
  assert.equal(r.status, 0, r.stderr);
  record();
  r = f.cli(['resume', 'h', '--mcp', 'notes']);
  assert.equal(r.status, 0, r.stderr);
  const [kept, overridden] = f.calls();
  assert.deepEqual(f.mcpArgs(kept), ['mcp_servers.docs.enabled=true', 'mcp_servers.notes.enabled=false', 'mcp_servers.other.enabled=false']);
  assert.deepEqual(f.mcpArgs(overridden), ['mcp_servers.docs.enabled=false', 'mcp_servers.notes.enabled=true', 'mcp_servers.other.enabled=false']);
  assert.deepEqual(kept.slice(-3), ['resume', U, '-']);
});

test('a persisted spawn records the selection (absolute file path) for resume', t => {
  const f = fixture(t);
  fs.copyFileSync(servers, path.join(f.tmp, 'm.json'));
  assert.equal(f.cli(['spawn', 'codex', 'a', '--name', 'p', '--persist', 'keep', '--mcp', 'none', '--mcp-config', 'm.json']).status, 0);
  const meta = JSON.parse(fs.readFileSync(path.join(f.data, 'runs/p.jsonl'), 'utf8').split('\n')[0]);
  assert.equal(meta.opts.mcp, 'none');
  assert.equal(fs.realpathSync(meta.opts.mcpConfig), fs.realpathSync(path.join(f.tmp, 'm.json')));
  assert.ok(path.isAbsolute(meta.opts.mcpConfig));
});

test('parseArgs takes --mcp and --mcp-config values', () => {
  assert.deepEqual(F.parseArgs(['spawn', 'claude', 't', '--mcp', 'a,b', '--mcp-config', 'f.json']).opts, { mcp: 'a,b', mcpConfig: 'f.json' });
});

test('Codex end to end: none needs no file, an undefined chosen name errors, a failing mcp list fails the spawn', t => {
  const f = fixture(t);
  let r = f.cli(['spawn', 'codex', 'a', '--mcp', 'none']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.mcpArgs(f.calls()[0]), ['docs', 'notes', 'other'].map(n => `mcp_servers.${n}.enabled=false`));
  r = f.cli(['spawn', 'codex', 'a', '--mcp', 'docs,search', '--mcp-config', servers]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown MCP server for codex: search \(codex mcp list has: docs, notes, other\)/);
  r = f.cli(['spawn', 'codex', 'a', '--mcp-config', servers]); // whole file: search is skipped, not passed
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.mcpArgs(f.calls()[1]), ['mcp_servers.docs.enabled=true', 'mcp_servers.notes.enabled=true', 'mcp_servers.other.enabled=false']);
  r = f.cli(['spawn', 'codex', 'a', '--mcp', 'none'], { FAKE_MCP_LIST: 'fail' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /can't list Codex's MCP servers \(`codex mcp list --json` failed: Error: invalid transport/);
  assert.equal(f.calls().length, 2); // nothing was started
  r = f.cli(['spawn', 'codex', 'a']); // no flag: mcp list is never called and no -c is added
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.mcpArgs(f.calls()[2]), []);
});

test('Codex holds its own definitions: --mcp names need no file and are checked against codex mcp list', t => {
  const f = fixture(t);
  let r = f.cli(['spawn', 'codex', 'a', '--mcp', 'notes']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.mcpArgs(f.calls()[0]), ['mcp_servers.docs.enabled=false', 'mcp_servers.notes.enabled=true', 'mcp_servers.other.enabled=false']);
  r = f.cli(['spawn', 'codex', 'a', '--mcp', 'search']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown MCP server for codex: search/);
  assert.equal(f.calls().length, 1);
});

test('Claude: --mcp names without a file take their definitions from ~/.claude.json', t => {
  const f = fixture(t);
  const claudeJson = path.join(f.tmp, 'home', '.claude.json');
  let r = f.cli(['spawn', 'claude', 'a', '--mcp', 'notes']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /can't read Claude's MCP servers from .*\.claude\.json: no such file/);
  fs.writeFileSync(claudeJson, JSON.stringify({ projects: {}, mcpServers: defs }));
  r = f.cli(['spawn', 'claude', 'a', '--mcp', 'notes,nope']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown MCP server for claude: nope \(.*\.claude\.json has: docs, search, notes\)/);
  r = f.cli(['spawn', 'claude', 'a', '--mcp', 'none']); // none never reads the file
  assert.doesNotMatch(r.stderr, /MCP server/);
});

test('Claude: definitions from ~/.claude.json go inline under strict mode, like a file selection', t => {
  t.mock.method(F.ADAPTERS.claude, 'mcpDefinitions', () => ({ from: '~/.claude.json', servers: defs }));
  const a = args('claude', { mcp: 'docs,notes' });
  const i = a.indexOf('--strict-mcp-config');
  assert.ok(i > 0);
  assert.deepEqual(JSON.parse(a[i + 1].slice('--mcp-config='.length)), { mcpServers: { docs: defs.docs, notes: defs.notes } });
  // A file still wins: it is the catalog when given.
  assert.ok(args('claude', { mcpConfig: servers }).includes('--mcp-config=' + servers));
});

test('fleet mcp list prints names only, per vendor, and never definitions', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.tmp, 'home', '.claude.json'), JSON.stringify({ mcpServers: { secret: { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer TOPSECRET' } }, docs: defs.docs } }));
  let r = f.cli(['mcp', 'list', '--vendor', 'claude']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'claude: docs, secret');
  r = f.cli(['mcp', 'list', '--vendor', 'codex']);
  assert.equal(r.stdout.trim(), 'codex: docs, notes, other');
  r = f.cli(['mcp', 'list']);
  assert.doesNotMatch(r.stdout, /TOPSECRET|x\.test/);
  assert.match(r.stdout, /^opencode: not supported/m);
  assert.equal(r.status, 1); // copilot isn't on this PATH, so its line is an error
  assert.match(r.stdout, /^copilot: can't list Copilot's MCP servers/m);
  r = f.cli(['mcp', 'list', '--vendor', 'nope']);
  assert.equal(r.status, 1);
  r = f.cli(['mcp']);
  assert.equal(r.status, 1); assert.match(r.stderr, /usage: fleet mcp list/);
});

// ---- Copilot end to end with a stub copilot: `mcp list --json` shape as observed on copilot 1.0.112 (names/sources only)
function copilotFixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-mcp-copilot-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), bin = path.join(tmp, 'bin'), log = path.join(tmp, 'argv.jsonl');
  for (const d of [home, data, bin]) fs.mkdirSync(d);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const help = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-help-1.0.107.txt'), 'utf8');
  const out = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-1.0.107.jsonl'), 'utf8');
  fs.writeFileSync(path.join(bin, 'copilot'), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === '--version') console.log('GitHub Copilot CLI 1.0.107.');
else if (a[0] === '--help') console.log(${JSON.stringify(help)});
else if (a[0] === 'mcp' && a[1] === 'list') {
  if (process.env.FAKE_MCP_LIST === 'fail') { console.error('Error: bad mcp-config.json'); process.exit(1); }
  console.log(JSON.stringify({ mcpServers: { mine: { type: 'stdio', source: 'user', enabled: true }, 'github-mcp-server': { type: 'http', source: 'builtin', enabled: true } } }, null, 2));
} else { require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n'); process.stdout.write(${JSON.stringify(out)}); }
`, { mode: 0o700 });
  const cli = (argv, extra = {}) => spawnSync(process.execPath, [fleet, ...argv], { encoding: 'utf8', timeout: 15000, cwd: tmp, env: { HOME: home, FLEET_DATA_DIR: data, XDG_STATE_HOME: path.join(tmp, 'state'), PATH: bin, ...extra } });
  const calls = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
  const off = a => a.flatMap((x, i) => x === '--disable-mcp-server' ? [a[i + 1]] : []);
  return { cli, calls, off };
}

test('Copilot end to end: servers it lists are turned off, none needs no file, a failing mcp list fails the spawn', t => {
  const f = copilotFixture(t);
  let r = f.cli(['spawn', 'copilot', 'a', '--mcp', 'none']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.off(f.calls()[0]), ['mine', 'github-mcp-server']);
  r = f.cli(['spawn', 'copilot', 'a', '--mcp', 'docs', '--mcp-config', servers]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.off(f.calls()[1]), ['search', 'notes', 'mine', 'github-mcp-server']);
  r = f.cli(['spawn', 'copilot', 'a', '--mcp', 'mine']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(f.calls()[2].includes('--enable-mcp-server') && !f.off(f.calls()[2]).includes('mine'));
  r = f.cli(['spawn', 'copilot', 'a', '--mcp', 'nope']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown MCP server for copilot: nope \(copilot mcp list has: mine, github-mcp-server\)/);
  r = f.cli(['spawn', 'copilot', 'a', '--mcp', 'github-mcp-server']);
  assert.equal(r.status, 3);
  r = f.cli(['spawn', 'copilot', 'a', '--mcp', 'none'], { FAKE_MCP_LIST: 'fail' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /can't list Copilot's MCP servers \(`copilot mcp list --json` failed: Error: bad mcp-config\.json\)/);
  assert.equal(f.calls().length, 3); // refused and failed runs started nothing
  r = f.cli(['spawn', 'copilot', 'a']); // no flag: mcp list is never needed and no MCP flags are added
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!f.calls()[3].some(x => /mcp-server|mcp-config/.test(x))); // read-only's --disable-builtin-mcps predates --mcp
});

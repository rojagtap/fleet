'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const A = F.ADAPTERS.opencode;
const fleet = path.join(__dirname, '..', 'fleet');
const fixtures = path.join(__dirname, 'fixtures/opencode');
const capture = name => fs.readFileSync(path.join(fixtures, name), 'utf8');
const sid = JSON.parse(capture('p3-prompt-idle.json')).data.sessionID;
const acpSid = 'ses_e358a6b27ffeV1W3ppPTk0wqFz';
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";

function fixture(t, extra = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-oc-live-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), bin = path.join(tmp, 'bin'), data = path.join(tmp, 'data');
  for (const dir of [home, bin, data]) fs.mkdirSync(dir);
  const log = path.join(tmp, 'cli.jsonl');
  const env = { HOME: home, PATH: bin, NO_COLOR: '1', FLEET_DATA_DIR: data,
    XDG_CONFIG_HOME: path.join(tmp, 'config'), XDG_STATE_HOME: path.join(tmp, 'state'),
    XDG_DATA_HOME: path.join(tmp, 'share'), XDG_CACHE_HOME: path.join(tmp, 'cache'),
    CODEX_HOME: path.join(tmp, 'codex'), FLEET_SOCKET_DIR: path.join(tmp, 'sockets'),
    FAKE_CLI_LOG: log, FAKE_OC_FIXTURES: fixtures, FAKE_OC_GET: path.join(fixtures, 'p4-get-exists.json'),
    FAKE_OC_PROMPT: path.join(fixtures, 'p3-prompt-idle.json'), ...extra };
  const script = path.join(bin, 'fake-cli.cjs');
  fs.writeFileSync(script, `const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), env = process.env;
fs.appendFileSync(env.FAKE_CLI_LOG, JSON.stringify({ args, autoUpdate: env.OPENCODE_DISABLE_AUTOUPDATE }) + '\\n');
const reply = name => process.stdout.write(fs.readFileSync(path.join(env.FAKE_OC_FIXTURES, name), 'utf8'));
if (args[0] === '--version') reply('version.txt');
else if (args[0] === 'run' && args[1] === '--help') reply('help-run.txt');
else if (args[0] === 'api' && ['session.get', 'session.prompt'].includes(args[1])) {
  const kind = args[1] === 'session.get' ? 'GET' : 'PROMPT';
  process.stdout.write(fs.readFileSync(env['FAKE_OC_' + kind], 'utf8'));
  if (env['FAKE_OC_' + kind + '_ERR']) process.stderr.write(env['FAKE_OC_' + kind + '_ERR']);
  process.exitCode = Number(env['FAKE_OC_' + kind + '_RC'] || 0);
} else { process.stderr.write('unexpected fake command'); process.exitCode = 99; }
`);
  fs.writeFileSync(path.join(bin, 'opencode'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o700 });
  const cli = (args, overrides = {}, input) => {
    const r = spawnSync(process.execPath, [fleet, ...args], { cwd: home, env: { ...env, ...overrides },
      encoding: 'utf8', timeout: 10000, input });
    assert.ifError(r.error); return r;
  };
  const registryFile = path.join(data, 'registry.json');
  const registry = () => fs.existsSync(registryFile) ? JSON.parse(fs.readFileSync(registryFile, 'utf8')) : {};
  const register = (id = sid) => {
    const r = cli(['register', '--vendor', 'opencode', '--name', 'target', '--session', id]);
    assert.equal(r.status, 0, r.stderr);
  };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const serviceFile = path.join(env.XDG_STATE_HOME, 'opencode', 'service.json');
  const service = (pid = process.pid, fields = {}) => {
    fs.mkdirSync(path.dirname(serviceFile), { recursive: true });
    fs.writeFileSync(serviceFile, JSON.stringify({ url: 'http://127.0.0.1:1', pid, password: 'x', ...fields }), { mode: 0o600 });
  };
  const jsonReply = (name, value) => { const file = path.join(tmp, name); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  const config = extra.OPENCODE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME, 'opencode');
  const plugin = path.join(config, 'plugins', 'fleet-register', 'index.js'), agents = path.join(config, 'AGENTS.md');
  const inbox = name => fs.readFileSync(path.join(data, 'inbox', `${name}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  return { tmp, home, data, env, cli, calls, register, registry, service, serviceFile, jsonReply, config, plugin, agents, inbox };
}

test('OpenCode idle send uses captured API replies, prefixes the sender, and delegates auth to the CLI', t => {
  const f = fixture(t); f.register(); f.service();
  const r = f.cli(['send', 'target', 'hi', '--from', 'me']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.calls(), [
    { args: ['api', 'session.get', '--param', `sessionID=${sid}`], autoUpdate: '1' },
    { args: ['api', 'session.prompt', '--param', `sessionID=${sid}`, '--data', '{"text":"[fleet message from me]\\nhi","delivery":"queue"}'], autoUpdate: '1' },
  ]);
  assert.equal(r.stdout, '✓ delivered to [target·opencode]\n');
  assert.ok(!fs.readFileSync(path.join(f.data, 'registry.json'), 'utf8').includes('password'));
});

test('OpenCode live sends always queue regardless of busy or idle timestamps', t => {
  const f = fixture(t); f.register(); f.service();
  const info = JSON.parse(capture('p4-get-exists.json'));
  for (const time of [{ busy: 2, idle: 1 }, { busy: 2 }, { busy: 2, idle: 2 }, {}]) {
    const get = f.jsonReply('get.json', { ...info, data: { ...info.data, time } });
    const r = f.cli(['send', 'target', 'hi'], { FAKE_OC_GET: get,
      FAKE_OC_PROMPT: path.join(fixtures, 'p3-prompt-queue.json') });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(f.calls().at(-1).args.at(-1)).delivery, 'queue');
  }
});

test('OpenCode delivery ignores a third argument and always sends queue', t => {
  const f = fixture(t); f.service();
  const saved = Object.fromEntries(Object.keys(f.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, f.env);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  for (const third of [false, true, 'steer']) {
    A.deliver({ name: 'target', sessionId: sid }, 'hi', third);
    assert.deepEqual(JSON.parse(f.calls().at(-1).args.at(-1)), { text: 'hi', delivery: 'queue' });
  }
});

test('OpenCode missing, dead, malformed and invalid service records fall back without invoking api', t => {
  const f = fixture(t); f.register();
  // A reaped child supplies a known dead pid without relying on a machine-specific pid value.
  const child = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  assert.ifError(child.error);
  for (const state of ['missing', 'dead', 'malformed', 'invalid']) {
    if (state === 'dead') f.service(child.pid);
    if (state === 'malformed') fs.writeFileSync(f.serviceFile, 'not json');
    if (state === 'invalid') f.service(-1);
    const r = f.cli(['send', 'target', state, '--from', 'me']);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /background service is not running/);
    assert.deepEqual(f.inbox('target').at(-1), { from: 'me', text: state, at: f.inbox('target').at(-1).at, undelivered: true });
    assert.deepEqual(f.calls(), []);
  }
});

test('OpenCode missing sessions explain private servers, and bad auth never exposes the saved password', t => {
  const f = fixture(t); f.register(); f.service();
  let r = f.cli(['send', 'target', 'hi'], { FAKE_OC_GET: path.join(fixtures, 'p4-get-missing.json'), FAKE_OC_GET_RC: '1' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /private server: a fleet-run agent or an `opencode --standalone` session/);
  assert.equal(f.calls().length, 1);
  for (const kind of ['GET', 'PROMPT']) {
    const secret = 'never-print-saved-service-password';
    f.service(process.pid, { password: secret });
    r = f.cli(['send', 'target', 'hi'], { [`FAKE_OC_${kind}_RC`]: '1', [`FAKE_OC_${kind}_ERR`]: capture('p3-badauth.out') });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /rejected its saved password; restart it with: opencode service stop/);
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(secret));
    assert.doesNotMatch(r.stdout + r.stderr, /\bx\b|127\.0\.0\.1|bunfs/);
  }
});

test('OpenCode raw session ids resolve without registration and refuse live --queue', t => {
  const f = fixture(t); f.service();
  const r = f.cli(['send', sid, 'hi']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.registry(), {});
  assert.equal(f.calls()[0].args.at(-1), `sessionID=${sid}`);
  f.register();
  for (const target of ['target', sid]) {
    const queued = f.cli(['send', target, 'hi', '--queue'], { FAKE_OC_PROMPT: path.join(fixtures, 'p3-prompt-queue.json') });
    assert.equal(queued.status, 1, queued.stderr);
    assert.equal(queued.stderr, `fleet: --queue applies only to a running ACP background agent ('${target}' is not one)\n`);
  }
  assert.equal(f.calls().length, 2);
});

test('all live adapters retain the existing --queue refusal', t => {
  const f = fixture(t);
  for (const vendor of ['claude', 'codex', 'opencode']) {
    assert.equal(f.cli(['register', '--vendor', vendor, '--name', vendor, '--session', vendor === 'opencode' ? sid : '11111111-1111-4111-8111-111111111111']).status, 0);
    const r = f.cli(['send', vendor, 'hi', '--queue']);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stderr, `fleet: --queue applies only to a running ACP background agent ('${vendor}' is not one)\n`);
  }
  assert.deepEqual(f.calls(), []);
});

test('OpenCode validates ids and reports malformed or unconfirmed API replies through the inbox', t => {
  const f = fixture(t); f.register('invalid'); f.service();
  let r = f.cli(['send', 'target', 'hi']);
  assert.equal(r.status, 2); assert.match(r.stderr, /no valid session id/); assert.deepEqual(f.calls(), []);
  f.register();
  const badJson = path.join(f.tmp, 'bad.json'); fs.writeFileSync(badJson, 'not json');
  for (const [env, text] of [
    [{ FAKE_OC_GET: badJson }, /session.get gave an unreadable reply/],
    [{ FAKE_OC_PROMPT: badJson }, /session.prompt gave an unreadable reply; delivery unconfirmed/],
    [{ FAKE_OC_PROMPT: f.jsonReply('no-id.json', { data: {} }) }, /gave no message id; delivery unconfirmed/],
    [{ FAKE_OC_PROMPT_RC: '1', FAKE_OC_PROMPT_ERR: 'first error\nsecond error' }, /opencode api failed: first error/],
  ]) {
    r = f.cli(['send', 'target', 'hi'], env);
    assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, text);
    assert.doesNotMatch(r.stderr, /second error/);
  }
});

test('OpenCode register-hook consumes the shared stdin shape, preserves one id, and skips invalid ids', t => {
  const f = fixture(t);
  const project = JSON.parse(capture('p1-session-list.json'))[0].directory;
  const hook = { session_id: sid, cwd: project, source: 'session.created' };
  assert.equal(f.cli(['register-hook', '--vendor', 'opencode'], {}, JSON.stringify(hook)).status, 0);
  assert.deepEqual(Object.keys(f.registry()), ['proj']);
  assert.deepEqual(f.registry().proj, { name: 'proj', vendor: 'opencode', sessionId: sid, cwd: project,
    pid: null, lastSeen: f.registry().proj.lastSeen, source: 'session.created' });
  assert.equal(f.cli(['register-hook', '--vendor', 'opencode'], {}, JSON.stringify(hook)).status, 0);
  assert.deepEqual(Object.keys(f.registry()), ['proj']);
  for (const id of ['ses_bad', '', '11111111-1111-4111-8111-111111111111']) {
    assert.equal(f.cli(['register-hook', '--vendor', 'opencode'], {}, JSON.stringify({ session_id: id, cwd: '/work/invalid' })).status, 0);
    assert.deepEqual(Object.keys(f.registry()), ['proj']);
  }
  assert.equal(f.cli(['register-hook', '--vendor', 'opencode'], {}, JSON.stringify({ session_id: acpSid, cwd: '/work/acp' })).status, 0);
  assert.equal(f.registry().acp.sessionId, acpSid);
});

test('OpenCode rename self-identifies, removes prior aliases and refuses owned or unidentified sessions', t => {
  const f = fixture(t); f.register();
  let r = f.cli(['rename', 'foo'], { OPENCODE_SESSION_ID: sid });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.keys(f.registry()), ['foo']); assert.equal(f.registry().foo.sessionId, sid);
  r = f.cli(['rename', 'private'], { OPENCODE_SESSION_ID: sid, FLEET_OPENCODE_OWNED: '1' });
  assert.equal(r.status, 1); assert.match(r.stderr, /fleet-run agent on a private server/);
  for (const env of [{}, { OPENCODE_SESSION_ID: 'ses_bad' }]) {
    r = f.cli(['rename', 'missing', '--vendor', 'opencode'], env);
    assert.equal(r.status, 1); assert.match(r.stderr, /no valid \$OPENCODE_SESSION_ID/);
  }
  r = f.cli(['rename', 'explicit', '--vendor', 'opencode', '--session', sid]);
  assert.equal(r.status, 0, r.stderr); assert.deepEqual(Object.keys(f.registry()), ['explicit']);
});

test('OpenCode list is known with a running service, dead without it, and never scans CLI sessions', t => {
  const f = fixture(t); f.register(); f.service();
  let r = f.cli(['list', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [{ name: 'target', vendor: 'opencode', live: null, detail: sid, cwd: f.home }]);
  fs.unlinkSync(f.serviceFile);
  r = f.cli(['list', '--json']); assert.equal(JSON.parse(r.stdout)[0].live, false);
  assert.deepEqual(f.calls(), []);
});

test('Codex install-hooks preserves existing JSON hooks and is idempotent with CODEX_HOME', t => {
  const f = fixture(t);
  const dir = f.env.CODEX_HOME, file = path.join(dir, 'hooks.json');
  fs.mkdirSync(dir, { recursive: true });
  const original = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'existing-command' }] }], Stop: [] }, custom: true };
  fs.writeFileSync(file, JSON.stringify(original));
  let r = f.cli(['install-hooks', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
  r = f.cli(['install-hooks']); assert.equal(r.status, 0, r.stderr);
  const updated = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(updated.hooks.SessionStart[0], original.hooks.SessionStart[0]);
  assert.deepEqual(updated.hooks.Stop, []); assert.equal(updated.custom, true);
  assert.equal(updated.hooks.SessionStart.length, 2);
  assert.match(updated.hooks.SessionStart[1].hooks[0].command, /register-hook --vendor codex$/);
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS.md')));
  const bytes = fs.readFileSync(file, 'utf8');
  r = f.cli(['install-hooks']); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Codex SessionStart hook already present/);
  assert.equal(fs.readFileSync(file, 'utf8'), bytes);
});

test('Codex install-hooks preserves inline TOML and refuses malformed JSON', t => {
  const f = fixture(t), dir = f.env.CODEX_HOME;
  fs.mkdirSync(dir, { recursive: true });
  const toml = '[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype = "command"\ncommand = "fleet register-hook --vendor codex"\n';
  fs.writeFileSync(path.join(dir, 'config.toml'), toml);
  let r = f.cli(['install-hooks']); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Codex SessionStart hook already present/);
  assert.ok(!fs.existsSync(path.join(dir, 'hooks.json')));
  assert.equal(fs.readFileSync(path.join(dir, 'config.toml'), 'utf8'), toml);
  fs.writeFileSync(path.join(dir, 'hooks.json'), '{bad json');
  r = f.cli(['install-hooks']); assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8'), '{bad json');
});

test('OpenCode install-hooks writes a marked plugin with runtime paths and upserts only its AGENTS block', t => {
  const f = fixture(t);
  fs.mkdirSync(f.config, { recursive: true });
  const original = '# User instructions\nKeep this.\n'; fs.writeFileSync(f.agents, original);
  let r = f.cli(['install-hooks']); assert.equal(r.status, 0, r.stderr);
  const source = fs.readFileSync(f.plugin, 'utf8');
  assert.ok(source.startsWith('// fleet-managed: opencode self-register v3\n'));
  assert.ok(source.includes('NODE = ' + JSON.stringify(process.execPath)));
  assert.ok(source.includes('FLEET = ' + JSON.stringify(path.resolve(fleet))));
  assert.ok(source.includes('ENV = ' + JSON.stringify({ FLEET_DATA_DIR: f.data })));
  assert.equal(fs.statSync(f.plugin).mode & 0o777, 0o600);
  assert.match(r.stdout, /restart it when idle: opencode service stop/);
  assert.match(r.stdout, /--standalone use a private server/);
  const md = fs.readFileSync(f.agents, 'utf8'); assert.ok(md.startsWith(original));
  r = f.cli(['install-hooks']); assert.match(r.stdout, /opencode self-register plugin already present/);
  assert.equal(fs.readFileSync(f.agents, 'utf8'), md);
  fs.writeFileSync(f.plugin, source.replace('self-register v3', 'self-register v1\n// stale fleet content'));
  fs.writeFileSync(f.agents, md.replace('## fleet —', '## old fleet —') + '\nKeep this too.\n');
  r = f.cli(['install-hooks']); assert.match(r.stdout, /opencode self-register plugin updated/);
  assert.equal(fs.readFileSync(f.plugin, 'utf8'), source);
  const updated = fs.readFileSync(f.agents, 'utf8');
  assert.ok(updated.startsWith(original)); assert.ok(updated.endsWith('\nKeep this too.\n'));
  assert.equal(updated.split('<!-- BEGIN fleet').length, 2); assert.doesNotMatch(updated, /## old fleet/);
});

test('OpenCode install-hooks dry-run writes nothing, respects config override and preserves foreign plugins', t => {
  const f = fixture(t);
  const config = path.join(f.tmp, 'override'), plugin = path.join(config, 'plugins', 'fleet-register', 'index.js');
  let r = f.cli(['install-hooks', '--dry-run'], { OPENCODE_CONFIG_DIR: config });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /would write opencode self-register plugin/);
  assert.ok(!fs.existsSync(config)); assert.ok(!fs.existsSync(path.join(f.home, '.claude')));
  assert.ok(!fs.existsSync(path.join(f.home, '.codex'))); assert.ok(!fs.existsSync(f.config));
  fs.mkdirSync(path.dirname(plugin), { recursive: true }); fs.writeFileSync(plugin, '// someone else\n');
  r = f.cli(['install-hooks'], { OPENCODE_CONFIG_DIR: config });
  assert.equal(r.status, 0, r.stderr); assert.ok(r.stdout.includes(`SKIP ${plugin}: exists and is not fleet's`));
  assert.equal(fs.readFileSync(plugin, 'utf8'), '// someone else\n');
  assert.ok(fs.existsSync(path.join(config, 'AGENTS.md'))); assert.ok(!fs.existsSync(f.config));
});

test('OpenCode installed plugin registers creation and missed first turns once, and ignores child sessions', async t => {
  const f = fixture(t); assert.equal(f.cli(['install-hooks']).status, 0);
  const moduleFile = path.join(f.tmp, 'plugin.mjs'); fs.copyFileSync(f.plugin, moduleFile);
  const savedHome = process.env.HOME; process.env.HOME = f.home;
  t.after(() => { if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome; });
  const plugin = (await import(pathToFileURL(moduleFile).href)).default;
  assert.equal(plugin.id, 'fleet.register');
  const event = capture('p6-hook-service.log').trim().split('\n').map(JSON.parse).find(e => e.ev === 'session.created');
  const firstTurn = JSON.parse(capture('execution-started.json'));
  let drained;
  const done = new Promise(resolve => { drained = resolve; });
  const lookedUp = [];
  assert.equal(plugin.setup({ location: { directory: '/work/first' }, session: { async get({ sessionID }) {
    lookedUp.push(sessionID);
    // Real plugin shape (opencode 2.2.7, observed live): Session.Info itself, no {data} wrapper.
    return { id: sessionID, parentID: sessionID === acpSid ? event.sid : undefined };
  } }, event: { async *subscribe(opts) {
    assert.deepEqual(opts, { types: ['session.created', 'session.execution.started'] });
    yield { type: event.ev, data: { sessionID: event.sid, location: { directory: event.dir } } };
    yield { type: 'session.execution.started', data: { sessionID: event.sid } };
    yield { type: event.ev, data: { sessionID: sid, parentID: event.sid, location: { directory: '/work/child' } } };
    yield { type: event.ev, data: { sessionID: 42 } };
    yield { type: 'session.execution.started', data: { sessionID: acpSid } };
    // Lazy location loading missed creation: the first turn recovers it with the context cwd.
    const deadline = Date.now() + 5000;
    while (!f.registry().proj && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    yield firstTurn;
    yield firstTurn;
    drained();
  } } }), undefined);
  await done;
  const deadline = Date.now() + 5000;
  while ((!f.registry().proj || !f.registry().first) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(Object.keys(f.registry()).sort(), ['first', 'proj']);
  assert.equal(f.registry().proj.sessionId, event.sid); assert.equal(f.registry().proj.cwd, event.dir);
  assert.equal(f.registry().proj.source, 'session.created');
  assert.equal(f.registry().first.sessionId, sid); assert.equal(f.registry().first.cwd, '/work/first');
  assert.equal(f.registry().first.source, 'session.execution.started');
  assert.deepEqual(lookedUp, [acpSid, sid]);
});

test('OpenCode doctor/help report live messaging and both version gates; disabling live refuses send/register', t => {
  const f = fixture(t); f.register(); f.service();
  const r = f.cli(['doctor']); assert.equal(r.status, 0, r.stderr);
  const doctor = JSON.parse(r.stdout), oc = doctor.vendors.opencode;
  assert.equal(oc.joinLive, true); assert.equal(oc.steerOwned, true);
  assert.equal(oc.features.find(x => x.id === 'opencode.live').source, 'version');
  assert.ok(doctor.notes.some(x => x.includes('reads only url/pid from service.json')));
  assert.ok(doctor.notes.some(x => x.includes('busy one gets the message after its current turn')));
  assert.ok(doctor.notes.some(x => x.includes('Sessions on a private server')));
  assert.ok(doctor.notes.some(x => x.includes(f.plugin) && x.includes('first session after lazy loading')));
  assert.match(f.cli(['--help']).stdout, /opencode: send\/register work for interactive sessions/);
  const n = f.calls().length;
  for (const args of [['send', 'target', 'hi'], ['send', sid, 'hi'], ['register', '--vendor', 'opencode', '--name', 'disabled', '--session', sid]]) {
    const off = f.cli(args, { FLEET_FEATURES: 'opencode.live=off' });
    assert.equal(off.status, 3, off.stderr);
    assert.equal(off.stderr, 'fleet: opencode live messaging is disabled (feature opencode.live off).\n  Remove FLEET_FEATURES opencode.live=off.\n');
  }
  assert.equal(f.calls().length, n); assert.deepEqual(fs.readdirSync(path.join(f.data, 'inbox')), []);
  for (const version of ['2.2.6', '2.2.7']) {
    const info = F.detectVendor(A, { versionText: `opencode v${version}`, helpText: capture('help-run.txt') });
    assert.equal(info.on('opencode.live'), version === '2.2.7');
  }
});

test('OpenCode live adapter stays inside the vendor boundary and preserves owned transport separation', () => {
  const source = fs.readFileSync(fleet, 'utf8');
  const core = source.split('// ===== vendor adapters: BEGIN =====')[0] + source.split('// ===== vendor adapters: END =====')[1];
  assert.doesNotMatch(core, /(['"`])(claude|codex|copilot|opencode)\1/);
  assert.equal(A.discover, undefined); assert.equal(A.keptReachable, false);
  assert.equal(A.env({ writable: true }).FLEET_OPENCODE_OWNED, '1');
  assert.equal(A.resolve(sid).sessionId, sid); assert.equal(A.resolve(acpSid).sessionId, acpSid);
  for (const id of [null, 'ses_bad', '../invalid', '11111111-1111-4111-8111-111111111111']) assert.equal(A.resolve(id), null);
});

test('OpenCode hook fallback names and exhausted suffixes use distinct random tails', t => {
  const f = fixture(t);
  const ids = ['ses_' + 'a'.repeat(18) + 'TAIL0001', 'ses_' + 'a'.repeat(18) + 'TAIL0002'];
  for (const id of ids) {
    const r = f.cli(['register-hook', '--vendor', 'opencode'], {}, JSON.stringify({ session_id: id, cwd: '/' }));
    assert.equal(r.status, 0, r.stderr);
  }
  assert.deepEqual(Object.keys(f.registry()), ['opencode-TAIL0001', 'opencode-TAIL0002']);
  const full = { proj: { sessionId: sid } };
  for (let i = 2; i < 1000; i++) full[`proj-${i}`] = { sessionId: sid };
  fs.writeFileSync(path.join(f.data, 'registry.json'), JSON.stringify(full));
  for (const id of ids) {
    const r = f.cli(['register-hook', '--vendor', 'opencode'], {}, JSON.stringify({ session_id: id, cwd: '/work/proj' }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(f.registry()[`proj-${id.slice(-6)}`].sessionId, id);
  }
});

test('OpenCode service status reads only valid url/pid and live reachability requires its id shape', t => {
  const f = fixture(t), saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = f.env.XDG_STATE_HOME;
  t.after(() => { if (saved === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = saved; });
  for (const fields of [{ url: null }, { pid: 1.5 }, { pid: 0 }, { pid: '123' }]) {
    f.service(process.pid, fields);
    assert.equal(A.reachable({ sessionId: sid }), false);
    assert.deepEqual(A.recordStatus({}), { live: false, detail: '' });
  }
  f.service();
  assert.equal(A.reachable({ sessionId: sid }), true);
  assert.equal(A.reachable({ sessionId: 'ses_bad' }), false);
  assert.deepEqual(A.recordStatus({ sessionId: sid }), { live: null, detail: sid });
  assert.equal(A.address({ sessionId: sid }), sid);
});

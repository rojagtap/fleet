#!/usr/bin/env node
'use strict';
// fleet unit tests — pure-function checks that don't spawn real vendor processes.
// Run: node test.js   (or `make test`)
const F = require('./fleet');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; } else { fail++; console.log('  ✗ FAIL: ' + name); } }

const ctx = { name: 't' };

// --- normalizers must never throw on valid-but-non-object / malformed JSON ---
for (const bad of ['null', '123', 'true', '"a string"', '[1,2,3]', 'not json']) {
  ok(`codex no-throw: ${bad}`, Array.isArray(F.normalizeCodexLine(bad, ctx)));
  ok(`claude no-throw: ${bad}`, Array.isArray(F.normalizeClaudeLine(bad, ctx)));
}
// --- claude content: string form AND array form both surface text ---
ok('claude string content', F.normalizeClaudeLine(JSON.stringify({ type: 'assistant', message: { content: 'hi' } }), ctx).some(e => e.kind === 'assistant_text' && e.text === 'hi'));
ok('claude array content', F.normalizeClaudeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'arr' }] } }), ctx).some(e => e.text === 'arr'));
// --- codex command without exit_code is ok=true (in-progress), with exit_code=1 is failure ---
ok('codex cmd no exit_code → ok', F.normalizeCodexLine(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'ls' } }), ctx).some(e => e.ok === true));
ok('codex cmd exit 1 → fail', F.normalizeCodexLine(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'x', exit_code: 1 } }), ctx).some(e => e.ok === false));
// --- codex session + usage events ---
ok('codex thread.started → session', F.normalizeCodexLine(JSON.stringify({ type: 'thread.started', thread_id: 'abc' }), ctx).some(e => e.kind === 'session' && e.sessionId === 'abc'));
ok('codex turn.completed → usage', F.normalizeCodexLine(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 5 } }), ctx).some(e => e.kind === 'turn_complete'));
// --- claude result → turn_complete with cost ---
ok('claude result → cost', F.normalizeClaudeLine(JSON.stringify({ type: 'result', total_cost_usd: 0.1, usage: {}, result: 'done' }), ctx).some(e => e.kind === 'turn_complete' && e.costUsd === 0.1));

// --- name validation (path-traversal guard) ---
for (const bad of ['../x', 'a/b', '.hidden', '..', 'x\0y', '', 'a'.repeat(200)]) ok(`reject name ${JSON.stringify(bad)}`, F.validName(bad) === false);
for (const good of ['claude-main', 'codex_fresh', 'gpt-probe', 'a.b', 'Session1']) ok(`accept name ${good}`, F.validName(good) === true);

// --- arg parsing: value flags, booleans, -- separator ---
{
  const a = F.parseArgs(['codex', 'task', '--model', 'example-model', '--effort', 'high', '--bg']);
  ok('model value', a.opts.model === 'example-model');
  ok('effort value', a.opts.effort === 'high');
  ok('bg bool', a.opts.bg === true);
  ok('positionals', a.positional.join(' ') === 'codex task');
}
{
  const a = F.parseArgs(['name', '--', '--weird', 'message']);
  ok('-- separator keeps dashed positional', a.positional.join(' ') === 'name --weird message');
}

// --- session lifetime modes ---
ok('foreground default is ephemeral', F.persistMode({}) === 'ephemeral');
ok('--bg default is auto', F.persistMode({ bg: true }) === 'auto');
ok('--keep means keep', F.persistMode({ keep: true }) === 'keep');
ok('--persist overrides --bg', F.persistMode({ bg: true, persist: 'keep' }) === 'keep');
{
  const eph = F.buildSpawnCommand('codex', 't', {});
  ok('ephemeral codex passes --ephemeral', eph.args.includes('--ephemeral'));
  const auto = F.buildSpawnCommand('codex', 't', { persist: 'auto' });
  ok('auto codex is persisted', !auto.args.includes('--ephemeral'));
  const res = F.buildSpawnCommand('codex', 't', { persist: 'auto', resumeId: 'abc' });
  ok('codex resume puts exec flags before resume <id>', res.args.indexOf('resume') > res.args.indexOf('-s') && res.args[res.args.indexOf('resume') + 1] === 'abc');
  const cl = F.buildSpawnCommand('claude', 't', { resumeId: 'abc' });
  ok('claude resume uses --resume and stays persisted', cl.args.includes('--resume') && !cl.args.includes('--no-session-persistence'));
  ok('claude ephemeral disables persistence', F.buildSpawnCommand('claude', 't', {}).args.includes('--no-session-persistence'));
}
ok('failed auto run stays resumable', F.finishSession('codex', 'auto', false, 'x') === 'resumable');
ok('ephemeral run has no session', F.finishSession('codex', 'ephemeral', true, 'x') === 'none');
ok('kept run is kept on success', F.finishSession('codex', 'keep', true, 'x') === 'kept');

// --- Claude/Codex builder output stays identical to the release baseline ---
{
  const cases = [
    ['claude', {}, ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan', '--no-session-persistence']],
    ['claude', { sandbox: 'read-only', persist: 'auto' }, ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan']],
    ['claude', { sandbox: 'workspace-write', model: 'example-model', effort: 'high', cwd: '/x', keep: true }, ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'example-model', '--effort', 'high', '--permission-mode', 'auto']],
    ['claude', { resumeId: 'abc' }, ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan', '--resume', 'abc']],
    ['codex', {}, ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '--ephemeral', '-']],
    ['codex', { sandbox: 'read-only', bg: true }, ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-']],
    ['codex', { sandbox: 'workspace-write', model: 'example-model', effort: 'high', cwd: '/x', keep: true }, ['exec', '--json', '--skip-git-repo-check', '--model', 'example-model', '--config', 'model_reasoning_effort="high"', '-s', 'workspace-write', '-C', '/x', '-']],
    ['codex', { resumeId: 'abc' }, ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', 'resume', 'abc', '-']],
  ];
  for (const [vendor, opts, args] of cases) {
    ok(`${vendor} builder regression: ${JSON.stringify(opts)}`, JSON.stringify(F.buildSpawnCommand(vendor, 'do x', opts)) === JSON.stringify({ cmd: vendor, args, stdin: 'do x' }));
  }
}

// --- resumable workflows: call identity ---
{
  const h1 = F.workflowCallHash('same prompt', { vendor: 'codex' });
  ok('same call → same key', h1 === F.workflowCallHash('same prompt', { vendor: 'codex' }));
  ok('different prompt → different key', h1 !== F.workflowCallHash('other prompt', { vendor: 'codex' }));
  ok('different vendor → different key', h1 !== F.workflowCallHash('same prompt', { vendor: 'claude' }));
  ok('different model → different key', F.workflowCallHash('p', { model: 'a' }) !== F.workflowCallHash('p', { model: 'b' }));
  ok('label does not change the key', F.workflowCallHash('p', { label: 'x' }) === F.workflowCallHash('p', { label: 'y' }));
}

// --- Copilot capabilities, command construction and final-output normalization ---
{
  const caps = F.VENDOR_CAPS.copilot;
  ok('caps: copilot flags', caps.liveMessaging === false && caps.joinLive === false && caps.steerOwned === false && caps.liveProgress === false && caps.effort === false && caps.nativeEphemeral === false && caps.spawn === true && caps.resume === true && caps.sandbox === 'tool-deny-list');
  ok('caps: claude/codex can message', ['claude', 'codex'].every(v => F.VENDOR_CAPS[v].liveMessaging === true && F.VENDOR_CAPS[v].joinLive === true && F.VENDOR_CAPS[v].steerOwned === true));
  for (const vendor of ['claude', 'codex', 'copilot']) {
    for (const effort of [undefined, '', 'high']) {
      const opts = effort === undefined ? F.parseArgs([vendor, 't']).opts : F.parseArgs([vendor, 't', '--effort', effort]).opts;
      ok(`effort refusal decision: ${vendor}/${effort}`, !!(opts.effort && !F.VENDOR_CAPS[vendor].effort) === (vendor === 'copilot' && effort === 'high'));
    }
  }
  const cmd = F.buildSpawnCommand('copilot', 'do x', {});
  ok('copilot cmd basics', cmd.cmd === 'copilot' && cmd.args[0] === '-p' && cmd.args[1] === 'do x' && ['-s', '--allow-all-tools', '--no-color'].every(a => cmd.args.includes(a)) && cmd.stdin === null && cmd.env.COPILOT_AUTO_UPDATE === 'false');
  for (const opts of [{ persist: 'ephemeral' }, { persist: 'auto' }, { persist: 'keep' }, { bg: true }, { keep: true }]) {
    ok(`copilot always saves: ${JSON.stringify(opts)}`, JSON.stringify(F.buildSpawnCommand('copilot', 'do x', opts)) === JSON.stringify(cmd));
  }
  ok('copilot default read-only', cmd.args.some((a, i) => a === '--deny-tool' && cmd.args[i + 1] === 'shell') && cmd.args.some((a, i) => a === '--deny-tool' && cmd.args[i + 1] === 'write') && cmd.args.includes('--disable-builtin-mcps'));
  const writable = F.buildSpawnCommand('copilot', 't', { sandbox: 'workspace-write' });
  ok('copilot workspace-write', !writable.args.includes('--deny-tool') && !writable.args.includes('--disable-builtin-mcps'));
  const model = F.buildSpawnCommand('copilot', 't', { model: 'bogus-model' });
  ok('copilot model passthrough', model.args[model.args.indexOf('--model') + 1] === 'bogus-model');
  const log = F.buildSpawnCommand('copilot', 't', { logDir: '/tmp/L' });
  ok('copilot log dir', log.args[log.args.indexOf('--log-dir') + 1] === '/tmp/L' && !cmd.args.includes('--log-dir'));
  const resume = F.buildSpawnCommand('copilot', 't', { resumeId: 'abc' });
  ok('copilot resume', resume.args[resume.args.indexOf('--resume') + 1] === 'abc');
  const ignored = F.buildSpawnCommand('copilot', 't', { effort: 'high', cwd: '/x' });
  ok('copilot ignores effort and cwd', ['--effort', 'high', '-C', '/x'].every(a => !ignored.args.includes(a)));
  const answer = F.normalizeCopilotOutput('answer\n', 0, ctx);
  ok('output ok', answer.map(e => e.kind).join(',') === 'assistant_text,turn_complete' && answer[1].finalText === 'answer' && answer.every(e => e.vendor === 'copilot'));
  for (const text of ['', '  \n']) {
    const events = F.normalizeCopilotOutput(text, 0, ctx);
    ok('output empty', events.length === 1 && events[0].kind === 'turn_failed' && events[0].text.includes('empty'));
  }
  const failed = F.normalizeCopilotOutput('partial', 1, ctx);
  ok('output non-zero', failed.length === 1 && failed[0].kind === 'turn_failed' && failed[0].text === 'copilot exited 1');
  const signal = F.normalizeCopilotOutput('x', null, ctx);
  ok('output signal', signal.length === 1 && signal[0].kind === 'turn_failed' && signal[0].text.includes('signal'));
  ok('stderr noise removed', F.cleanCopilotStderr('Now using node v24.3.0 (npm v11.4.2)\nreal error\n') === 'real error');
  ok('stderr noise only', F.cleanCopilotStderr('Now using node v24.3.0 (npm v11.4.2)\n') === '');
  ok('hash distinguishes copilot', F.workflowCallHash('p', { vendor: 'copilot' }) !== F.workflowCallHash('p', { vendor: 'codex' }));
}

// --- Copilot session files: isolated from real vendor state ---
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-unit-'));
  const savedXdg = process.env.XDG_STATE_HOME;
  const u1 = '11111111-1111-4111-8111-111111111111';
  const u2 = '22222222-2222-4222-8222-222222222222';
  const u3 = '33333333-3333-4333-8333-333333333333';
  try {
    const log = path.join(tmp, 'logs'); fs.mkdirSync(log);
    ok('log dir: none', F.copilotSessionFromLogDir(log) === null);
    fs.writeFileSync(path.join(log, `session-${u1}.log`), '');
    fs.writeFileSync(path.join(log, 'other.txt'), '');
    ok('log dir: one session', F.copilotSessionFromLogDir(log) === u1);
    fs.writeFileSync(path.join(log, `session-${u2}.log`), '');
    ok('log dir: two', F.copilotSessionFromLogDir(log) === null);
    fs.rmSync(path.join(log, `session-${u1}.log`)); fs.rmSync(path.join(log, `session-${u2}.log`));
    fs.writeFileSync(path.join(log, 'session-notauuid.log'), '');
    ok('log dir: bad', F.copilotSessionFromLogDir(log) === null);
    ok('log dir: missing', F.copilotSessionFromLogDir(path.join(tmp, 'missing')) === null);
    process.env.XDG_STATE_HOME = '/x/state';
    ok('state root: XDG', F.copilotStateRoot() === '/x/state/.copilot');
    delete process.env.XDG_STATE_HOME;
    ok('state root: HOME', F.copilotStateRoot() === path.join(os.homedir(), '.copilot'));
    process.env.XDG_STATE_HOME = tmp;
    const state = path.join(tmp, '.copilot', 'session-state'); fs.mkdirSync(state, { recursive: true });
    const file = path.join(state, `${u1}.jsonl`), dir = path.join(state, u1);
    fs.writeFileSync(file, ''); fs.mkdirSync(path.join(state, u2));
    ok('session exists', F.copilotSessionExists(u1) && F.copilotSessionExists(u2));
    for (const id of [u3, 'abc', '../x', null]) ok(`session missing/invalid: ${id}`, !F.copilotSessionExists(id));
    fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'events.jsonl'), '');
    const db = path.join(tmp, '.copilot', 'session-store.db'); fs.writeFileSync(db, 'keep');
    ok('delete copilot session', F.deleteVendorSession('copilot', u1) && !fs.existsSync(file) && !fs.existsSync(dir));
    ok('delete copilot session twice', F.deleteVendorSession('copilot', u1) === false);
    const sentinel = path.join(tmp, 'sentinel'), sentinelFile = `${sentinel}.jsonl`;
    fs.mkdirSync(sentinel); fs.writeFileSync(path.join(sentinel, 'keep.txt'), 'keep'); fs.writeFileSync(sentinelFile, 'keep');
    for (const id of ['../../etc', '../../sentinel', 'abc', '', null, `${u2}/..`, `${u2}.jsonl`, 'not-a-uuid']) {
      ok(`delete refuses non-UUID: ${id}`, F.deleteVendorSession('copilot', id) === false && fs.readFileSync(path.join(sentinel, 'keep.txt'), 'utf8') === 'keep' && fs.readFileSync(sentinelFile, 'utf8') === 'keep');
    }
    ok('delete preserves other sessions and database', F.copilotSessionExists(u2) && fs.readFileSync(db, 'utf8') === 'keep');
    ok('finishSession copilot ephemeral', F.finishSession('copilot', 'ephemeral', true, 'x') === 'none');
    ok('finishSession copilot failed auto', F.finishSession('copilot', 'auto', false, 'x') === 'resumable');
    fs.writeFileSync(file, '');
    ok('finishSession copilot successful ephemeral deletes', F.finishSession('copilot', 'ephemeral', true, u1) === 'none' && !fs.existsSync(file));
    fs.writeFileSync(file, '');
    ok('finishSession copilot failed ephemeral deletes', F.finishSession('copilot', 'ephemeral', false, u1) === 'none' && !fs.existsSync(file));
    fs.writeFileSync(file, '');
    ok('finishSession copilot auto ok', F.finishSession('copilot', 'auto', true, u1) === 'deleted' && !fs.existsSync(file));
    ok('fromUnreachable', F.fromUnreachable(undefined) && F.fromUnreachable({ vendor: 'copilot' }) && F.fromUnreachable({ vendor: 'claude', claudeSocket: path.join(tmp, 'missing.sock') }) && !F.fromUnreachable({ vendor: 'codex', sessionId: 't' }));
    ok('fromUnreachable unknown vendor', F.fromUnreachable({ vendor: 'unknown' }) === true);
  } finally {
    if (savedXdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedXdg;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- Unsupported operations explain the vendor limit and a usable alternative ---
{
  const send = F.refusalMessage('send', { name: 'cp', message: 'hi', from: 'me' });
  ok('refusal send text', send.head.startsWith("can't message 'cp': fleet can deliver to a Copilot agent only") && send.hint.includes('fleet spawn copilot "hi" --from me'));
  ok('refusal send, no from', !F.refusalMessage('send', { name: 'cp', message: 'hi' }).hint.includes('--from'));
  ok('refusal running', F.refusalMessage('send-running', { name: 'h', message: 'm' }).hint.includes('fleet stop h && fleet resume h "m"'));
  ok('refusal effort', F.refusalMessage('effort').head === "--effort isn't supported for copilot (Copilot CLI has no reasoning-effort setting).");
  const register = F.refusalMessage('register');
  ok('refusal register', register.head.startsWith("copilot sessions can't be registered") && register.hint.includes('fleet spawn copilot'));
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);


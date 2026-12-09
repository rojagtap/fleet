'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const F = require('../fleet');
const fakePath = path.join(__dirname, 'fixtures/fake-acp-agent.js');
function fixture(t, env = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-acp-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const log = path.join(tmp, 'agent.jsonl');
  return { env: { ...process.env, XDG_STATE_HOME: tmp, FAKE_ACP_LOG: log, ...env },
    log: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [] };
}
const waitFor = async pred => {
  const end = Date.now() + 5000;
  while (!pred()) { if (Date.now() > end) throw new Error('wait timed out'); await new Promise(r => setTimeout(r, 20)); }
};
function runner(t, task, env = {}) {
  const f = fixture(t, env), events = [];
  F.ADAPTERS.fake = { id: 'fake', bin: process.execPath, acp: { head: () => [fakePath], steps: [] }, steps: [], env: f.env };
  F.primeVendorInfo('fake', null);
  t.after(() => { delete F.ADAPTERS.fake; });
  let finish;
  const done = new Promise(r => { finish = r; });
  const run = F.startAcpChild('fake', task, 'h', {}, ev => events.push(ev), (code, state) => finish({ code, state }));
  t.after(() => { if (run.child.exitCode === null) run.child.kill(); });
  return { ...f, run, events, done };
}
test('ACP framing, ids, errors and notifications round-trip through the fake', async t => {
  const f = fixture(t, { FAKE_ACP_NOISE: '1', FAKE_ACP_SPLIT: '1' }), updates = [];
  const child = spawn(process.execPath, [fakePath], { env: f.env });
  t.after(() => child.kill());
  const client = F.acpClient(child, { onUpdate: u => updates.push(u), onRequest: () => undefined });
  await client.request('initialize', {});
  const { sessionId } = await client.request('session/new', {});
  await assert.rejects(client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'FAIL' }] }), /boom/);
  client.notify('session/cancel', { sessionId });
  await waitFor(() => f.log().some(m => m.method === 'session/cancel'));
  assert.deepEqual(f.log().filter(m => m.method && m.id).map(m => m.id), [1, 2, 3]);
  assert.equal(Object.hasOwn(f.log().at(-1), 'id'), false);
  assert.equal(updates[0].update.sessionUpdate, 'available_commands_update');
  child.stdin.end();
});
test('ACP client rejects pending requests and reports the exit code on a crash', async t => {
  const f = fixture(t), child = spawn(process.execPath, [fakePath], { env: f.env });
  t.after(() => child.kill());
  let exit;
  const client = F.acpClient(child, { onClose: code => { exit = code; } });
  await client.request('initialize', {});
  const { sessionId } = await client.request('session/new', {});
  await assert.rejects(client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'CRASH' }] }), { message: 'agent exited' });
  assert.equal(exit, 7);
});
test('ACP one-shot, permission replies, crash and protocol mismatch', async t => {
  const one = runner(t, 'PERMISSION');
  const r = await one.done;
  assert.equal(r.code, 0); assert.equal(r.state.turnOk, true);
  assert.deepEqual(one.events.map(e => e.kind), ['session', 'assistant_text', 'tool_begin', 'tool_end', 'turn_complete']);
  const replies = one.log().filter(m => ['p1', 'p2'].includes(m.id));
  assert.deepEqual(replies[0].result, { outcome: { outcome: 'selected', optionId: 'ok' } });
  assert.equal(replies[1].error.code, -32601);
  assert.throws(() => one.run.deliver('late', false), /ended/);
  const crash = runner(t, 'CRASH');
  assert.equal((await crash.done).code, 7);
  assert.equal(crash.events.at(-1).text, 'agent exited 7');
  const bad = runner(t, 'x', { FAKE_ACP_PROTO: '2' });
  assert.notEqual((await bad.done).code, 0);
  assert.match(bad.events.at(-1).text, /^ACP startup failed:/);
});
test('ACP startup delivery, cancel-before-steer and queue ordering', async t => {
  const early = runner(t, 'task', { FAKE_ACP_INIT_DELAY_MS: '100' });
  assert.equal(early.run.deliver('early', false), 'idle');
  await early.done;
  assert.equal(early.log().find(m => m.method === 'session/prompt').params.prompt[0].text, 'task\n\nearly');
  const steer = runner(t, 'SLOW');
  await waitFor(() => steer.events.some(e => e.kind === 'tool_begin'));
  assert.equal(steer.run.deliver('direction', false), 'interrupted');
  await steer.done;
  const log = steer.log(), prompts = log.filter(m => m.method === 'session/prompt');
  assert.equal(prompts[1].params.prompt[0].text, F.ACP_INTERRUPTED_NOTE + '\n\ndirection');
  assert.ok(log.findIndex(m => m.method === 'session/cancel') < log.indexOf(prompts[1]));
  const queue = runner(t, 'SLOW', { FAKE_ACP_SLOW_MS: '100' });
  await waitFor(() => queue.events.some(e => e.kind === 'tool_begin'));
  assert.equal(queue.run.deliver('queued', true), 'queued');
  await queue.done;
  assert.equal(queue.log().some(m => m.method === 'session/cancel'), false);
  assert.equal(queue.log().filter(m => m.method === 'session/prompt')[1].params.prompt[0].text, 'queued');
  assert.equal(queue.events.filter(e => e.kind === 'turn_complete').length, 2);
});
test('ACP normalizer buffers chunks, flushes before tools, and drops cancelled text', () => {
  const turn = { text: '', thought: '', last: '', tools: new Map(), cancelSent: false }, base = { vendor: 'fake', name: 'h' };
  const update = u => F.normalizeAcpUpdate({ update: u }, turn, base);
  for (const [kind, text] of [['agent_message_chunk', 'answer'], ['agent_thought_chunk', 'thought']]) assert.deepEqual(update({ sessionUpdate: kind, content: { type: 'text', text } }), []);
  assert.deepEqual(update({ sessionUpdate: 'tool_call', toolCallId: '1', kind: 'execute', rawInput: { command: 'cmd' } }).map(e => e.kind), ['reasoning', 'assistant_text', 'tool_begin']);
  assert.equal(turn.last, 'answer');
  assert.deepEqual(update({ sessionUpdate: 'tool_call_update', toolCallId: '1', status: 'completed' }), [{ ...base, kind: 'tool_end', tool: 'execute', ok: true }]);
  turn.cancelSent = true;
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cancel' } });
  assert.deepEqual(F.flushAcpTurn(turn, base), []);
  for (const sessionUpdate of ['usage_update', 'session_info_update', 'available_commands_update', 'unknown']) assert.deepEqual(update({ sessionUpdate }), []);
});
test('ACP argv reuses adapter steps without session-id flags', () => {
  const vi = F.detectVendor(F.ADAPTERS.copilot, { versionText: '1.0.107' });
  const opts = { model: 'm', effort: 'high', context: 'default', resumeId: 'id' };
  assert.deepEqual(F.buildAcpCommand('copilot', opts, vi).args, ['--acp', '--allow-all-tools', '--model', 'm', '--reasoning-effort', 'high', '--context', 'default', '--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps']);
  assert.deepEqual(F.buildAcpCommand('copilot', { ...opts, sandbox: 'workspace-write' }, vi).args, ['--acp', '--allow-all-tools', '--model', 'm', '--reasoning-effort', 'high', '--context', 'default']);
});

test('ACP client ignores malformed frames and unrelated responses; counters are per client', async () => {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough();
  let written = '';
  child.stdin.on('data', data => { written += data; });
  const updates = [], closed = [];
  const client = F.acpClient(child, {
    onUpdate: u => updates.push(u),
    onRequest: method => { if (method === 'throws') throw new Error('unsupported'); },
    onClose: (...args) => closed.push(args),
  });
  const first = client.request('first', {}), second = client.request('second', {});
  child.stdout.write('\nnoise\nnull\n42\n"text"\n[]\n');
  for (const msg of [
    { id: 99, result: 'unknown' }, { id: null, result: 'null' }, { id: 1 },
    { method: 'ignored', params: {} }, { id: 'agent', method: 'throws', params: {} },
    { method: 'session/update', params: { update: { sessionUpdate: 'usage_update' } } },
    { id: 2, error: {} },
  ]) child.stdout.write(JSON.stringify(msg) + '\n');
  const rejected = assert.rejects(second, { message: 'acp error' });
  child.stdout.write('{"id":1,"result":{"ok":');
  child.stdout.write('true}}\n');
  assert.deepEqual(await first, { ok: true }); await rejected;
  assert.deepEqual(updates, [{ update: { sessionUpdate: 'usage_update' } }]);
  assert.deepEqual(written.trim().split('\n').map(JSON.parse), [
    { jsonrpc: '2.0', id: 1, method: 'first', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'second', params: {} },
    { jsonrpc: '2.0', id: 'agent', error: { code: -32601, message: 'Method not found' } },
  ]);
  child.stdin.emit('error', new Error('broken pipe'));
  const pending = [client.request('third', {}), client.request('fourth', {})];
  const failures = pending.map(p => assert.rejects(p, { message: 'agent exited' }));
  child.emit('close', 7, 'SIGTERM'); await Promise.all(failures);
  assert.deepEqual(closed, [[7, 'SIGTERM']]);
  await assert.rejects(client.request('late', {}), { message: 'agent exited' });
  client.notify('late', {});
  assert.equal(written.trim().split('\n').length, 5);
  const other = new EventEmitter(); other.stdin = new PassThrough(); other.stdout = new PassThrough();
  let message; other.stdin.on('data', data => { message = JSON.parse(data); });
  const otherClient = F.acpClient(other, {});
  const request = otherClient.request('new client', {});
  assert.equal(message.id, 1);
  other.stdout.write('{"id":1,"result":null}\n'); await request;
});

test('ACP event map covers terminal tool statuses, fallbacks and ignored updates', () => {
  const base = { vendor: 'fake', name: 'h' };
  const fresh = () => ({ text: '', thought: '', last: '', tools: new Map(), cancelSent: false });
  for (const status of ['completed', 'failed']) {
    const turn = fresh();
    const events = F.normalizeAcpUpdate({ update: {
      sessionUpdate: 'tool_call', toolCallId: 't', title: 'x'.repeat(130), status,
    } }, turn, base);
    assert.deepEqual(events, [
      { ...base, kind: 'tool_begin', tool: 'tool', text: 'x'.repeat(120) },
      { ...base, kind: 'tool_end', tool: 'tool', ok: status === 'completed' },
    ]);
    assert.equal(turn.tools.size, 0);
    assert.deepEqual(F.normalizeAcpUpdate({ update: {
      sessionUpdate: 'tool_call_update', toolCallId: 'missing', status,
    } }, turn, base), [{ ...base, kind: 'tool_end', tool: 'tool', ok: status === 'completed' }]);
  }
  const turn = fresh(), update = u => F.normalizeAcpUpdate({ update: u }, turn, base);
  assert.deepEqual(update({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'execute', rawInput: { command: 42 } }),
    [{ ...base, kind: 'tool_begin', tool: 'execute', text: '42' }]);
  assert.deepEqual(update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'in_progress' }), []);
  assert.equal(turn.tools.get('t'), 'execute');
  assert.deepEqual(update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'failed' }),
    [{ ...base, kind: 'tool_end', tool: 'execute', ok: false }]);
  assert.equal(turn.tools.size, 0);
  for (const sessionUpdate of ['agent_message_chunk', 'agent_thought_chunk'])
    assert.deepEqual(update({ sessionUpdate, content: { type: 'image', text: 'ignored' } }), []);
  assert.deepEqual(F.normalizeAcpUpdate(null, turn, base), []);
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first' } });
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' second' } });
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
  assert.deepEqual(F.flushAcpTurn(turn, base), [
    { ...base, kind: 'reasoning', text: 'thinking' }, { ...base, kind: 'assistant_text', text: 'first second' },
  ]);
  assert.equal(turn.last, 'first second');
  assert.equal(turn.text, ''); assert.equal(turn.thought, '');
  assert.deepEqual(F.flushAcpTurn(turn, base), []);
});

test('ACP fake cancels an active prompt when another arrives', async t => {
  const f = fixture(t), child = spawn(process.execPath, [fakePath], { env: f.env });
  t.after(() => child.kill());
  const updates = [], client = F.acpClient(child, { onUpdate: u => updates.push(u) });
  await client.request('initialize', {});
  const { sessionId } = await client.request('session/new', {});
  const slow = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'SLOW' }] });
  await waitFor(() => updates.some(u => u.update.sessionUpdate === 'tool_call'));
  const next = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'next' }] });
  assert.deepEqual(await slow, { stopReason: 'cancelled' });
  assert.equal((await next).stopReason, 'end_turn');
  assert.ok(updates.some(u => u.update.content?.text === 'Info: Operation cancelled by user'));
  child.stdin.end();
});

test('ACP stop cancels the turn, discards queued messages, then ends the child', async t => {
  const f = runner(t, 'SLOW');
  await waitFor(() => f.events.some(e => e.kind === 'tool_begin'));
  assert.equal(f.run.deliver('discard this', true), 'queued');
  const stopped = f.run.acpStop();
  assert.equal(f.run.acpStop(), stopped);
  assert.throws(() => f.run.deliver('too late', false), { message: 'ended' });
  await stopped;
  assert.equal((await f.done).code, 0);
  assert.equal(f.log().filter(m => m.method === 'session/prompt').length, 1);
  assert.equal(f.log().filter(m => m.method === 'session/cancel').length, 1);
  assert.equal(f.events.some(e => e.kind === 'turn_complete'), false);
  assert.equal(f.run.child.exitCode, 0);
});

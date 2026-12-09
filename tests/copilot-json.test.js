'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const U = '11111111-1111-4111-8111-111111111111';
const input = fs.readFileSync(path.join(__dirname, 'fixtures/copilot-1.0.107.jsonl'), 'utf8');
const base = { vendor: 'copilot', name: 'test' };

test('Copilot JSON maps progress, tools, final answer, usage and session exactly', () => {
  const p = F.copilotJsonParser(), ctx = { name: 'test', sessionId: null };
  assert.deepEqual(input.trim().split('\n').flatMap(line => p.line(line, ctx)), [
    { kind: 'tool_begin', ...base, tool: 'read', text: '{"path":"fleet"}' },
    { kind: 'tool_end', ...base, tool: 'read', ok: true },
    { kind: 'tool_begin', ...base, tool: 'shell', text: '{"command":"false"}' },
    { kind: 'tool_end', ...base, tool: 'shell', ok: false },
    { kind: 'assistant_text', ...base, model: 'example-model', text: 'OK' },
    { kind: 'session', ...base, sessionId: U },
    { kind: 'turn_complete', ...base, usage: { premiumRequests: 1, totalApiDurationMs: 4817 }, finalText: 'OK' },
  ]);
  assert.equal(ctx.sessionId, U);
});

test('Copilot JSON failures, garbage, fallback answer and parser isolation', () => {
  const p = F.copilotJsonParser(), fresh = F.copilotJsonParser(), ctx = { name: 'test', sessionId: U };
  const line = o => p.line(JSON.stringify(o), ctx);
  assert.deepEqual(p.line('  noise  ', ctx), [{ kind: 'log', ...base, text: 'noise' }]);
  for (const s of ['', 'null', 'true', '12', '[]', '"s"', '{"type":"unknown"}']) assert.deepEqual(p.line(s, ctx), []);
  assert.deepEqual(line({ type: 'result', exitCode: 0 }), [{ kind: 'turn_failed', ...base, text: 'copilot returned an empty answer' }]);
  line({ type: 'assistant.message', data: { content: 'last' } });
  assert.deepEqual(line({ type: 'result', exitCode: 0 }), [{ kind: 'turn_complete', ...base, usage: null, finalText: 'last' }]);
  line({ type: 'assistant.message', data: { content: 'final', phase: 'final_answer' } });
  line({ type: 'assistant.message', data: { content: 'later' } });
  assert.equal(line({ type: 'result', exitCode: 0 })[0].finalText, 'final');
  assert.deepEqual(line({ type: 'result', exitCode: 1 }), [{ kind: 'turn_failed', ...base, text: 'copilot exited 1' }]);
  assert.equal(fresh.line('{"type":"result","exitCode":0}', ctx)[0].text, 'copilot returned an empty answer');
});

test('runner announces chosen session before JSON progress and keeps final state', async t => {
  const a = { id: 'fake', bin: process.execPath, caps: { liveProgress: true }, testedVersions: { min: '1.0.0', max: '1.0.0' }, features: [],
    prompt: 'argv', head: () => ['-e', `process.stdout.write(${JSON.stringify(input)})`], steps: [],
    prepareRun: () => ({ sessionId: U }), parser: () => F.copilotJsonParser() };
  F.ADAPTERS.fake = a; F.primeVendorInfo('fake', null);
  t.after(() => { delete F.ADAPTERS.fake; });
  const events = [];
  const r = await new Promise(resolve => F.startSpawnChild('fake', 'T', 'test', {}, ev => events.push(ev), (code, state) => resolve({ code, state })));
  assert.equal(events[0].kind, 'session'); assert.equal(events[0].sessionId, U);
  assert.equal(events.filter(ev => ev.kind === 'session').length, 1);
  assert.deepEqual(r, { code: 0, state: { finalText: 'OK', turnOk: true, sessionId: U } });
});

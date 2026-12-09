'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const log = msg => { if (process.env.FAKE_ACP_LOG) fs.appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(msg) + '\n'); };
log({ argv: process.argv.slice(2), pid: process.pid });
let output = '', writing = false;
function write(msg) {
  const text = JSON.stringify(msg) + '\n';
  if (process.env.FAKE_ACP_SPLIT !== '1') return process.stdout.write(text);
  output += text;
  if (writing) return;
  writing = true;
  const next = () => {
    if (!output.length) { writing = false; return; }
    process.stdout.write(output[0]); output = output.slice(1); setImmediate(next);
  };
  setImmediate(next);
}
const result = (id, value) => write({ jsonrpc: '2.0', id, result: value });
const error = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });
let sessionId, turns = [], current = null;
const sessionDir = id => path.join(process.env.XDG_STATE_HOME || os.homedir(), '.copilot', 'session-state', id);
const update = value => write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: value } });
const chunk = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
function cancel() {
  if (!current) return;
  clearTimeout(current.timer);
  chunk('Info: Operation cancelled by user');
  result(current.id, { stopReason: 'cancelled' }); current = null;
}
function echo(active) {
  if (current !== active) return;
  chunk('ECHO:');
  const text = active.text.includes('RECALL') ? turns.slice(0, -1).join('|') : active.text;
  const half = Math.floor(text.length / 2);
  chunk(text.slice(0, half)); chunk(text.slice(half));
  update({ sessionUpdate: 'tool_call', toolCallId: 't2', kind: 'execute', title: 'echo', status: 'pending' });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' });
  update({ sessionUpdate: 'usage_update', used: 15, size: 272000 });
  result(active.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
  current = null;
}
if (process.env.FAKE_ACP_NOISE === '1') process.stdout.write('noise\n');
const replies = new Set();
readline.createInterface({ input: process.stdin }).on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  log(msg);
  if (!msg.method) {
    replies.add(msg.id);
    if (current?.permission && replies.has('p1') && replies.has('p2')) echo(current);
    return;
  }
  const p = msg.params || {};
  switch (msg.method) {
    case 'initialize':
      setTimeout(() => result(msg.id, { protocolVersion: +(process.env.FAKE_ACP_PROTO || 1), agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, list: {} } }, agentInfo: { name: 'Fake', version: '0.0.0' } }), +(process.env.FAKE_ACP_INIT_DELAY_MS || 0));
      break;
    case 'session/new':
      sessionId = crypto.randomUUID(); turns = [];
      fs.mkdirSync(sessionDir(sessionId), { recursive: true });
      fs.writeFileSync(path.join(sessionDir(sessionId), 'turns.json'), JSON.stringify(turns));
      update({ sessionUpdate: 'available_commands_update', availableCommands: [] });
      result(msg.id, { sessionId });
      break;
    case 'session/load':
      if (!fs.existsSync(sessionDir(p.sessionId))) return error(msg.id, -32002, 'session missing');
      sessionId = p.sessionId; turns = JSON.parse(fs.readFileSync(path.join(sessionDir(sessionId), 'turns.json'), 'utf8'));
      chunk('REPLAY'); result(msg.id, {});
      break;
    case 'session/prompt': {
      cancel();
      const text = p.prompt.map(x => x.text).join('');
      turns.push(text); fs.writeFileSync(path.join(sessionDir(sessionId), 'turns.json'), JSON.stringify(turns));
      const active = current = { id: msg.id, text };
      if (text.includes('CRASH')) return process.exit(7);
      if (text.includes('FAIL')) { error(msg.id, -32603, 'boom'); current = null; return; }
      if (text.includes('PERMISSION')) {
        active.permission = true; replies.clear();
        write({ jsonrpc: '2.0', id: 'p1', method: 'session/request_permission', params: { sessionId, options: [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'ok', kind: 'allow_once' }] } });
        write({ jsonrpc: '2.0', id: 'p2', method: 'fs/read_text_file', params: {} });
      } else if (text.includes('SLOW')) {
        update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', status: 'pending', rawInput: { command: 'sleep' } });
        active.timer = setTimeout(() => echo(active), +(process.env.FAKE_ACP_SLOW_MS || 10000));
      } else echo(active);
      break;
    }
    case 'session/cancel': cancel(); break;
    default: if (Object.hasOwn(msg, 'id')) error(msg.id, -32601, 'Method not found');
  }
}).on('close', () => process.exit(0));

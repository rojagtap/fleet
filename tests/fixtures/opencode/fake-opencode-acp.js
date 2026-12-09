'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const env = process.env;
const transcript = fs.readFileSync(path.join(__dirname, 'acp-transcript.jsonl'), 'utf8').trim().split('\n')
  .filter(line => line.startsWith('<< ')).map(line => JSON.parse(line.slice(3)));
const reply = id => transcript.find(m => m.id === id);
const updates = kind => transcript.filter(m => m.params?.update?.sessionUpdate === kind).map(m => m.params.update);
const log = msg => fs.appendFileSync(env.FAKE_ACP_LOG, JSON.stringify(msg) + '\n');
log({ argv: process.argv.slice(2), env: { PWD: env.PWD, OPENCODE_CONFIG_CONTENT: env.OPENCODE_CONFIG_CONTENT, FLEET_OPENCODE_OWNED: env.FLEET_OPENCODE_OWNED } });
const write = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const result = (id, value) => write({ id, result: value });
const error = (id, message) => write({ id, error: { code: -32602, message } });
let sessionId = reply(2).result.sessionId, model, active, count = 0;
function options() {
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
  const offered = structuredClone(reply(2).result.configOptions);
  offered.find(o => o.id === 'model').options = offered.find(o => o.id === 'model').options.slice(0, 3);
  if (!env.FAKE_MISSING_AGENT) for (const [value, agent] of Object.entries(config.agents || {})) {
    if (agent.mode === 'primary' && !agent.hidden) offered.find(o => o.id === 'mode').options.push({ value, name: value });
  }
  if ((env.FAKE_VARIANT_MODELS || 'example/model-a').split(',').includes(model))
    offered.splice(1, 0, structuredClone(reply(3).result.configOptions.find(o => o.id === 'effort')));
  return offered;
}
const update = value => write({ method: 'session/update', params: { sessionId, update: value } });
function complete() {
  if (!active) return;
  clearTimeout(active.timer);
  const index = count++ ? 1 : 0;
  update(updates('agent_message_chunk')[index]);
  update(updates('usage_update')[index ? 2 : 0]);
  result(active.id, reply(index ? 7 : 5).result);
  active = null;
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line), p = msg.params || {};
  log(msg);
  if (!msg.method) { if (msg.id === 'permission') complete(); return; }
  switch (msg.method) {
    case 'initialize': return result(msg.id, reply(1).result);
    case 'session/new': return result(msg.id, { sessionId, configOptions: options() });
    case 'session/load':
      if (env.FAKE_STORED_CWD && p.cwd !== env.FAKE_STORED_CWD) return error(msg.id, 'cwd mismatch');
      sessionId = p.sessionId;
      return result(msg.id, { configOptions: options() });
    case 'session/set_config_option': {
      if (env.FAKE_CONFIG_ERROR) return error(msg.id, 'configuration rejected');
      const opt = options().find(o => o.id === p.configId);
      if (!opt || !opt.options.some(o => o.value === p.value)) return error(msg.id, 'unknown option or value');
      if (p.configId === 'model') model = p.value;
      return result(msg.id, { configOptions: options() });
    }
    case 'session/set_model': return write({ id: msg.id, error: reply(4).error });
    case 'session/prompt': {
      active = { id: msg.id };
      const text = p.prompt.map(o => o.text).join('');
      if (text.includes('PERMISSION')) return write({ id: 'permission', method: 'session/request_permission', params: {
        sessionId, options: ['allow_once', 'allow_always', 'reject_once'].map(kind => ({ kind, optionId: kind })),
      } });
      if (text.includes('SLEEP')) {
        update(updates('tool_call')[0]);
        active.timer = setTimeout(complete, Number(env.FAKE_SLEEP_MS || 10000));
        return;
      }
      return complete();
    }
    case 'session/cancel':
      if (!active) return;
      clearTimeout(active.timer);
      count++;
      update(updates('tool_call_update').find(o => o.status === 'failed'));
      update(updates('usage_update')[1]);
      result(active.id, reply(6).result); active = null; return;
    default: return error(msg.id, 'unknown method');
  }
}).on('close', () => process.exit(0));

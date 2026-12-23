'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const F = require('../fleet');

test('installed instructions name every spawnable vendor and only the messageable ones', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-hooks-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), OPENCODE_CONFIG_DIR: path.join(home, 'opencode'), FLEET_DATA_DIR: path.join(home, 'fleet') };
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'fleet'), 'install-hooks', '--bin', 'fleet'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const vendors = Object.keys(F.ADAPTERS), live = vendors.filter(v => F.ADAPTERS[v].deliver);
  assert.ok(live.length < vendors.length);
  for (const file of ['.claude/CLAUDE.md', '.codex/AGENTS.md', 'opencode/AGENTS.md']) {
    const text = fs.readFileSync(path.join(home, file), 'utf8');
    assert.ok(text.includes(`fleet spawn <${vendors.join('|')}> `), file);
    assert.ok(text.includes(`messages open sessions of: ${live.join(', ')}.`), file);
  }
});

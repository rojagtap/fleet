'use strict';
// Optional export check: FLEET_DENYLIST names a file outside the repo, one forbidden string per line.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

test('exported files contain no denylisted strings', t => {
  const list = process.env.FLEET_DENYLIST;
  if (!list) return t.skip('FLEET_DENYLIST is unset');
  const denied = fs.readFileSync(list, 'utf8').split('\n').map(s => s.trim()).filter(Boolean);
  // In a checkout, tracked files are what gets exported; a copy without git (an archive) is checked whole.
  let files;
  try { files = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); }
  catch { files = fs.readdirSync(ROOT, { recursive: true }).filter(f => !f.split(path.sep).includes('node_modules')); }
  const hits = [];
  for (const file of files) {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const data = fs.readFileSync(full);
    for (const term of denied) if (data.includes(term)) hits.push(`${file}: ${term}`);
  }
  assert.deepEqual(hits, [], 'forbidden strings found:\n' + hits.join('\n'));
});

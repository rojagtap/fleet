'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { render, plain } = require('../ui');
test('render does not expose tokens or terminal controls from records', () => {
  const output = render({ sessions: [{ name: '\x1b[2Jpeer', vendor: 'codex', live: null, claudeToken: 'must-not-appear' }], runs: [] });
  assert.ok(!output.includes('\x1b'));
  assert.ok(!output.includes('must-not-appear'));
  assert.ok(output.includes('known'));
});
test('empty and narrow dashboards remain within terminal width', () => {
  const output = render({ sessions: [], runs: [] }, { width: 24, height: 15 });
  assert.ok(output.trim().length);
  assert.ok(output.split('\n').every(line => line.length <= 24));
});
test('runs show resumability and the appropriate command', () => {
  const output = render({ sessions: [], runs: [{ name: 'review', status: 'failed', resumable: true }] }, { tab: 'runs' });
  assert.ok(output.includes('fleet resume "review"'));
});
test('control characters are stripped from names', () => {
  assert.equal(plain('\x1b\x07hello\n'), '  hello ');
});

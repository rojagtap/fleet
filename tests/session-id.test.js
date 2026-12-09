'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../fleet');
const UUID = 'abcdef12-3456-4789-abcd-0123456789ab';
const CUSTOM_ID = 'task_sharedtimestamp_RandomTail';
const INVALID_IDS = ['', null, undefined, 42, {}, '../session', 'garbage'];

function adapter(t, overrides = {}) {
  const a = { deleteSession: () => true, sessionExists: () => true, ...overrides };
  F.ADAPTERS.fake = a;
  t.after(() => { delete F.ADAPTERS.fake; });
  return a;
}

test('session ids default to UUIDs for existing and uncustomized adapters', t => {
  const deleted = [], checked = [];
  adapter(t, {
    deleteSession: id => { deleted.push(id); return true; },
    sessionExists: id => { checked.push(id); return id === UUID; },
  });
  for (const vendor of ['claude', 'codex', 'copilot', 'fake']) {
    assert.equal(F.validSessionId(vendor, UUID), true);
    assert.equal(F.validSessionId(vendor, UUID.toUpperCase()), true);
    for (const id of [...INVALID_IDS, CUSTOM_ID]) assert.equal(F.validSessionId(vendor, id), false);
  }
  for (const id of [...INVALID_IDS, CUSTOM_ID]) {
    assert.equal(F.deleteVendorSession('fake', id), false);
    assert.equal(F.sessionMissing('fake', id), true);
  }
  assert.deepEqual(deleted, []);
  assert.deepEqual(checked, []);
  assert.equal(F.deleteVendorSession('fake', UUID), true);
  assert.equal(F.sessionMissing('fake', UUID), false);
  assert.equal(F.sessionMissing('fake', UUID.toUpperCase()), true);
  assert.deepEqual(deleted, [UUID]);
  assert.deepEqual(checked, [UUID, UUID.toUpperCase()]);
  assert.equal(F.validSessionId('unknown', UUID), false);
  assert.equal(F.deleteVendorSession('unknown', UUID), false);
  assert.equal(F.sessionMissing('unknown', UUID), false);
});

test('custom session-id patterns govern deletion and existence checks', t => {
  const deleted = [], checked = [];
  adapter(t, {
    sessionIdPattern: /^task_[A-Za-z_]+$/,
    deleteSession: id => { deleted.push(id); return id === CUSTOM_ID; },
    sessionExists: id => { checked.push(id); return id === CUSTOM_ID; },
  });
  assert.equal(F.validSessionId('fake', CUSTOM_ID), true);
  for (const id of [...INVALID_IDS, UUID]) {
    assert.equal(F.validSessionId('fake', id), false);
    assert.equal(F.deleteVendorSession('fake', id), false);
    assert.equal(F.sessionMissing('fake', id), true);
  }
  assert.deepEqual(deleted, []);
  assert.deepEqual(checked, []);
  assert.equal(F.deleteVendorSession('fake', CUSTOM_ID), true);
  assert.equal(F.sessionMissing('fake', CUSTOM_ID), false);
  assert.equal(F.deleteVendorSession('fake', 'task_missing'), false);
  assert.equal(F.sessionMissing('fake', 'task_missing'), true);
  assert.deepEqual(deleted, [CUSTOM_ID, 'task_missing']);
  assert.deepEqual(checked, [CUSTOM_ID, 'task_missing']);
});

test('short session ids preserve the default prefix and accept adapter overrides', t => {
  for (const vendor of ['claude', 'codex', 'copilot', 'unknown']) {
    assert.equal(F.shortIdOf(vendor, UUID, 6), 'abcdef');
    assert.equal(F.shortIdOf(vendor, UUID, 8), 'abcdef12');
    assert.equal(F.shortIdOf(vendor, null, 8), '');
    assert.equal(F.shortIdOf(vendor, 'a-b_c.d!', 8), 'abcd');
  }
  const calls = [];
  adapter(t, { shortId: (id, n) => { calls.push([id, n]); return id.slice(-n); } });
  assert.equal(F.shortIdOf('fake', CUSTOM_ID, 6), 'omTail');
  assert.equal(F.shortIdOf('fake', CUSTOM_ID, 8), 'ndomTail');
  assert.deepEqual(calls, [[CUSTOM_ID, 6], [CUSTOM_ID, 8]]);
});

test('unique names use adapter short ids only after ordinary suffixes are exhausted', t => {
  adapter(t, { shortId: (id, n) => id.slice(-n) });
  assert.equal(F.uniqueNameFor({}, 'work', CUSTOM_ID, 'fake'), 'work');
  assert.equal(F.uniqueNameFor({ saved: { sessionId: CUSTOM_ID } }, 'work', CUSTOM_ID, 'fake'), 'saved');
  assert.equal(F.uniqueNameFor({ work: {} }, 'work', CUSTOM_ID, 'fake'), 'work-2');
  const full = { work: {} };
  for (let i = 2; i < 1000; i++) full[`work-${i}`] = {};
  assert.equal(F.uniqueNameFor(full, 'work', UUID, 'claude'), 'work-abcdef');
  assert.equal(F.uniqueNameFor(full, 'work', UUID), 'work-abcdef');
  assert.equal(F.uniqueNameFor(full, 'work', CUSTOM_ID, 'fake'), 'work-omTail');
});

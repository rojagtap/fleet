'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
delete process.env.FLEET_FEATURES;
const F = require('../fleet');
const A = F.ADAPTERS;
const help = version => fs.readFileSync(path.join(__dirname, 'fixtures', `copilot-help-${version}.txt`), 'utf8');
const modern = { versionText: 'GitHub Copilot CLI 1.0.107.', helpText: help('1.0.107') };

test('version parsing and comparison tolerate vendor formats', () => {
  for (const [input, version] of [['2.1.311 (Claude Code)', '2.1.311'], ['codex-cli 0.166.0', '0.166.0'], [modern.versionText, '1.0.107'], ['0.0.369\nCommit: 83653a1', '0.0.369'], ['1.0', '1.0.0'], ['', null]]) assert.equal(F.parseVersion(input), version);
  for (const [a, b, sign] of [['1.0.0', '1.0.0', 0], ['0.166.0', '0.150.0', 1], ['1.0.9', '1.0.10', -1], ['1.9.9', '2.0.0', -1], ['1.1.0', '1.0.107', 1]]) assert.equal(F.cmpVersion(a, b), sign);
});

test('overrides parse, classify and beat probes, even for missing CLIs', t => {
  const ov = F.parseFeatureOverrides(' copilot.context=on, x=maybe ,=off');
  assert.deepEqual(ov, { map: { 'copilot.context': true }, ignored: ['x=maybe', '=off'] });
  const vi = F.detectVendor(A.copilot, modern, F.parseFeatureOverrides('copilot.json-stream=off,unknown.x=on'));
  assert.equal(vi.on('copilot.json-stream'), false);
  assert.equal(vi.features['copilot.json-stream'].source, 'override');
  assert.deepEqual(vi.overrides, { applied: ['copilot.json-stream'], ignored: ['unknown.x'] });
  assert.equal(F.detectVendor(A.copilot, null, ov).on('copilot.context'), true);
  process.env.FLEET_FEATURES = 'claude.effort=off';
  t.after(() => { delete process.env.FLEET_FEATURES; F.primeVendorInfo('claude', null); });
  F.primeVendorInfo('claude', null);
  assert.equal(F.capsOf('claude').effort, false);
  assert.deepEqual(F.paramRefusal('claude', 'effort'), { head: '--effort is disabled for claude by FLEET_FEATURES (claude.effort=off).', hint: '  Remove that entry, or drop --effort.' });
});

test('probes determine Copilot features, independent of the version', () => {
  const old = F.detectVendor(A.copilot, { versionText: '0.0.369\nCommit: 83653a1', helpText: help('0.0.369') });
  assert.equal(old.status, 'ok');
  for (const f of Object.values(old.features)) { assert.equal(f.enabled, false); assert.equal(f.source, 'probe'); }
  const vi = F.detectVendor(A.copilot, modern);
  assert.equal(vi.status, 'ok');
  for (const f of Object.values(vi.features)) { assert.equal(f.enabled, true); assert.equal(f.source, 'probe'); }
  F.primeVendorInfo('copilot', modern);
  for (const k of ['effort', 'context', 'liveProgress']) assert.equal(F.capsOf('copilot')[k], true);
  const newer = { ...modern, versionText: 'GitHub Copilot CLI 1.1.0.' };
  const newerVi = F.detectVendor(A.copilot, newer);
  assert.equal(newerVi.status, 'newer-than-tested');
  for (const f of Object.values(newerVi.features)) { assert.equal(f.enabled, true); assert.equal(f.source, 'probe'); }
  F.primeVendorInfo('copilot', { ...newer, helpText: modern.helpText.replace(/^.*--reasoning-effort.*\n/m, '') });
  assert.equal(F.capsOf('copilot').effort, false);
  assert.match(F.paramRefusal('copilot', 'effort').head, /whose --help does not list it.*FLEET_FEATURES=copilot.reasoning-effort=on/);
});

test('registry declares all twenty-three baseline features', () => {
  assert.deepEqual(Object.values(A).flatMap(a => a.features.map(f => f.id)), [
    'claude.stream-json', 'claude.effort', 'claude.session-id', 'claude.no-session-persistence', 'claude.auto-mode',
    'codex.exec-json', 'codex.ephemeral', 'codex.resume', 'codex.reasoning-effort', 'codex.approve-for-me',
    'copilot.json-stream', 'copilot.session-id', 'copilot.reasoning-effort', 'copilot.context', 'copilot.acp',
    'opencode.run-json', 'opencode.standalone', 'opencode.session-create', 'opencode.model-variant', 'opencode.archived', 'opencode.auto', 'opencode.acp', 'opencode.live',
  ]);
});

test('feature resolution orders overrides, available help and semver fallback', () => {
  for (const [versionText, enabled] of [['0.0.369', false], ['1.0.107', true], ['1.1.0', true]]) {
    for (const helpText of [undefined, null]) {
      const v = F.detectVendor(A.copilot, { versionText, helpText });
      for (const f of Object.values(v.features)) {
        assert.equal(f.enabled, enabled); assert.equal(f.source, 'version');
      }
    }
  }
  const oldWithNewHelp = F.detectVendor(A.copilot, { versionText: '0.0.369', helpText: modern.helpText });
  const newWithOldHelp = F.detectVendor(A.copilot, { versionText: '1.1.0', helpText: help('0.0.369') });
  const newWithEmptyHelp = F.detectVendor(A.copilot, { versionText: '1.1.0', helpText: '' });
  for (const f of A.copilot.features) {
    assert.deepEqual(oldWithNewHelp.features[f.id], { enabled: true, source: 'probe', since: f.since, verified: f.verified });
    assert.equal(newWithOldHelp.features[f.id].enabled, false);
    assert.equal(newWithEmptyHelp.features[f.id].source, 'probe');
    assert.equal(newWithEmptyHelp.features[f.id].enabled, false);
  }
  const forcedOn = F.detectVendor(A.copilot, { versionText: '0.0.369', helpText: help('0.0.369') },
    F.parseFeatureOverrides('copilot.reasoning-effort=on'));
  assert.equal(forcedOn.on('copilot.reasoning-effort'), true);
  assert.equal(forcedOn.features['copilot.reasoning-effort'].source, 'override');
});

test('gated refusals pin all four call-out heads and hints', t => {
  t.after(() => { delete process.env.FLEET_FEATURES; F.primeVendorInfo('copilot', null); });
  const cases = [
    ['copilot.reasoning-effort=off', modern,
      '--effort is disabled for copilot by FLEET_FEATURES (copilot.reasoning-effort=off).',
      '  Remove that entry, or drop --effort.'],
    ['', null,
      '--effort needs copilot >= 1.0.107 (copilot not found on PATH).',
      '  Install copilot, or drop --effort.'],
    ['', { versionText: '0.0.369\nCommit: 83653a1', helpText: help('0.0.369') },
      '--effort needs copilot >= 1.0.107 (installed: 0.0.369). Update with: copilot update',
      '  Or drop --effort.'],
    ['', { versionText: 'GitHub Copilot CLI 1.1.0.', helpText: help('0.0.369') },
      '--effort needs copilot >= 1.0.107 (installed: 1.1.0, whose --help does not list it). If it does work, force it with: FLEET_FEATURES=copilot.reasoning-effort=on',
      '  Or drop --effort.'],
  ];
  for (const [overrides, probe, head, hint] of cases) {
    process.env.FLEET_FEATURES = overrides;
    F.primeVendorInfo('copilot', probe);
    assert.deepEqual(F.paramRefusal('copilot', 'effort'), { head, hint });
  }
});

test('missing, unparsable and version-only fallback stay honest', () => {
  for (const a of Object.values(A)) {
    const vi = F.detectVendor(a, null);
    assert.equal(vi.status, 'missing'); assert.equal(vi.version, null); assert.equal(vi.on('unknown'), false);
    for (const f of Object.values(vi.features)) { assert.equal(f.source, 'missing'); assert.equal(f.enabled, F.cmpVersion(a.testedVersions.min, f.since) >= 0); }
  }
  assert.equal(F.detectVendor(A.copilot, { versionText: 'unknown' }).status, 'unrecognized-version');
  assert.equal(F.detectVendor(A.copilot, { versionText: 'unknown' }).on('copilot.context'), true);
  F.primeVendorInfo('codex', { versionText: 'codex-cli 0.150.0' });
  assert.equal(F.vendorInfo('codex').status, 'older-than-tested');
  assert.equal(F.capsOf('codex').effort, false);
  assert.equal(F.paramRefusal('codex', 'effort').head, '--effort needs codex >= 0.166.0 (installed: 0.150.0). Update with: npm i -g @openai/codex@latest');
});

test('untested warning prints once per vendor, and tested versions are silent', t => {
  let stderr = '';
  t.mock.method(process.stderr, 'write', s => { stderr += s; return true; });
  F.primeVendorInfo('copilot', modern); F.warnUntested('copilot'); assert.equal(stderr, '');
  F.primeVendorInfo('copilot', { ...modern, versionText: 'GitHub Copilot CLI 1.1.0.' });
  F.warnUntested('copilot'); F.warnUntested('copilot');
  assert.equal(stderr, 'fleet: copilot 1.1.0 is newer than fleet has tested (1.0.107); if something breaks, see fleet doctor / FLEET_FEATURES\n');
});

test('vendor detection caches stdout/stderr, nonzero help, missing errors and override probe suppression', t => {
  const cp = require('node:child_process');
  const calls = [];
  const mock = t.mock.method(cp, 'spawnSync', (bin, args, opts) => {
    calls.push({ bin, args, opts });
    if (bin === 'claude') return { error: new Error('missing') };
    if (bin === 'codex') throw new Error('spawn error');
    return args[0] === '--version'
      ? { status: 0, stdout: '', stderr: 'GitHub Copilot CLI 1.0.107.' }
      : { status: 1, stdout: '--session-id', stderr: '--output-format --reasoning-effort --context' };
  });
  delete require.cache[require.resolve('../fleet')];
  const fresh = require('../fleet');
  mock.mock.restore(); // fresh captures the mock; it cannot launch any installed CLI.
  t.after(() => { delete process.env.FLEET_FEATURES; delete require.cache[require.resolve('../fleet')]; });
  const info = fresh.vendorInfo('copilot');
  assert.equal(info.version, '1.0.107'); assert.equal(info.on('copilot.context'), true);
  assert.equal(fresh.vendorInfo('copilot'), info); assert.equal(calls.length, 2);
  assert.equal(calls[0].opts.timeout, 5000);
  assert.equal(calls[0].opts.env.COPILOT_AUTO_UPDATE, 'false');
  assert.equal(fresh.vendorInfo('claude').status, 'missing');
  assert.equal(fresh.vendorInfo('codex').status, 'missing');
  process.env.FLEET_FEATURES = 'copilot.json-stream=on,copilot.session-id=on,copilot.reasoning-effort=off,copilot.context=on,copilot.acp=off';
  delete require.cache[require.resolve('../fleet')];
  const again = t.mock.method(cp, 'spawnSync', (bin, args) => {
    assert.deepEqual(args, ['--version']); return { status: 0, stdout: '1.0.107', stderr: '' };
  });
  const overridden = require('../fleet'); again.mock.restore();
  assert.equal(overridden.vendorInfo('copilot').on('copilot.reasoning-effort'), false);
});

test('vendor detection preserves timed-out output and keeps other spawn errors missing', t => {
  const cp = require('node:child_process');
  t.after(() => { delete require.cache[require.resolve('../fleet')]; });
  for (const [code, stdout, stderr, status, version, enabled] of [
    ['ETIMEDOUT', undefined, undefined, 'unrecognized-version', null, true],
    ['ETIMEDOUT', 'GitHub Copilot CLI ', '1.0.107.', 'ok', '1.0.107', true],
    ['ETIMEDOUT', '', '0.0.369', 'ok', '0.0.369', false],
    ['ENOENT', '1.0.107', '', 'missing', null, false],
    ['EACCES', '1.0.107', '', 'missing', null, false],
  ]) {
    const calls = [];
    const mock = t.mock.method(cp, 'spawnSync', (bin, args) => {
      assert.equal(bin, 'copilot'); calls.push(args);
      return args[0] === '--version'
        ? { error: { code }, stdout, stderr }
        : { error: { code: 'ENOENT' } };
    });
    delete require.cache[require.resolve('../fleet')];
    const fresh = require('../fleet'); mock.mock.restore();
    const info = fresh.vendorInfo('copilot');
    assert.equal(info.status, status); assert.equal(info.version, version);
    assert.equal(info.rawVersion, code === 'ETIMEDOUT' ? String(stdout || '') + String(stderr || '') : null);
    for (const f of Object.values(info.features)) {
      assert.equal(f.enabled, enabled); assert.equal(f.source, code === 'ETIMEDOUT' ? 'version' : 'missing');
    }
    assert.deepEqual(calls, code === 'ETIMEDOUT' ? [['--version'], ['--help']] : [['--version']]);
  }
});

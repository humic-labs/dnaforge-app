import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareHostedIconServices, verifyLegacyIconLookup } from './prepare-macos-hosted-icon-services.mjs';

const hosted = { GITHUB_ACTIONS: 'true', DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT: 'github-hosted' };

test('local and self-hosted machines are refused before any native command', () => {
  for (const env of [{}, { ...hosted, GITHUB_ACTIONS: 'false' }, { ...hosted, DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT: 'self-hosted' }]) {
    assert.throws(() => prepareHostedIconServices({ env, platform: 'darwin', arch: 'x64', run: () => assert.fail('A local machine was touched') }));
  }
});

test('other hosted platforms and Mac versions retain their service state', () => {
  for (const [platform, arch] of [['darwin', 'arm64'], ['linux', 'x64']]) {
    assert.equal(prepareHostedIconServices({ env: hosted, platform, arch, run: () => assert.fail('An unrelated platform was touched') }).applied, false);
  }
  assert.equal(prepareHostedIconServices({ env: hosted, platform: 'darwin', arch: 'x64', run: (command) => {
    assert.equal(command, '/usr/bin/sw_vers');
    return { status: 0, stdout: '15.7\n' };
  } }).applied, false);
});

function prepareWith({ remainsLoaded = false, disabled = true } = {}) {
  const calls = [];
  let inspected = false;
  const result = prepareHostedIconServices({ env: hosted, platform: 'darwin', arch: 'x64', uid: 501, run: (command, args) => {
    calls.push([command, ...args]);
    if (command === '/usr/bin/sw_vers') return { status: 0, stdout: '26.6.1\n' };
    if (args[0] === 'print-disabled') return { status: 0, stdout: `"com.apple.iconservices.iconservicesagent" => ${disabled}` };
    if (args[0] === 'print') {
      if (!inspected || remainsLoaded) {
        inspected = true;
        return { status: 0, stdout: 'successive crashes = 17' };
      }
      return { status: 113, stderr: 'Could not find service "com.apple.iconservices.iconservicesagent"' };
    }
    return { status: 0, stdout: '', stderr: '' };
  } });
  return { result, calls };
}

test('only the named icon agent in the disposable login session is disabled and removed', () => {
  const { result, calls } = prepareWith();
  assert.equal(result.applied, true);
  assert.equal(result.previouslyLoaded, true);
  assert.deepEqual(calls.filter((call) => ['disable', 'bootout'].includes(call[1])), [
    ['/bin/launchctl', 'disable', 'gui/501/com.apple.iconservices.iconservicesagent'],
    ['/bin/launchctl', 'bootout', 'gui/501/com.apple.iconservices.iconservicesagent'],
  ]);
});

test('an incomplete service change fails instead of claiming usable native infrastructure', () => {
  assert.throws(() => prepareWith({ remainsLoaded: true }), /remains registered/u);
  assert.throws(() => prepareWith({ disabled: false }));
});

test('recognizes the macOS 26 disabled state and refuses its enabled state', () => {
  assert.equal(prepareWith({ disabled: 'disabled' }).result.applied, true);
  assert.throws(() => prepareWith({ disabled: 'enabled' }));
});

test('the bounded legacy lookup uses the system Objective-C bridge without a compiler', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dnaforge-icon-probe-'));
  try {
    const calls = [];
    const result = verifyLegacyIconLookup(directory, { run: (command, args, options) => {
      calls.push(command);
      assert.equal(command, '/usr/bin/osascript');
      assert.deepEqual(args.slice(0, 2), ['-l', 'JavaScript']);
      assert.equal(options.timeout, 20000);
      const source = readFileSync(args[2], 'utf8');
      assert.match(source, /NSWorkspace\.sharedWorkspace\.iconForFile/u);
      assert.match(source, /TIFFRepresentation\.length/u);
      return { status: 0, stdout: 'legacy_icon_ready bytes=42\n' };
    } });
    assert.equal(result, 'legacy_icon_ready bytes=42');
    assert.equal(calls.length, 1);
    for (const failed of [
      { status: null, error: new Error('ETIMEDOUT') },
      { status: 1, stderr: 'native lookup failed' },
      { status: 0, stdout: 'legacy_icon_ready bytes=0' },
    ]) {
      let attempts = 0;
      assert.throws(() => verifyLegacyIconLookup(directory, { run: () => { attempts += 1; return failed; } }), /Legacy icon lookup remains unavailable/u);
      assert.equal(attempts, 3);
    }
    const outcomes = [{ status: null, error: new Error('spawnSync /usr/bin/osascript ETIMEDOUT') }, { status: 0, stdout: 'legacy_icon_ready bytes=7\n' }];
    assert.equal(verifyLegacyIconLookup(directory, { run: () => outcomes.shift() }), 'legacy_icon_ready bytes=7');
    assert.equal(outcomes.length, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

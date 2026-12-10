import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { currentStable } from './desktop-native-release.mjs';
import { releaseChannel, requirePlaywrightPass } from './desktop-qualify.mjs';

function windowsArtifact(root, version, { tamper = false } = {}) {
  const dir = join(root, 'candidate');
  mkdirSync(dir, { recursive: true });
  const files = [
    `DNAForge-Setup-${version}.exe`,
    `DNAForge-Setup-${version}.exe.blockmap`,
    'latest.yml',
  ];
  const lines = files.map((name) => {
    writeFileSync(join(dir, name), `bytes of ${name}`);
    return `${createHash('sha256').update(`bytes of ${name}`).digest('hex')}  ${name}`;
  });
  writeFileSync(join(dir, 'SHA256SUMS-windows-x64'), `${lines.join('\n')}\n`);
  if (tamper) writeFileSync(join(dir, files[0]), 'replaced');
  return dir;
}

function prepareWindows(root, dir, version) {
  const githubEnv = join(root, 'github-env');
  writeFileSync(githubEnv, '');
  const result = spawnSync(
    process.execPath,
    ['scripts/release/desktop-qualify.mjs', 'prepare-windows', dir],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VERSION: version,
        RUNNER_TEMP: root,
        GITHUB_ENV: githubEnv,
        GITHUB_SHA: 'a'.repeat(40),
        GITHUB_RUN_ID: '7',
        GITHUB_RUN_ATTEMPT: '1',
      },
    }
  );
  return { ...result, githubEnv: readFileSync(githubEnv, 'utf8') };
}

test('a Windows installer is handed on only after it matches its SHA256SUMS', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-qualify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = windowsArtifact(root, '1.2.3-rc.4');
  const result = prepareWindows(root, dir, '1.2.3-rc.4');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.githubEnv, `INSTALLER=${join(dir, 'DNAForge-Setup-1.2.3-rc.4.exe')}\n`);
  const identity = JSON.parse(
    readFileSync(join(root, 'evidence', 'artifact-identity.json'), 'utf8')
  );
  assert.equal(identity.installer, 'DNAForge-Setup-1.2.3-rc.4.exe');
  assert.equal(identity.sourceSha, 'a'.repeat(40));
  assert.equal(
    identity.installerSha256,
    createHash('sha256').update('bytes of DNAForge-Setup-1.2.3-rc.4.exe').digest('hex')
  );

  const tampered = mkdtempSync(join(tmpdir(), 'desktop-qualify-'));
  t.after(() => rmSync(tampered, { recursive: true, force: true }));
  const refused = prepareWindows(
    tampered,
    windowsArtifact(tampered, '1.2.3', { tamper: true }),
    '1.2.3'
  );
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /does not match SHA256SUMS-windows-x64/);
  assert.equal(refused.githubEnv, '');
});

test('qualification accepts only customer and dry-run versions and names their channel', () => {
  assert.equal(releaseChannel('1.2.3'), 'prod');
  assert.equal(releaseChannel('1.2.3-rc.4'), 'closed_beta');
  for (const version of ['1.2.3-beta.1', 'v1.2.3', '0.0.0-rc', ''])
    assert.throws(() => releaseChannel(version), /X\.Y\.Z/);
});

test('a Playwright report qualifies only when every selected test ran and passed', () => {
  const stats = (values) => ({
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0, ...values },
  });
  assert.equal(requirePlaywrightPass(stats({})), 1);
  assert.throws(() => requirePlaywrightPass(stats({ expected: 0, skipped: 1 })), /skipped 1/);
  assert.throws(() => requirePlaywrightPass(stats({ expected: 0 })), /0 tests; 1 required/);
  assert.throws(() => requirePlaywrightPass(stats({ unexpected: 1 })), /1 failed/);
  assert.throws(() => requirePlaywrightPass(stats({ flaky: 1 })), /1 flaky/);
  assert.throws(() => requirePlaywrightPass({}), /no stats/);
});

test('the install-over predecessor is the current Stable both reads agree on', async () => {
  const sha512 = Buffer.alloc(64, 7).toString('base64');
  const feed = (version) =>
    `version: ${version}\nfiles:\n  - url: DNAForge-${version}-arm64-mac.zip\n    sha512: ${sha512}\n    size: 10\npath: DNAForge-${version}-arm64-mac.zip\nsha512: ${sha512}\n`;
  const reader = (first, second = first) => ({
    readPublic: async (key, { fresh = false } = {}) => {
      assert.equal(key, 'humic/updates/stable/arm64/latest-mac.yml');
      return fresh ? second : first;
    },
  });
  assert.equal(
    (await currentStable(reader(feed('1.2.2')), 'macos-arm64', '1.2.3-rc.1')).version,
    '1.2.2'
  );
  await assert.rejects(
    currentStable(reader(feed('1.2.2'), feed('1.2.1')), 'macos-arm64', '1.2.3'),
    /stale/
  );
  await assert.rejects(currentStable(reader(feed('1.2.3')), 'macos-arm64', '1.2.3'), /not newer/);
  await assert.rejects(currentStable(reader(null), 'macos-arm64', '1.2.3'), /missing/);
});

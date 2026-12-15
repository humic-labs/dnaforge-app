import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const verifier = resolve('scripts/release/verify-windows-installer-cache-baseline.mjs');

function makeBaseline() {
  const root = mkdtempSync(join(tmpdir(), 'dna2478-updater-cache-'));
  const cacheDirectory = join(root, 'desktop-updater');
  const expectedInstaller = join(root, 'DNAForge-Setup-0.8.0.exe');
  mkdirSync(cacheDirectory);
  writeFileSync(expectedInstaller, 'signed previous installer bytes');
  writeFileSync(join(cacheDirectory, 'installer.exe'), 'signed previous installer bytes');
  return { root, cacheDirectory, expectedInstaller };
}

function verify({ cacheDirectory, expectedInstaller }) {
  return spawnSync(
    process.execPath,
    [verifier, '--cache-directory', cacheDirectory, '--expected-installer', expectedInstaller],
    { encoding: 'utf8' }
  );
}

test('accepts the exact installer-created previous-version cache baseline', () => {
  const result = verify(makeBaseline());

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS: exact previous-installer cache baseline/);
});

test('rejects installer.exe when its bytes do not match the previous installer', () => {
  const fixture = makeBaseline();
  writeFileSync(join(fixture.cacheDirectory, 'installer.exe'), 'poisoned installer bytes');

  const result = verify(fixture);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not match the expected previous installer/);
});

test('rejects any extra updater-cache entry', () => {
  const fixture = makeBaseline();
  writeFileSync(join(fixture.cacheDirectory, 'stale.yml'), 'stale metadata');

  const result = verify(fixture);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exactly installer\.exe/);
});

test('rejects a pending update directory beside the installer baseline', () => {
  const fixture = makeBaseline();
  mkdirSync(join(fixture.cacheDirectory, 'pending'));

  const result = verify(fixture);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exactly installer\.exe/);
});

test('rejects a symbolic-link installer baseline', () => {
  const fixture = makeBaseline();
  const linkedCache = join(fixture.root, 'linked-updater');
  mkdirSync(linkedCache);
  symlinkSync(fixture.expectedInstaller, join(linkedCache, 'installer.exe'));

  const result = verify({ ...fixture, cacheDirectory: linkedCache });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /regular file, not a directory or symbolic link/);
});

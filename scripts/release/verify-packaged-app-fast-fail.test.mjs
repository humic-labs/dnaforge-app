import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';

const temporaryDirectories = [];

function runWithStartupOutput(output) {
  const root = mkdtempSync(join(tmpdir(), 'dnaforge-packaged-fast-fail-'));
  temporaryDirectories.push(root);
  const appExecutable = join(
    root,
    'apps/desktop/dist-electron/mac-arm64/DNAForge.app/Contents/MacOS/DNAForge'
  );
  mkdirSync(join(root, 'scripts/release'), { recursive: true });
  mkdirSync(join(root, 'node_modules/@waypoint'), { recursive: true });
  mkdirSync(join(root, 'apps/desktop'), { recursive: true });
  mkdirSync(join(root, 'test-fixtures/sequences/circular'), { recursive: true });
  mkdirSync(join(root, 'apps/desktop/dist-electron/mac-arm64/DNAForge.app/Contents/MacOS'), {
    recursive: true,
  });
  const verifier = readFileSync('scripts/release/verify-packaged-app.sh', 'utf8');
  const verifierWithFixtureExecutable = verifier.replace(
    /^BUNDLE_EXECUTABLE=.*$/mu,
    'BUNDLE_EXECUTABLE="DNAForge"'
  );
  assert.notEqual(
    verifierWithFixtureExecutable,
    verifier,
    'fixture must bypass only the macOS Info.plist executable lookup'
  );
  writeFileSync(join(root, 'scripts/release/verify-packaged-app.sh'), verifierWithFixtureExecutable);
  for (const helper of ['telemetry-suppression-fence.mjs', 'process-exit-oracle.mjs'])
    copyFileSync(join('scripts/release', helper), join(root, 'scripts/release', helper));
  symlinkSync(
    dirname(dirname(createRequire(import.meta.url).resolve('@waypoint/analytics-policy/telemetry-suppression-fence'))),
    join(root, 'node_modules/@waypoint/analytics-policy'),
    'dir'
  );
  writeFileSync(join(root, 'apps/desktop/package.json'), '{"version":"0.0.0"}\n');
  writeFileSync(join(root, 'test-fixtures/sequences/circular/pUC19.gb'), 'LOCUS fixture\n');
  writeFileSync(
    appExecutable,
    `#!/usr/bin/env bash\nprintf '%s\\n' ${JSON.stringify(output)}\nwhile :; do sleep 1; done\n`
  );
  chmodSync(appExecutable, 0o755);
  const initialized = spawnSync('git', ['init', '--quiet'], { cwd: root, encoding: 'utf8' });
  assert.equal(initialized.status, 0, initialized.stderr);
  const started = Date.now();
  const result = spawnSync('bash', ['scripts/release/verify-packaged-app.sh'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, HOME: join(root, 'home'), VERIFY_TIMEOUT: '30' },
    timeout: 10_000,
  });
  const pid = Number(/launched packaged app pid=([0-9]+)/u.exec(result.stdout)?.[1]);
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'verifier must identify its launched fixture');
  assert.throws(
    () => process.kill(pid, 0),
    (error) => error.code === 'ESRCH',
    'the relative-path default must clean up only its owned application fixture'
  );
  return { ...result, elapsedMs: Date.now() - started };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('packaged app verifier fatal startup signatures', () => {
  it('fails immediately when Electron reports a missing packaged ESM dependency', () => {
    const result = runWithStartupOutput(
      "Uncaught Exception: Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'entities' imported from app.asar/node_modules/htmlparser2/dist/esm/Parser.js"
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /FAIL \(A\): sidecar crashed\/refused/);
    assert.ok(result.elapsedMs < 7_000, `expected fast fail, took ${result.elapsedMs}ms`);
  });

  it('fails immediately when the app cannot locate its bundled sidecar', () => {
    const result = runWithStartupOutput(
      '[main] Startup error: Error: [Sidecar] Binary not found. Tried: /DNAForge.app/waypoint-api'
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /FAIL \(A\): sidecar crashed\/refused/);
    assert.ok(result.elapsedMs < 7_000, `expected fast fail, took ${result.elapsedMs}ms`);
  });

  it('fails immediately on the duplicate startup handler reported by a downloaded app', () => {
    const result = runWithStartupOutput(
      "[main] Startup error: Error: Attempted to register a second handler for 'startup:getState'"
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /FAIL \(A\): sidecar crashed\/refused/);
    assert.ok(result.elapsedMs < 7_000, `expected fast fail, took ${result.elapsedMs}ms`);
  });

  it('fails immediately when profile-lock reclaim cannot establish safe engine ownership', () => {
    const result = runWithStartupOutput(
      '[Sidecar] Could not clear an abandoned profile lock: spawnSync lsof ETIMEDOUT'
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /FAIL \(A\): sidecar crashed\/refused/);
    assert.ok(result.elapsedMs < 7_000, `expected fast fail, took ${result.elapsedMs}ms`);
  });
});

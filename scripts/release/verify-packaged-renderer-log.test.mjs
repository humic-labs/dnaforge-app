import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { assertPackagedRendererHealthy } from './verify-packaged-renderer-log.mjs';

const actualFailure =
  "[renderer:error] [App] Failed to open workspace source: Error: Error invoking remote method 'workspace:importManaged': Error: Command failed: bundled-git add\nfatal: unable to stat 'notebooks/01 — Programme charter — burden-aware three-input logic in E. coli/Programme charter — burden-aware three-input logic in E. coli.md': Filename too long\n";

test('rejects the actual signed Windows workspace import failure despite healthy sidecar output', () => {
  assert.throws(
    () => assertPackagedRendererHealthy(`[Sidecar] Health check passed\n${actualFailure}`),
    /workspace import failed/iu
  );
});

test('the CLI rejects an actual failed renderer log with a bounded diagnostic', () => {
  const root = mkdtempSync(join(tmpdir(), 'dnaforge-renderer-log-'));
  try {
    const path = join(root, 'app.log');
    writeFileSync(path, actualFailure);
    const result = spawnSync(process.execPath, ['scripts/release/verify-packaged-renderer-log.mjs', path], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /workspace import failed/iu);
    assert.ok(result.stderr.length < 200);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('retains existing fatal renderer checks and accepts healthy logs and ordinary warnings', () => {
  assert.throws(() => assertPackagedRendererHealthy('renderer sentry-ipc'), /sentry-ipc/u);
  assert.throws(
    () => assertPackagedRendererHealthy('Maximum update depth exceeded'),
    /render loop/u
  );
  assert.throws(() => assertPackagedRendererHealthy('SENTRY-IPC'), /sentry-ipc/u);
  assert.doesNotThrow(() =>
    assertPackagedRendererHealthy(
      '[Sidecar] Health check passed\n[renderer:warning] harmless warning'
    )
  );
});

test('the real Windows verifier invokes the renderer checker before declaring Gate D healthy', () => {
  const source = readFileSync('scripts/release/verify-packaged-app-windows.ps1', 'utf8');
  const start = source.indexOf(
    "& node (Join-Path $PSScriptRoot 'verify-packaged-renderer-log.mjs') $logPath"
  );
  const success = source.indexOf("Write-Host 'verify: GATE D PASS", start);
  assert.ok(start >= 0 && success > start);
});

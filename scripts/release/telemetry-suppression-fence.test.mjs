import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'node:test';
import {
  parseTelemetrySuppressionFenceArgs,
  runTelemetrySuppressionFenceCommand,
} from './telemetry-suppression-fence.mjs';

const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('creates, reports, and owner-clears one suppression-only lease', () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'dnaforge-fence-cli-'));
  roots.push(userDataPath);
  const nowMs = Date.parse('2026-08-26T18:00:00.000Z');
  const created = runTelemetrySuppressionFenceCommand(
    parseTelemetrySuppressionFenceArgs([
      'create',
      '--user-data-dir',
      userDataPath,
      '--reason',
      'packaged_update_test',
      '--lifetime-seconds',
      '90',
    ]),
    nowMs
  );

  const status = runTelemetrySuppressionFenceCommand(
    parseTelemetrySuppressionFenceArgs(['status', '--user-data-dir', userDataPath]),
    nowMs
  );
  assert.equal(status.kind, 'active');
  assert.equal(status.reason, 'packaged_update_test');
  assert.equal(status.leaseId, created.leaseId);
  assert.deepEqual(
    runTelemetrySuppressionFenceCommand(
      parseTelemetrySuppressionFenceArgs([
        'clear',
        '--user-data-dir',
        userDataPath,
        '--lease-id',
        created.leaseId,
      ]),
      nowMs
    ),
    { cleared: true }
  );
});

it('rejects unbounded reasons and lifetimes', () => {
  assert.throws(
    () =>
      runTelemetrySuppressionFenceCommand(
        parseTelemetrySuppressionFenceArgs([
          'create',
          '--user-data-dir',
          '/tmp/dnaforge-fence-cli-invalid',
          '--reason',
          'customer',
        ])
      ),
    /bounded --reason/
  );
});

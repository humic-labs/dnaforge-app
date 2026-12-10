import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const SUPPRESSION_MARKER = 'dnaforge_sentry_suppression=';

export interface SentrySuppressionSnapshot {
  readonly process: 'main' | 'renderer';
  readonly source_commit: string | null;
  readonly sdk_initialized: boolean;
  readonly packaged?: boolean;
  readonly local_crash_capture_started?: boolean;
  readonly native_upload_enabled?: boolean | null;
  readonly native_upload_error?: string;
}

export interface SentrySuppressionReceipt {
  readonly schema: 1;
  readonly status: 'passed';
  readonly sourceCommit: string;
  readonly snapshots: readonly SentrySuppressionSnapshot[];
}

function parseSnapshot(value: string): SentrySuppressionSnapshot {
  try {
    return JSON.parse(value) as SentrySuppressionSnapshot;
  } catch {
    return JSON.parse(value.replaceAll('\\"', '"')) as SentrySuppressionSnapshot;
  }
}

/**
 * Reads the suppression lines a packaged app logs when telemetry egress is
 * fenced off, and proves neither process started the Sentry SDK or a native
 * crash uploader for the expected source commit.
 */
export function inspectSentrySuppression(input: {
  readonly text: string;
  readonly expectedSourceCommit: string;
}): SentrySuppressionReceipt {
  const { text, expectedSourceCommit } = input;
  assert.match(expectedSourceCommit, /^[a-f0-9]{40}$/u, 'exact source commit required');
  const snapshots: SentrySuppressionSnapshot[] = [];
  for (const line of text.split('\n')) {
    const start = line.indexOf(SUPPRESSION_MARKER);
    if (start < 0) continue;
    const snapshot = parseSnapshot(
      line.slice(start + SUPPRESSION_MARKER.length, line.lastIndexOf('}') + 1)
    );
    assert.ok(['main', 'renderer'].includes(snapshot.process), 'unknown suppression process');
    assert.equal(snapshot.source_commit, expectedSourceCommit, 'packaged source mismatch');
    assert.equal(snapshot.sdk_initialized, false, `${snapshot.process} SDK is initialized`);
    if (snapshot.process === 'main') {
      assert.equal(snapshot.packaged, true, 'suppression proof requires a packaged app');
      assert.equal(snapshot.local_crash_capture_started, false, 'unexpected local reporter');
      const nativeReporterNotStarted =
        snapshot.native_upload_enabled === null &&
        typeof snapshot.native_upload_error === 'string' &&
        /(?:not|hasn.t|must).*start/iu.test(snapshot.native_upload_error);
      assert.ok(
        snapshot.native_upload_enabled === false || nativeReporterNotStarted,
        'native upload absence is unqualified'
      );
    }
    snapshots.push(snapshot);
  }
  for (const process of ['main', 'renderer'] as const) {
    assert.ok(
      snapshots.some((snapshot) => snapshot.process === process),
      `${process} receipt missing`
    );
  }
  return { schema: 1, status: 'passed', sourceCommit: expectedSourceCommit, snapshots };
}

export function writeSentrySuppressionReceipt(input: {
  readonly logPath: string;
  readonly expectedSourceCommit: string;
  readonly receiptPath: string;
}): SentrySuppressionReceipt {
  const receipt = inspectSentrySuppression({
    text: readFileSync(input.logPath, 'utf8'),
    expectedSourceCommit: input.expectedSourceCommit,
  });
  writeFileSync(
    input.receiptPath,
    JSON.stringify({ ...receipt, logPath: input.logPath }, null, 2) + '\n'
  );
  return receipt;
}

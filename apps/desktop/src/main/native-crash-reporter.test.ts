import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const { reportMock, bootLogMock, paths } = vi.hoisted(() => ({
  reportMock: vi.fn(),
  bootLogMock: vi.fn(),
  paths: { crashDumps: '', userData: '', isPackaged: true },
}));
vi.mock('./diagnostics-upload', () => ({ reportBootOrCrashFailure: reportMock }));
vi.mock('./boot-log', () => ({ appendBootLog: bootLogMock }));
vi.mock('electron', () => ({
  crashReporter: { start: vi.fn() },
  app: {
    get isPackaged() {
      return paths.isPackaged;
    },
    getPath: (n: string) => (n === 'crashDumps' ? paths.crashDumps : paths.userData),
  },
}));

import {
  readPendingUpdateRestartAttemptedAt,
  selectNewNativeDumps,
  reportPriorNativeCrashes,
  startNativeCrashReporter,
} from './native-crash-reporter';
import { crashReporter } from 'electron';

describe('native-crash-reporter  item 5)', () => {
  let root: string;
  const savedDsn = process.env.SENTRY_DSN;

  beforeEach(() => {
    reportMock.mockClear();
    bootLogMock.mockClear();
    vi.mocked(crashReporter.start).mockClear();
    delete process.env.SENTRY_DSN;
    paths.isPackaged = true;
    root = mkdtempSync(join(tmpdir(), 'ncr-'));
    paths.crashDumps = join(root, 'dumps');
    paths.userData = join(root, 'user');
    mkdirSync(paths.crashDumps, { recursive: true });
    mkdirSync(paths.userData, { recursive: true });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    if (savedDsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = savedDsn;
  });

  it('selectNewNativeDumps returns dumps newer than the marker and advances it', () => {
    const r = selectNewNativeDumps(
      [
        { name: 'a.dmp', mtimeMs: 100 },
        { name: 'b.dmp', mtimeMs: 300 },
      ],
      200
    );
    expect(r.newDumps).toEqual(['b.dmp']);
    expect(r.suppressedUpdateRestartDumps).toEqual([]);
    expect(r.newMarkerMs).toBe(300);
  });

  it('selectNewNativeDumps suppresses dumps written during an update restart while keeping genuine earlier dumps', () => {
    const attemptedAt = 100_000;
    const r = selectNewNativeDumps(
      [
        { name: 'seen.dmp', mtimeMs: 50_000 },
        { name: 'earlier-crash.dmp', mtimeMs: 80_000 },
        { name: 'update-grace.dmp', mtimeMs: 96_000 },
        { name: 'update-teardown.dmp', mtimeMs: 102_000 },
      ],
      50_000,
      attemptedAt
    );
    expect(r.newDumps).toEqual(['earlier-crash.dmp']);
    expect(r.suppressedUpdateRestartDumps).toEqual(['update-grace.dmp', 'update-teardown.dmp']);
    expect(r.newMarkerMs).toBe(102_000);
  });

  it('starts Crashpad (local capture) only in packaged builds when Sentry is dark; skips when unpackaged or a DSN is set', () => {
    paths.isPackaged = false;
    startNativeCrashReporter();
    expect(crashReporter.start).not.toHaveBeenCalled();

    paths.isPackaged = true;
    startNativeCrashReporter();
    expect(crashReporter.start).toHaveBeenCalledWith(
      expect.objectContaining({ uploadToServer: false })
    );

    vi.mocked(crashReporter.start).mockClear();
    process.env.SENTRY_DSN = 'https://x@o1.ingest.sentry.io/9';
    startNativeCrashReporter();
    expect(crashReporter.start).not.toHaveBeenCalled();
  });

  it('skips prior dump reporting in unpackaged dev builds so dev sessions do not touch release markers', () => {
    paths.isPackaged = false;
    const completed = join(paths.crashDumps, 'completed');
    mkdirSync(completed, { recursive: true });
    writeFileSync(join(completed, 'crash1.dmp'), 'x');

    reportPriorNativeCrashes();
    expect(reportMock).not.toHaveBeenCalled();
    expect(existsSync(join(paths.userData, '.native-crash-marker'))).toBe(false);
  });

  it('finds minidumps in Crashpad SUBDIRS (completed/) and phones home once, then not again', () => {
    const completed = join(paths.crashDumps, 'completed');
    mkdirSync(completed, { recursive: true });
    writeFileSync(join(completed, 'crash1.dmp'), 'x');
    writeFileSync(join(paths.crashDumps, 'settings.dat'), 'y');

    reportPriorNativeCrashes();
    expect(reportMock).toHaveBeenCalledWith('native_crash', 'crash', 'native_minidump_x1');
    expect(existsSync(join(paths.userData, '.native-crash-marker'))).toBe(true);

    reportMock.mockClear();
    reportPriorNativeCrashes();
    expect(reportMock).not.toHaveBeenCalled();
  });

  it('reads pending update-install-intent.json and ignores terminal or stale intents', () => {
    const now = 1_800_000_000_000;
    const intentPath = join(paths.userData, 'update-install-intent.json');
    expect(readPendingUpdateRestartAttemptedAt(paths.userData, now)).toBeUndefined();

    writeFileSync(
      intentPath,
      JSON.stringify({
        fromVersion: '0.10.0',
        targetVersion: '0.10.1',
        attemptedAt: now - 10_000,
        measurement: { operationId: 'op-1' },
      })
    );
    expect(readPendingUpdateRestartAttemptedAt(paths.userData, now)).toBe(now - 10_000);

    writeFileSync(
      intentPath,
      JSON.stringify({
        fromVersion: '0.10.0',
        targetVersion: '0.10.1',
        attemptedAt: now - 10_000,
        measurement: { operationId: 'op-1', terminal: { outcome: 'succeeded' } },
      })
    );
    expect(readPendingUpdateRestartAttemptedAt(paths.userData, now)).toBeUndefined();

    writeFileSync(
      intentPath,
      JSON.stringify({
        fromVersion: '0.10.0',
        targetVersion: '0.10.1',
        attemptedAt: now - 25 * 60 * 60 * 1000,
      })
    );
    expect(readPendingUpdateRestartAttemptedAt(paths.userData, now)).toBeUndefined();
  });

  it('does not misclassify a minidump created during an update restart as a crash', () => {
    const now = Date.now();
    const intentPath = join(paths.userData, 'update-install-intent.json');
    writeFileSync(
      intentPath,
      JSON.stringify({
        fromVersion: '0.10.0',
        targetVersion: '0.10.1',
        attemptedAt: now - 2_000,
        measurement: { operationId: 'op-update' },
      })
    );
    const completed = join(paths.crashDumps, 'completed');
    mkdirSync(completed, { recursive: true });
    const updateDump = join(completed, 'update-restart.dmp');
    writeFileSync(updateDump, 'x');
    utimesSync(updateDump, new Date(now - 500), new Date(now - 500));

    reportPriorNativeCrashes();
    expect(reportMock).not.toHaveBeenCalled();
    expect(bootLogMock).toHaveBeenCalledWith('native_crash_skipped_update_restart count=1');
    // Preserves update-install-intent.json for checkForVersionUpgrade().
    expect(existsSync(intentPath)).toBe(true);

    // After checkForVersionUpgrade() clears the intent, the next boot still does not report it.
    rmSync(intentPath);
    bootLogMock.mockClear();
    reportPriorNativeCrashes();
    expect(reportMock).not.toHaveBeenCalled();
    expect(bootLogMock).not.toHaveBeenCalled();
  });

  it('still reports a genuine pre-update crash dump even when an update restart intent is pending', () => {
    const now = Date.now();
    writeFileSync(
      join(paths.userData, 'update-install-intent.json'),
      JSON.stringify({
        fromVersion: '0.10.0',
        targetVersion: '0.10.1',
        attemptedAt: now - 2_000,
      })
    );
    const completed = join(paths.crashDumps, 'completed');
    mkdirSync(completed, { recursive: true });
    const priorCrash = join(completed, 'real-crash.dmp');
    writeFileSync(priorCrash, 'x');
    utimesSync(priorCrash, new Date(now - 60_000), new Date(now - 60_000));

    reportPriorNativeCrashes();
    expect(reportMock).toHaveBeenCalledWith('native_crash', 'crash', 'native_minidump_x1');
  });
});

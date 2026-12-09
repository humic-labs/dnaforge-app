import { app } from 'electron';
import { readdirSync, lstatSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { appendBootLog } from './boot-log';
import { reportBootOrCrashFailure } from './diagnostics-upload';

export { startNativeCrashReporter } from './native-crash-reporter-start';

const INSTALL_INTENT_FILENAME = 'update-install-intent.json';
const INSTALL_INTENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const INSTALL_INTENT_CLOCK_SKEW_MS = 5 * 60 * 1000;
const UPDATE_RESTART_DUMP_GRACE_MS = 5_000;

export function readPendingUpdateRestartAttemptedAt(
  userDataPath: string,
  now = Date.now()
): number | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(userDataPath, INSTALL_INTENT_FILENAME), 'utf8'));
    if (!raw || typeof raw !== 'object') return undefined;
    const intent = raw as {
      fromVersion?: unknown;
      targetVersion?: unknown;
      attemptedAt?: unknown;
      measurement?: { terminal?: unknown } | null;
    };
    if (
      typeof intent.fromVersion !== 'string' ||
      !intent.fromVersion ||
      typeof intent.targetVersion !== 'string' ||
      !intent.targetVersion ||
      typeof intent.attemptedAt !== 'number' ||
      !Number.isFinite(intent.attemptedAt) ||
      intent.attemptedAt <= 0
    ) {
      return undefined;
    }
    if (intent.measurement && typeof intent.measurement === 'object' && intent.measurement.terminal) {
      return undefined;
    }
    if (
      intent.attemptedAt > now + INSTALL_INTENT_CLOCK_SKEW_MS ||
      now - intent.attemptedAt > INSTALL_INTENT_MAX_AGE_MS
    ) {
      return undefined;
    }
    return intent.attemptedAt;
  } catch {
    return undefined;
  }
}

export function selectNewNativeDumps(
  dumps: Array<{ name: string; mtimeMs: number }>,
  lastSeenMs: number,
  updateRestartAttemptedAtMs?: number
): { newDumps: string[]; suppressedUpdateRestartDumps: string[]; newMarkerMs: number } {
  const newDumps: string[] = [];
  const suppressedUpdateRestartDumps: string[] = [];
  const updateCutoffMs =
    updateRestartAttemptedAtMs === undefined
      ? undefined
      : updateRestartAttemptedAtMs - UPDATE_RESTART_DUMP_GRACE_MS;

  for (const dump of dumps) {
    if (dump.mtimeMs <= lastSeenMs) continue;
    if (updateCutoffMs !== undefined && dump.mtimeMs >= updateCutoffMs) {
      suppressedUpdateRestartDumps.push(dump.name);
    } else {
      newDumps.push(dump.name);
    }
  }
  const newMarkerMs = dumps.reduce((max, d) => Math.max(max, d.mtimeMs), lastSeenMs);
  return { newDumps, suppressedUpdateRestartDumps, newMarkerMs };
}

function collectDumpFiles(dir: string): Array<{ name: string; mtimeMs: number }> {
  const out: Array<{ name: string; mtimeMs: number }> = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      continue;
    }
    if (st.isDirectory()) {
      out.push(...collectDumpFiles(full));
    } else if (st.isFile() && entry.endsWith('.dmp')) {
      out.push({ name: full, mtimeMs: st.mtimeMs });
    }
  }
  return out;
}

export function reportPriorNativeCrashes(): void {
  if (!app.isPackaged) return;
  try {
    const dir = app.getPath('crashDumps');
    const userData = app.getPath('userData');
    const markerPath = join(userData, '.native-crash-marker');

    let lastSeen = 0;
    try {
      lastSeen = Number(readFileSync(markerPath, 'utf8')) || 0;
    } catch {}

    const dumps = collectDumpFiles(dir);
    const updateRestartAttemptedAtMs = readPendingUpdateRestartAttemptedAt(userData);
    const { newDumps, suppressedUpdateRestartDumps, newMarkerMs } = selectNewNativeDumps(
      dumps,
      lastSeen,
      updateRestartAttemptedAtMs
    );
    if (suppressedUpdateRestartDumps.length > 0) {
      appendBootLog(`native_crash_skipped_update_restart count=${suppressedUpdateRestartDumps.length}`);
    }
    if (newDumps.length > 0) {
      reportBootOrCrashFailure('native_crash', 'crash', `native_minidump_x${newDumps.length}`);
    }
    writeFileSync(markerPath, String(newMarkerMs));
  } catch {}
}

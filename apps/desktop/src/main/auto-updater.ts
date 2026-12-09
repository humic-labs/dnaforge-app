export { readBetaUpdatesSetting } from './update-preferences';
import { watchSequencePackageSavePicker } from './sequence-package-save-picker';
import { updateContract } from '../shared/ipc/update.contract';
import {
  SaveAllCancelled,
  SaveAllError,
  failedSaveAllResult,
  type SaveAllResult,
} from '../shared/save-all-result';
import {
  handleGroup,
  mainIpc,
  sendRendererIpc,
  type MainSendArguments,
  type MainSendChannel,
} from '../shared/ipc-contract';
import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import { BrowserWindow, app, net, powerMonitor, autoUpdater as nativeMacUpdater } from 'electron';
import type Database from 'better-sqlite3';
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { trackEvent } from './analytics';
import { readCurrentDirtyState } from './dirty-state-cache';
import { getInstallId } from './ipc/feedback';
import { setQuitConsentGranted, showUnsavedWorkDialog } from './quit-consent';
import type { CheckErrorReason } from '../shared/update-types';
import type { UpdateInstallResult } from '../shared/update-ipc';
import type { VerifyUpdateSupport } from 'electron-updater';
import {
  isUpdateOriginFailoverEligible,
  isMacTeamIdCutoverBuild,
  isValidationAppIdentity,
  resolveUpdateFeedUrls,
} from './update-authority';
import { resolveExactCiRolloutDecision } from './update-rollout';
import { checkAndDownloadStartupUpdate } from './startup-update-downloader';
import { runSchemaUpdateRecovery, type SchemaUpdateRecoveryResult } from './schema-update-recovery';
import type { SchemaVersionTooNewError } from './native-module-error';
import { appendBootLog } from './boot-log';
import { isCommunityBuild } from './distribution';
import { redactSensitive } from '../shared/redact-sensitive';
import { randomUUID } from 'node:crypto';
import { UpdateDownloadEpisodes } from './update-download-episode';
import {
  UPDATE_BOOT_ID,
  createUpdateInstallMeasurement,
  parseUpdateInstallMeasurement,
  isUpdateInstallMeasurementPermitted,
  isUpdateDownloadMeasurementPermitted,
  recordUpdateDownloadMeasurement,
  recordUpdateInstallMeasurement,
  type UpdateInstallMeasurement,
} from './update-install-telemetry';

export {
  isUpdateOriginFailoverEligible,
  isMacTeamIdCutoverBuild,
  isValidationAppIdentity,
  shouldDisableAutoUpdaterForMacTeamIdCutover,
  resolveUpdateFeedUrl,
  resolveUpdateFeedUrls,
} from './update-authority';
export { resolveExactCiRolloutDecision } from './update-rollout';

export type { CheckErrorReason };

const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const INITIAL_CHECK_DELAY_MS = 30 * 1000;
const MAX_CHECK_BACKOFF_MS = 6 * 60 * 60 * 1000;
const STALE_DOWNLOAD_MS = 24 * 60 * 60 * 1000;
const AUTO_RESTART_IDLE_SECONDS = 30 * 60;

const FORCE_UPDATER = process.env.WAYPOINT_FORCE_UPDATER === '1';
const TEST_INITIAL_DELAY_MS = 3_000;

type DownloadedUpdateCandidate = Readonly<{ version: string; fingerprint: string }>;

interface DownloadProgress {
  percent: number;
  bytesPerSecond: number;
}

interface DownloadedSnapshot {
  readonly candidate: DownloadedUpdateCandidate;
  readonly downloadedAtMs: number;
  readonly automaticRestartVersion: string | null;
  readonly nativePreparedCandidate: string;
}

type UpdaterLifecycleState =
  | { readonly phase: 'idle' }
  | {
      readonly phase: 'checking';
      readonly attempt: CheckAttemptState | null;
    }
  | {
      readonly phase: 'downloading';
      readonly version: string;
      readonly startedAtMs: number;
      readonly progress: DownloadProgress | null;
      readonly expectedCandidate: string;
    }
  | {
      readonly phase: 'native-preparing';
      readonly version: string;
      readonly candidateKey: string;
      readonly startedAtMs: number;
      readonly progress: DownloadProgress | null;
      readonly cancel: () => void;
    }
  | ({ readonly phase: 'downloaded' } & DownloadedSnapshot)
  | ({ readonly phase: 'installing' } & DownloadedSnapshot)
  | {
      readonly phase: 'failed';
      readonly version: string;
      readonly progress: DownloadProgress | null;
      readonly preservedDownload: DownloadedSnapshot | null;
    };

interface CheckAttemptState {
  terminalRecorded: boolean;
  deferredError: unknown | null;
  operationId: string;
  startedAtMs: number;
}

interface FallbackDownloadAttempt {
  generation: number;
  version: string;
  expectedCandidate: string;
  deferredError: unknown | null;
  terminalRecorded: boolean;
}

interface UpdateInstallIntent {
  fromVersion: string;
  targetVersion: string;
  attemptedAt: number;
  measurement?: UpdateInstallMeasurement;
}

interface UpdaterState {
  lifecycle: UpdaterLifecycleState;
  install: {
    acceptedIntent: UpdateInstallIntent | null;
    candidate: DownloadedUpdateCandidate | null;
    restartRequestId: string | undefined;
    previousAttempt:
      | (Pick<UpdateInstallIntent, 'fromVersion' | 'targetVersion'> & {
          measurement: UpdateInstallMeasurement;
        })
      | undefined;
    pendingRecovery: UpdateInstallIntent | null;
    macNativePreparationStarted: boolean;
  };
  check: {
    activeAttempt: CheckAttemptState | null;
    inFlight: { attempt: CheckAttemptState; promise: Promise<void> } | null;
    manualInProgress: boolean;
    manualTimer: ReturnType<typeof setTimeout> | null;
    retry: { networkFailures: number; backgroundFailures: number };
    scheduleBackground: ((delay: number) => void) | null;
  };
  feeds: {
    urls: string[];
    selectedIndex: number;
    fallbackAttempt: FallbackDownloadAttempt | null;
    fallbackGeneration: number;
  };
  runtime: {
    getMainWindow: () => BrowserWindow | null;
    database: Database.Database | undefined;
    downloadEpisodes: UpdateDownloadEpisodes;
    disposeHandlers: (() => void) | null;
    libraryRolloutDecision: VerifyUpdateSupport | null;
  };
}

const updaterState: UpdaterState = {
  lifecycle: { phase: 'idle' },
  install: {
    acceptedIntent: null,
    candidate: null,
    restartRequestId: undefined,
    previousAttempt: undefined,
    pendingRecovery: null,
    macNativePreparationStarted: false,
  },
  check: {
    activeAttempt: null,
    inFlight: null,
    manualInProgress: false,
    manualTimer: null,
    retry: { networkFailures: 0, backgroundFailures: 0 },
    scheduleBackground: null,
  },
  feeds: {
    urls: [],
    selectedIndex: -1,
    fallbackAttempt: null,
    fallbackGeneration: 0,
  },
  runtime: {
    getMainWindow: () => null,
    database: undefined,
    downloadEpisodes: new UpdateDownloadEpisodes(),
    disposeHandlers: null,
    libraryRolloutDecision: null,
  },
};

function currentMainWindow(): BrowserWindow | null {
  const win = updaterState.runtime.getMainWindow();
  return win && !win.isDestroyed() ? win : null;
}

function activeDownloadedSnapshot(): DownloadedSnapshot | null {
  const { lifecycle } = updaterState;
  if (lifecycle.phase === 'downloaded' || lifecycle.phase === 'installing') {
    return {
      candidate: lifecycle.candidate,
      downloadedAtMs: lifecycle.downloadedAtMs,
      automaticRestartVersion: lifecycle.automaticRestartVersion,
      nativePreparedCandidate: lifecycle.nativePreparedCandidate,
    };
  }
  if (lifecycle.phase === 'failed' && lifecycle.preservedDownload) {
    return lifecycle.preservedDownload;
  }
  return null;
}

function lifecycleVersion(): string {
  const { lifecycle } = updaterState;
  switch (lifecycle.phase) {
    case 'downloading':
    case 'native-preparing':
    case 'failed':
      return lifecycle.version;
    case 'downloaded':
    case 'installing':
      return lifecycle.candidate.version;
    case 'idle':
    case 'checking':
      return '';
  }
}

function lifecycleProgress(): DownloadProgress | null {
  const { lifecycle } = updaterState;
  switch (lifecycle.phase) {
    case 'downloading':
    case 'native-preparing':
    case 'failed':
      return lifecycle.progress;
    default:
      return null;
  }
}

function resetUpdaterLifecycleToIdle(): void {
  if (updaterState.lifecycle.phase === 'native-preparing') {
    updaterState.lifecycle.cancel();
  }
  updaterState.lifecycle = { phase: 'idle' };
  updaterState.install.acceptedIntent = null;
  updaterState.install.candidate = null;
  updaterState.install.restartRequestId = undefined;
}

function downloadTelemetryProperties<T extends { operation_id: string }>(
  properties: T | null
): T | Record<string, never> {
  return properties &&
    isUpdateDownloadMeasurementPermitted(updaterState.runtime.database, properties.operation_id)
    ? properties
    : {};
}

function downloadTelemetryParent(operationId: string | undefined): {
  download_operation_id?: string;
} {
  return isUpdateDownloadMeasurementPermitted(updaterState.runtime.database, operationId)
    ? { download_operation_id: operationId }
    : {};
}

function resetCheckRetryState(): void {
  updaterState.check.retry.networkFailures = 0;
  updaterState.check.retry.backgroundFailures = 0;
}

function nextBackgroundCheckDelay(): number {
  return Math.min(
    CHECK_INTERVAL_MS * 2 ** Math.min(Math.max(0, updaterState.check.retry.networkFailures - 1), 6),
    MAX_CHECK_BACKOFF_MS
  );
}

const MANUAL_CHECK_TIMEOUT_MS = 60_000;
const LAST_APP_VERSION_SETTING = '_last_app_version';
const DOWNLOADED_UPDATE_TARGET_SETTING = '_downloaded_update_target';
const LEGACY_UNMARKED_UPDATE_BRIDGE_SETTING = '_legacy_unmarked_update_bridge_consumed';
const INSTALL_INTENT_FILENAME = 'update-install-intent.json';
const INSTALL_INTENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const INSTALL_INTENT_CLOCK_SKEW_MS = 5 * 60 * 1000;
const SCHEMA_UPDATE_RECOVERY_RECEIPT_ENV = 'DNAFORGE_E2E_SCHEMA_UPDATE_RECOVERY_PATH';
const SCHEMA_UPDATE_E2E_TARGET_VERSION = '999999.0.0';

export interface StartSchemaUpdateRecoveryInput {
  error: SchemaVersionTooNewError;
  closeDatabase: () => void;
  flushFatalDiagnostics: () => Promise<void>;
  openCurrentInstaller: () => void;
}

interface UpdateErrorPayload {
  message: string;
  stage: 'check' | 'download' | 'install';
  operation?: 'native-preparation';
  isManual: boolean;
  reason?: CheckErrorReason;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function installIntentPath(): string {
  return join(app.getPath('userData'), INSTALL_INTENT_FILENAME);
}

function parseInstallIntent(serialized: string): UpdateInstallIntent | null {
  const value: unknown = JSON.parse(serialized);
  if (!value || typeof value !== 'object') return null;
  if (
    !('fromVersion' in value) ||
    typeof value.fromVersion !== 'string' ||
    !value.fromVersion ||
    !('targetVersion' in value) ||
    typeof value.targetVersion !== 'string' ||
    !value.targetVersion ||
    !('attemptedAt' in value) ||
    typeof value.attemptedAt !== 'number' ||
    !Number.isFinite(value.attemptedAt) ||
    value.attemptedAt <= 0
  ) {
    return null;
  }
  return {
    fromVersion: value.fromVersion,
    targetVersion: value.targetVersion,
    attemptedAt: value.attemptedAt,
    ...('measurement' in value
      ? { measurement: parseUpdateInstallMeasurement(value.measurement) }
      : {}),
  };
}

function readInstallIntent(): UpdateInstallIntent | null {
  try {
    const intent = parseInstallIntent(readFileSync(installIntentPath(), 'utf8'));
    const now = Date.now();
    if (
      !intent ||
      intent.attemptedAt > now + INSTALL_INTENT_CLOCK_SKEW_MS ||
      now - intent.attemptedAt > INSTALL_INTENT_MAX_AGE_MS
    ) {
      clearInstallIntent();
      return null;
    }
    return intent;
  } catch {
    try {
      clearInstallIntent();
    } catch {}
    return null;
  }
}

function readInstallTelemetryReceipt(): UpdateInstallIntent | null {
  try {
    const intent = parseInstallIntent(readFileSync(installIntentPath(), 'utf8'));
    const now = Date.now();
    return intent &&
      intent.attemptedAt <= now + INSTALL_INTENT_CLOCK_SKEW_MS &&
      now - intent.attemptedAt <= INSTALL_INTENT_MAX_AGE_MS
      ? intent
      : null;
  } catch {
    return null;
  }
}

function persistInstallIntent(intent: UpdateInstallIntent): void {
  const destination = installIntentPath();
  const temporary = `${destination}.tmp-${process.pid}`;
  let temporaryFd: number | null = null;
  try {
    temporaryFd = openSync(temporary, 'w', 0o600);
    writeFileSync(temporaryFd, `${JSON.stringify(intent)}\n`, { encoding: 'utf8' });
    fsyncSync(temporaryFd);
    closeSync(temporaryFd);
    temporaryFd = null;
    renameSync(temporary, destination);

    if (process.platform !== 'win32') {
      const directoryFd = openSync(dirname(destination), fsConstants.O_RDONLY);
      try {
        fsyncSync(directoryFd);
      } finally {
        closeSync(directoryFd);
      }
    }
  } catch (error) {
    if (temporaryFd !== null) {
      try {
        closeSync(temporaryFd);
      } catch {}
    }
    try {
      unlinkSync(temporary);
    } catch {}
    throw error;
  }
}

function clearInstallIntent(): void {
  try {
    unlinkSync(installIntentPath());
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
  }
}

function consumeNestedDownloadRejection(
  result: Awaited<ReturnType<typeof autoUpdater.checkForUpdates>>
): void {
  if (!result?.downloadPromise) return;
  void result.downloadPromise.catch(() => undefined);
}

function updateCandidateFingerprint(info: unknown): string {
  if (!info || typeof info !== 'object') return '';
  const record = info as Record<string, unknown>;
  if (typeof record.version !== 'string' || !Array.isArray(record.files)) return '';
  const digests = record.files.map((file) => {
    if (!file || typeof file !== 'object') return '';
    const descriptor = file as Record<string, unknown>;
    if (typeof descriptor.sha512 !== 'string' || !descriptor.sha512) return '';
    const size = typeof descriptor.size === 'number' ? descriptor.size : 0;
    return `${descriptor.sha512}:${size}`;
  });
  if (digests.length === 0 || digests.some((digest) => !digest)) return '';
  return JSON.stringify({ version: record.version, digests: digests.sort() });
}

function reportTerminalDownloadFailure(
  error: unknown,
  operation: 'download' | 'native-preparation' = 'download',
  versionOverride?: string
): void {
  const targetVersion = versionOverride || lifecycleVersion();
  const lastProgress = lifecycleProgress();
  const payload = buildUpdateErrorPayload(error, 'download', false, operation, targetVersion);
  console.error(
    '[AutoUpdater] download error after exhausting sealed authorities:',
    payload.message
  );
  const win = currentMainWindow();
  if (win) {
    sendRendererIpc(win.webContents, 'update:error', payload);
  }
  trackEvent('app_update_error', {
    feature_area: 'reliability',
    error_class: 'update_download_failed',
    ...downloadTelemetryProperties(updaterState.runtime.downloadEpisodes.fail(Date.now())),
    error_code: 'unknown',
    stage: 'download',
    reason: 'unknown',
    manual: false,
    ...(targetVersion ? { version: targetVersion } : {}),
  });
  updaterState.lifecycle = {
    phase: 'failed',
    version: targetVersion,
    progress: lastProgress,
    preservedDownload: null,
  };
}

function reportTerminalInstallFailure(error: unknown): void {
  recordUpdateInstallOutcome('failed', 'native_install_failed');
  const preservedDownload = activeDownloadedSnapshot();
  const targetVersion = preservedDownload?.candidate.version || lifecycleVersion();
  const payload = buildUpdateErrorPayload(error, 'install', false, 'install', targetVersion);
  console.error('[AutoUpdater] native install error:', payload.message);
  const win = currentMainWindow();
  if (win) {
    sendRendererIpc(win.webContents, 'update:error', payload);
  }
  trackEvent('app_update_error', {
    feature_area: 'reliability',
    error_class: 'update_install_failed',
    error_code: 'unknown',
    stage: 'install',
    reason: 'unknown',
    manual: false,
    ...(targetVersion ? { version: targetVersion } : {}),
  });
  updaterState.lifecycle = {
    phase: 'failed',
    version: targetVersion,
    progress: null,
    preservedDownload,
  };
}

async function runFallbackDownload(
  startOriginIndex: number,
  expectedGeneration: number
): Promise<void> {
  const attempt = updaterState.feeds.fallbackAttempt;
  if (!attempt || attempt.generation !== expectedGeneration || attempt.terminalRecorded) {
    return;
  }
  const previousAutoDownload = autoUpdater.autoDownload;
  autoUpdater.autoDownload = false;
  try {
    for (
      let originIndex = startOriginIndex;
      originIndex < updaterState.feeds.urls.length;
      originIndex += 1
    ) {
      if (
        updaterState.feeds.fallbackAttempt !== attempt ||
        attempt.terminalRecorded ||
        attempt.generation !== expectedGeneration
      ) {
        return;
      }
      selectUpdateFeed(originIndex);
      attempt.deferredError = null;
      updaterState.lifecycle = { phase: 'checking', attempt: updaterState.check.activeAttempt };
      try {
        const result = await autoUpdater.checkForUpdates();
        if (
          updaterState.feeds.fallbackAttempt !== attempt ||
          attempt.terminalRecorded ||
          attempt.generation !== expectedGeneration
        ) {
          return;
        }
        consumeNestedDownloadRejection(result);
        const actualCandidate = updateCandidateFingerprint(result?.updateInfo);
        if (!actualCandidate || actualCandidate !== attempt.expectedCandidate) {
          throw new Error(
            `Fallback update authority ${originIndex + 1} disagrees with the original version and SHA-512 identity`
          );
        }
        updaterState.lifecycle = {
          phase: 'downloading',
          version: attempt.version || result?.updateInfo?.version || '',
          startedAtMs: Date.now(),
          progress: null,
          expectedCandidate: attempt.expectedCandidate,
        };
        await autoUpdater.downloadUpdate();
        return;
      } catch (error: unknown) {
        if (
          updaterState.feeds.fallbackAttempt !== attempt ||
          attempt.terminalRecorded ||
          attempt.generation !== expectedGeneration
        ) {
          return;
        }
        const failure = attempt.deferredError ?? error;
        const hasFallback = originIndex + 1 < updaterState.feeds.urls.length;
        if (hasFallback && isUpdateOriginFailoverEligible(failure)) {
          trackEvent('app_update_origin_failed', {
            feature_area: 'reliability',
            origin_index: originIndex,
            stage: 'download',
          });
          continue;
        }
        reportTerminalDownloadFailure(failure, 'download', attempt.version);
        return;
      }
    }
  } finally {
    autoUpdater.autoDownload = previousAutoDownload;
    if (updaterState.feeds.fallbackAttempt === attempt) {
      updaterState.feeds.fallbackAttempt = null;
    }
  }
}

export function classifyCheckErrorReason(message: string): CheckErrorReason {
  if (/ENOENT|app-update\.ya?ml|dev-app-update\.ya?ml|no such file or directory/i.test(message)) {
    return 'no-manifest';
  }
  if (
    /ETIMEDOUT|ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|getaddrinfo|fetch|network|timeout|timed out|socket hang up|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED/i.test(
      message
    )
  ) {
    return 'network';
  }
  return 'unknown';
}

function buildUpdateErrorPayload(
  err: unknown,
  stage: 'check' | 'download' | 'install',
  isManual: boolean,
  operation: 'check' | 'download' | 'install' | 'native-preparation' = stage,
  versionOverride?: string
): UpdateErrorPayload {
  const message = getErrorMessage(err);
  const progress = lifecycleProgress();
  appendBootLog(
    `update_failure ${JSON.stringify({
      stage,
      operation,
      targetVersion: versionOverride || lifecycleVersion() || null,
      authorityIndex: updaterState.feeds.selectedIndex,
      phase: updaterState.lifecycle.phase,
      percent: progress?.percent ?? null,
      message: redactSensitive(message.replace(/https?:\/\/[^\s"'<>]+/g, '[update-url]')).slice(
        0,
        2048
      ),
    })}`
  );
  return {
    message,
    stage,
    isManual,
    ...(operation === 'native-preparation' ? { operation } : {}),
    ...(stage === 'check' ? { reason: classifyCheckErrorReason(message) } : {}),
  };
}

function consumeManualCheckFlag(): boolean {
  const wasManual = updaterState.check.manualInProgress;
  updaterState.check.manualInProgress = false;
  if (updaterState.check.manualTimer) {
    clearTimeout(updaterState.check.manualTimer);
    updaterState.check.manualTimer = null;
  }
  return wasManual;
}

function beginManualCheck(): void {
  updaterState.check.manualInProgress = true;
  if (updaterState.check.manualTimer) clearTimeout(updaterState.check.manualTimer);
  updaterState.check.manualTimer = setTimeout(() => {
    updaterState.check.manualInProgress = false;
    updaterState.check.manualTimer = null;
  }, MANUAL_CHECK_TIMEOUT_MS);
}

function beginTrackedCheckAttempt(manual: boolean): CheckAttemptState {
  const attempt: CheckAttemptState = {
    terminalRecorded: false,
    deferredError: null,
    operationId: randomUUID(),
    startedAtMs: Date.now(),
  };
  updaterState.check.activeAttempt = attempt;
  trackEvent('app_update_check_started', {
    feature_area: 'reliability',
    operation_id: attempt.operationId,
    occurred_at_ms: attempt.startedAtMs,
    manual,
  });
  return attempt;
}

function updateWaitingMinutes(): number | undefined {
  const downloaded = activeDownloadedSnapshot();
  if (!downloaded) return undefined;
  return Math.max(0, Math.floor((Date.now() - downloaded.downloadedAtMs) / 60_000));
}

function isOnline(): boolean | undefined {
  try {
    return typeof net.isOnline === 'function' ? net.isOnline() : undefined;
  } catch {
    return undefined;
  }
}

function updateStateProperties(): Record<string, boolean | number> {
  const online = isOnline();
  const waiting = updateWaitingMinutes();
  return {
    ...(online === undefined ? {} : { online }),
    ...(waiting === undefined ? {} : { update_waiting_minutes: waiting }),
  };
}

function checkAttemptProperties(): Record<string, string | number> {
  const activeCheck = updaterState.check.activeAttempt;
  return activeCheck
    ? {
        operation_id: activeCheck.operationId,
        origin_started_at_ms: activeCheck.startedAtMs,
        occurred_at_ms: Date.now(),
      }
    : {};
}

function selectUpdateFeed(index: number): void {
  const url = updaterState.feeds.urls[index];
  if (!url) throw new Error(`Desktop update authority index ${index} is unavailable`);
  if (updaterState.feeds.selectedIndex === index) return;
  updaterState.feeds.selectedIndex = index;
  console.log(`[AutoUpdater] Feed ${index + 1}/${updaterState.feeds.urls.length}:`, url);
  autoUpdater.setFeedURL({ provider: 'generic', url });
}

function claimCheckTerminal(attempt: CheckAttemptState | null): boolean {
  if (!attempt) return true;
  if (attempt.terminalRecorded) return false;
  attempt.terminalRecorded = true;
  return true;
}

function recordCheckFailureTelemetry(err: unknown, isManual: boolean): UpdateErrorPayload {
  const payload = buildUpdateErrorPayload(err, 'check', isManual);
  const reason = payload.reason ?? 'unknown';
  const errorCode = reason === 'no-manifest' ? 'no_manifest' : reason;
  if (!isManual) {
    updaterState.check.retry.networkFailures =
      reason === 'network' ? updaterState.check.retry.networkFailures + 1 : 0;
    updaterState.check.retry.backgroundFailures += 1;
  }
  if (isManual || updaterState.check.retry.backgroundFailures === 1) {
    trackEvent('app_update_error', {
      feature_area: 'reliability',
      error_class: 'update_check_failed',
      error_code: errorCode,
      stage: 'check',
      reason,
      manual: isManual,
      streak_count: isManual ? 1 : updaterState.check.retry.backgroundFailures,
      ...checkAttemptProperties(),
      ...updateStateProperties(),
    });
  }
  trackEvent('app_update_check_completed', {
    feature_area: 'reliability',
    success: false,
    manual: isManual,
    error_class: 'update_check_failed',
    error_code: errorCode,
    ...checkAttemptProperties(),
    ...updateStateProperties(),
  });
  return payload;
}

function runTrackedCheck(options: { manual: boolean; failureLabel: string }): Promise<void> {
  const { lifecycle } = updaterState;
  if (lifecycle.phase === 'downloading' || lifecycle.phase === 'native-preparing') {
    const win = currentMainWindow();
    if (options.manual && lifecycle.version && win) {
      sendUpdateRendererIpc(win, 'update:available', {
        version: lifecycle.version,
        isManual: true,
      });
      if (lifecycle.progress) sendUpdateRendererIpc(win, 'update:progress', lifecycle.progress);
    }
    return Promise.resolve();
  }
  if (lifecycle.phase === 'installing') return Promise.resolve();
  if (lifecycle.phase === 'downloaded') {
    const win = currentMainWindow();
    if (options.manual && win) {
      sendUpdateRendererIpc(win, 'update:downloaded', { version: lifecycle.candidate.version });
    }
    return Promise.resolve();
  }
  if (options.manual) beginManualCheck();
  if (updaterState.check.inFlight) return updaterState.check.inFlight.promise;

  const attempt = beginTrackedCheckAttempt(options.manual);
  const promise = Promise.resolve()
    .then(async () => {
      for (let originIndex = 0; originIndex < updaterState.feeds.urls.length; originIndex += 1) {
        selectUpdateFeed(originIndex);
        attempt.deferredError = null;
        updaterState.lifecycle = { phase: 'checking', attempt };
        try {
          const result = await autoUpdater.checkForUpdates();
          consumeNestedDownloadRejection(result);
          resetCheckRetryState();
          return;
        } catch (err: unknown) {
          const failure = attempt.deferredError ?? err;
          const hasFallback = originIndex + 1 < updaterState.feeds.urls.length;
          if (!attempt.terminalRecorded && hasFallback && isUpdateOriginFailoverEligible(failure)) {
            trackEvent('app_update_origin_failed', {
              feature_area: 'reliability',
              origin_index: originIndex,
              stage: 'check',
              manual: options.manual || updaterState.check.manualInProgress,
              ...checkAttemptProperties(),
            });
            console.warn(
              `[AutoUpdater] Authority ${originIndex + 1} failed; trying ${originIndex + 2}/${updaterState.feeds.urls.length}`
            );
            continue;
          }
          if (claimCheckTerminal(attempt)) {
            const isManual = consumeManualCheckFlag();
            const payload = recordCheckFailureTelemetry(failure, isManual);
            const win = currentMainWindow();
            if (isManual && win) {
              sendRendererIpc(win.webContents, 'update:error', payload);
            }
          }
          console.error(`[AutoUpdater] ${options.failureLabel}:`, getErrorMessage(failure));
          return;
        }
      }
    })
    .finally(() => {
      if (updaterState.check.inFlight?.attempt === attempt) updaterState.check.inFlight = null;
    });
  updaterState.check.inFlight = { attempt, promise };
  return promise;
}

function runManualCheck(): Promise<void> {
  resetCheckRetryState();
  return runTrackedCheck({ manual: true, failureLabel: 'Manual check failed' }).finally(() => {
    updaterState.check.scheduleBackground?.(nextBackgroundCheckDelay());
  });
}

function runBackgroundCheck(failureLabel: string): Promise<void> {
  if (updaterState.lifecycle.phase === 'downloaded') return maintainDownloadedUpdate();
  if (isOnline() === false) return Promise.resolve();
  return runTrackedCheck({ manual: false, failureLabel });
}

async function maintainDownloadedUpdate(): Promise<void> {
  const snapshot = updaterState.lifecycle;
  if (snapshot.phase !== 'downloaded') return;
  if (Date.now() - snapshot.downloadedAtMs <= STALE_DOWNLOAD_MS) return;
  const version = snapshot.candidate.version;
  const downloadedAt = snapshot.downloadedAtMs;
  const win = currentMainWindow();
  if (win) {
    sendUpdateRendererIpc(win, 'update:downloaded', { version, restartRequired: true });
  }
  if (snapshot.automaticRestartVersion === version) return;
  try {
    if (powerMonitor.getSystemIdleTime() <= AUTO_RESTART_IDLE_SECONDS) return;
    const dirty = await readCurrentDirtyState();
    const current = updaterState.lifecycle;
    if (
      dirty.hasDirtyWork ||
      current.phase !== 'downloaded' ||
      current.candidate.version !== version ||
      current.downloadedAtMs !== downloadedAt ||
      current.automaticRestartVersion === version ||
      powerMonitor.getSystemIdleTime() <= AUTO_RESTART_IDLE_SECONDS
    ) {
      return;
    }
    updaterState.lifecycle = { ...current, automaticRestartVersion: version };
    app.quit();
  } catch (error) {
    console.error('[AutoUpdater] Deferred idle restart:', error);
  }
}

type UpdateRendererChannel = Extract<
  MainSendChannel,
  'update:available' | 'update:downloaded' | 'update:error' | 'update:no-update' | 'update:progress'
>;

function sendUpdateRendererIpc<C extends UpdateRendererChannel>(
  win: BrowserWindow,
  channel: C,
  ...args: MainSendArguments<C>
): void {
  if (!win.isDestroyed()) {
    sendRendererIpc(win.webContents, channel, ...args);
  }
}

function sendSimulatedUpdateRendererIpc(
  win: BrowserWindow,
  channel: string,
  payload: unknown
): void {
  switch (channel) {
    case 'update:available':
      return sendUpdateRendererIpc(
        win,
        channel,
        payload as MainSendArguments<'update:available'>[0]
      );
    case 'update:downloaded':
      return sendUpdateRendererIpc(
        win,
        channel,
        payload as MainSendArguments<'update:downloaded'>[0]
      );
    case 'update:error':
      return sendUpdateRendererIpc(win, channel, payload as MainSendArguments<'update:error'>[0]);
    case 'update:no-update':
      return sendUpdateRendererIpc(
        win,
        channel,
        payload as MainSendArguments<'update:no-update'>[0]
      );
    case 'update:progress':
      return sendUpdateRendererIpc(
        win,
        channel,
        payload as MainSendArguments<'update:progress'>[0]
      );
    default:
      return;
  }
}

export interface InitAutoUpdaterOptions {
  allowPrerelease?: boolean;
  database?: Database.Database;
}

function configureExactCiRolloutDecision(): void {
  if (!updaterState.runtime.libraryRolloutDecision) {
    const currentDecision = autoUpdater.isUserWithinRollout;
    if (typeof currentDecision !== 'function') {
      throw new Error('electron-updater rollout decision is unavailable');
    }
    updaterState.runtime.libraryRolloutDecision = currentDecision;
  }
  const delegate = updaterState.runtime.libraryRolloutDecision;
  autoUpdater.isUserWithinRollout = async (updateInfo) => {
    const decision = resolveExactCiRolloutDecision({
      updateInfo,
      rolloutId: getInstallId(app.getPath('userData')),
    });
    switch (decision.kind) {
      case 'delegate':
        return delegate(updateInfo);
      case 'admit':
        console.log('[AutoUpdater] Exact CI rollout profile admitted.');
        return true;
      case 'reject':
        console.warn(`[AutoUpdater] Exact CI rollout profile rejected: ${decision.reason}.`);
        return false;
      default: {
        const exhaustive: never = decision;
        return exhaustive;
      }
    }
  };
}

function configureSchemaRecoveryRolloutDecision(): void {
  autoUpdater.isUserWithinRollout = async (updateInfo) => {
    const decision = resolveExactCiRolloutDecision({
      updateInfo,
      rolloutId: getInstallId(app.getPath('userData')),
    });
    if (decision.kind === 'reject') {
      console.warn(`[AutoUpdater] Schema recovery candidate rejected: ${decision.reason}.`);
      return false;
    }
    return true;
  };
}

export function openInstallerDownloadPage(open: (url: string) => void): void {
  if (!isCommunityBuild()) open('https://dnaforge.com/download');
}

export async function startSchemaUpdateRecovery(
  input: StartSchemaUpdateRecoveryInput
): Promise<SchemaUpdateRecoveryResult> {
  if (isCommunityBuild()) {
    return { kind: 'fallback-required', reason: 'no-update' };
  }
  const receiptPath = process.env[SCHEMA_UPDATE_RECOVERY_RECEIPT_ENV];
  const e2eReceiptEnabled =
    !app.isPackaged && process.env.WAYPOINT_TEST === '1' && Boolean(receiptPath);

  if (e2eReceiptEnabled) {
    return runSchemaUpdateRecovery({
      runningVersion: app.getVersion(),
      closeDatabase: input.closeDatabase,
      flushFatalDiagnostics: input.flushFatalDiagnostics,
      checkAndDownload: async () => ({
        kind: 'downloaded',
        targetVersion: SCHEMA_UPDATE_E2E_TARGET_VERSION,
      }),
      beginInstall: () => {
        writeFileSync(
          receiptPath!,
          `${JSON.stringify({
            kind: 'schema-update-recovery',
            dbVersion: input.error.dbVersion,
            supportedVersion: input.error.supportedVersion,
            appVersion: input.error.appVersion,
          })}\n`,
          { encoding: 'utf8', flag: 'wx', mode: 0o600 }
        );
        app.exit(0);
      },
      reportDiagnosticFailure: (stage, error) => {
        console.error(`[AutoUpdater] E2E schema recovery ${stage} failure:`, error);
      },
    });
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true;
  configureSchemaRecoveryRolloutDecision();

  let nativeInstallStarted = false;
  let installerFallbackOpened = false;
  const openInstallerFallbackOnce = (): void => {
    if (installerFallbackOpened) return;
    installerFallbackOpened = true;
    input.openCurrentInstaller();
  };
  const onUpdaterError = (error: Error): void => {
    if (!nativeInstallStarted) return;
    nativeInstallStarted = false;
    console.error('[AutoUpdater] Schema recovery native install failed:', error);
    openInstallerFallbackOnce();
    app.quit();
  };
  autoUpdater.on('error', onUpdaterError);

  const result = await runSchemaUpdateRecovery({
    runningVersion: app.getVersion(),
    closeDatabase: input.closeDatabase,
    flushFatalDiagnostics: input.flushFatalDiagnostics,
    checkAndDownload: async () => {
      updaterState.lifecycle = { phase: 'checking', attempt: null };
      const update = await checkAndDownloadStartupUpdate({
        updater: autoUpdater,
        feedUrls: resolveUpdateFeedUrls(),
        onAuthorityAttempt: (authorityIndex) =>
          console.log(`[AutoUpdater] Schema recovery checking authority ${authorityIndex + 1}.`),
      });
      if (update.kind === 'no-update') return { kind: 'no-update' };
      return { kind: 'downloaded', targetVersion: update.updateInfo.version };
    },
    beginInstall: (targetVersion) => {
      updaterState.lifecycle = {
        phase: 'downloaded',
        candidate: { version: targetVersion, fingerprint: '' },
        downloadedAtMs: Date.now(),
        automaticRestartVersion: null,
        nativePreparedCandidate: '',
      };
      setQuitConsentGranted();
      nativeInstallStarted = true;
      const install = quitAndInstall();
      if (install.status === 'failed') {
        nativeInstallStarted = false;
        throw new Error(install.message);
      }
    },
    reportDiagnosticFailure: (stage, error) => {
      console.error(`[AutoUpdater] Schema recovery ${stage} failure:`, error);
      trackEvent('app_update_error', {
        feature_area: 'reliability',
        error_class: 'schema_update_recovery_failed',
        error_code: 'unknown',
        stage,
        reason: 'unknown',
        manual: false,
      });
    },
  });

  if (result.kind === 'fallback-required') {
    autoUpdater.removeListener('error', onUpdaterError);
  }
  return result;
}

export function initAutoUpdater(
  mainWindow: BrowserWindow | (() => BrowserWindow | null),
  opts: InitAutoUpdaterOptions = {}
): void {
  updaterState.runtime.getMainWindow =
    typeof mainWindow === 'function' ? mainWindow : () => mainWindow;
  updaterState.runtime.database = opts.database;
  updaterState.runtime.downloadEpisodes = new UpdateDownloadEpisodes(opts.database);

  if (
    isValidationAppIdentity({
      isPackaged: app.isPackaged,
      appName: app.isPackaged ? app.getName() : '',
    })
  ) {
    console.log('[AutoUpdater] Disabled for the signed validation application identity.');
    registerInertHandlers('The signed validation application cannot install production updates.');
    return;
  }

  if (isCommunityBuild()) {
    console.log('[AutoUpdater] Disabled in community builds.');
    registerInertHandlers(
      'Community builds do not install updates. Build the new version from source.'
    );
    return;
  }

  if (isMacTeamIdCutoverBuild()) {
    console.log(
      '[AutoUpdater] Squirrel.Mac disabled for the one-time Team ID cutover bridge release.'
    );
    return;
  }

  const testMode = !app.isPackaged && FORCE_UPDATER;

  if (!app.isPackaged && !testMode) {
    console.log('[AutoUpdater] Skipping in dev mode');
    registerRetryHandler();
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = Boolean(opts.allowPrerelease);
  autoUpdater.disableWebInstaller = true;
  configureExactCiRolloutDecision();

  if (testMode) {
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.autoDownload = false;
    autoUpdater.logger = console;
  }

  updaterState.feeds.urls = resolveUpdateFeedUrls();
  updaterState.feeds.selectedIndex = -1;
  resetUpdaterLifecycleToIdle();
  selectUpdateFeed(0);

  autoUpdater.on('update-available', (info) => {
    const activeCheck = updaterState.check.activeAttempt;
    const shouldRecordCheckCompletion = claimCheckTerminal(activeCheck);
    if (shouldRecordCheckCompletion) resetCheckRetryState();
    console.log('[AutoUpdater] Update available:', info.version);
    const startedAtMs = Date.now();
    const fingerprint = updateCandidateFingerprint(info);
    const currentDownloaded = activeDownloadedSnapshot();
    const matchesDownloaded = Boolean(
      currentDownloaded &&
        info.version === currentDownloaded.candidate.version &&
        (!fingerprint || fingerprint === currentDownloaded.candidate.fingerprint)
    );
    if (!matchesDownloaded) {
      if (updaterState.lifecycle.phase === 'native-preparing') {
        updaterState.lifecycle.cancel();
      }
      const expectedCandidate = updaterState.feeds.fallbackAttempt
        ? updaterState.feeds.fallbackAttempt.expectedCandidate
        : fingerprint;
      updaterState.lifecycle = {
        phase: 'downloading',
        version: info.version,
        startedAtMs,
        progress: null,
        expectedCandidate,
      };
    }
    const newDownloadEpisode = updaterState.runtime.downloadEpisodes.begin(
      fingerprint,
      app.getVersion(),
      startedAtMs,
      shouldRecordCheckCompletion ? activeCheck?.operationId : undefined
    );
    let recordedAvailable = false;
    if (newDownloadEpisode && fingerprint) {
      const properties = {
        operation_id: updaterState.runtime.downloadEpisodes.operationId!,
        occurred_at_ms: startedAtMs,
        version: info.version,
        ...(shouldRecordCheckCompletion && activeCheck
          ? { parent_action_id: activeCheck.operationId }
          : {}),
      };
      if (autoUpdater.autoDownload) {
        if (
          !recordUpdateDownloadMeasurement(
            updaterState.runtime.database,
            'app_update_download_started',
            properties
          )
        )
          trackEvent('app_update_download_started', properties);
      } else {
        recordedAvailable = recordUpdateDownloadMeasurement(
          updaterState.runtime.database,
          'app_update_available',
          properties
        );
      }
    }
    const isManual = consumeManualCheckFlag();
    const win = currentMainWindow();
    if (win) {
      sendUpdateRendererIpc(win, 'update:available', { version: info.version, isManual });
    }
    if (newDownloadEpisode && !recordedAvailable)
      trackEvent('app_update_available', { version: info.version });
    if (shouldRecordCheckCompletion) {
      trackEvent('app_update_check_completed', {
        feature_area: 'reliability',
        success: true,
        manual: isManual,
        ...checkAttemptProperties(),
        ...updateStateProperties(),
      });
    }
  });

  autoUpdater.on('update-not-available', (info) => {
    const shouldRecordCheckCompletion = claimCheckTerminal(updaterState.check.activeAttempt);
    if (shouldRecordCheckCompletion) resetCheckRetryState();
    const isManual = consumeManualCheckFlag();
    if (
      updaterState.lifecycle.phase !== 'downloaded' &&
      updaterState.lifecycle.phase !== 'installing'
    ) {
      updaterState.lifecycle = { phase: 'idle' };
    }
    if (isManual) {
      console.log('[AutoUpdater] Manual check: up to date at', info.version);
      const win = currentMainWindow();
      if (win) {
        sendUpdateRendererIpc(win, 'update:no-update', { version: info.version });
      }
    }
    if (shouldRecordCheckCompletion) {
      trackEvent('app_update_check_completed', {
        feature_area: 'reliability',
        success: true,
        manual: isManual,
        ...checkAttemptProperties(),
        ...updateStateProperties(),
      });
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    console.log('[AutoUpdater] Update downloaded:', info.version);
    const fingerprint = updateCandidateFingerprint(info);
    const publishRestartReady = (nativePreparedKey = ''): void => {
      const recovery = updaterState.install.pendingRecovery;
      if (recovery) {
        updaterState.install.pendingRecovery = null;
        if (info.version !== recovery.targetVersion) {
          try {
            clearInstallIntent();
          } catch (error) {
            console.error('[AutoUpdater] Could not clear superseded install intent:', error);
          }
        }
      }
      let downloadedAtMs = Date.now();
      if (opts.database) {
        try {
          opts.database
            .prepare(
              'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
                'ON CONFLICT(key) DO UPDATE SET updated_at = CASE WHEN settings.value = excluded.value ' +
                'THEN settings.updated_at ELSE excluded.updated_at END, value = excluded.value'
            )
            .run(DOWNLOADED_UPDATE_TARGET_SETTING, info.version, Date.now());
          const row = opts.database
            .prepare('SELECT updated_at FROM settings WHERE key = ?')
            .get(DOWNLOADED_UPDATE_TARGET_SETTING) as { updated_at?: unknown } | undefined;
          downloadedAtMs = typeof row?.updated_at === 'number' ? row.updated_at : Date.now();
        } catch (error) {
          console.error('[AutoUpdater] Could not persist downloaded update target:', error);
        }
      }
      updaterState.lifecycle = {
        phase: 'downloaded',
        candidate: { version: info.version, fingerprint },
        downloadedAtMs,
        automaticRestartVersion: null,
        nativePreparedCandidate: nativePreparedKey,
      };
      const win = currentMainWindow();
      if (win) {
        sendUpdateRendererIpc(win, 'update:downloaded', { version: info.version });
      }
      const episode = updaterState.runtime.downloadEpisodes.complete(
        fingerprint,
        app.getVersion(),
        Date.now()
      );
      if (episode) {
        const { newEpisode, ...properties } = episode;

        if (
          !fingerprint ||
          !recordUpdateDownloadMeasurement(
            updaterState.runtime.database,
            'app_update_downloaded',
            { version: info.version, ...properties },
            { requireExistingAuthority: !newEpisode }
          )
        ) {
          trackEvent('app_update_downloaded', {
            version: info.version,
            ...downloadTelemetryProperties(properties),
          });
        }
      }
    };

    if (process.platform !== 'darwin' || !app.isPackaged) {
      publishRestartReady();
      return;
    }

    const candidateKey = fingerprint || `version:${info.version}`;
    if (
      updaterState.lifecycle.phase === 'native-preparing' &&
      updaterState.lifecycle.candidateKey === candidateKey
    ) {
      return;
    }
    if (
      updaterState.lifecycle.phase === 'downloaded' &&
      updaterState.lifecycle.nativePreparedCandidate === candidateKey
    ) {
      publishRestartReady(candidateKey);
      return;
    }

    if (updaterState.lifecycle.phase === 'native-preparing') {
      updaterState.lifecycle.cancel();
    }
    const startedAtMs = Date.now();
    appendBootLog('update_native_preparation_started');
    const progress: DownloadProgress = { percent: 100, bytesPerSecond: 0 };
    const win = currentMainWindow();
    if (win) {
      sendUpdateRendererIpc(win, 'update:progress', progress);
    }
    let settled = false;
    const cancel = (): void => {
      settled = true;
      clearTimeout(timer);
      nativeMacUpdater.removeListener('update-downloaded', prepared);
    };
    const prepared = (): void => {
      if (settled) return;
      cancel();
      appendBootLog(`update_native_preparation_ready duration_ms=${Date.now() - startedAtMs}`);
      publishRestartReady(candidateKey);
    };
    const timer = setTimeout(() => {
      cancel();
      reportTerminalDownloadFailure(
        new Error('Native update preparation timed out.'),
        'native-preparation',
        info.version
      );
    }, 120_000);
    timer.unref();
    updaterState.lifecycle = {
      phase: 'native-preparing',
      version: info.version,
      candidateKey,
      startedAtMs,
      progress,
      cancel,
    };
    nativeMacUpdater.on('update-downloaded', prepared);
    try {
      updaterState.install.macNativePreparationStarted = true;
      nativeMacUpdater.checkForUpdates();
    } catch (error) {
      cancel();
      reportTerminalDownloadFailure(error, 'native-preparation', info.version);
    }
  });

  autoUpdater.on('error', (err) => {
    const currentLifecycle = updaterState.lifecycle;
    const nativePreparationFailed = currentLifecycle.phase === 'native-preparing';
    if (currentLifecycle.phase === 'native-preparing') {
      currentLifecycle.cancel();
    }
    const stage: 'check' | 'download' | 'install' =
      currentLifecycle.phase === 'installing'
        ? 'install'
        : currentLifecycle.phase === 'downloading' || currentLifecycle.phase === 'native-preparing'
          ? 'download'
          : 'check';
    if (updaterState.feeds.fallbackAttempt) {
      const attempt = updaterState.feeds.fallbackAttempt;
      if (!isUpdateOriginFailoverEligible(err)) {
        attempt.terminalRecorded = true;
        attempt.deferredError = err;
        updaterState.feeds.fallbackAttempt = null;
        reportTerminalDownloadFailure(err, 'download', attempt.version);
        return;
      }
      if (!attempt.terminalRecorded) {
        attempt.deferredError = err;
      }
      return;
    }
    if (stage === 'install') {
      reportTerminalInstallFailure(err);
      app.relaunch();
      app.quit();
      return;
    }
    const activeCheck = updaterState.check.activeAttempt;
    if (
      stage === 'check' &&
      activeCheck &&
      updaterState.check.inFlight?.attempt === activeCheck &&
      !activeCheck.terminalRecorded
    ) {
      activeCheck.deferredError = err;
      return;
    }
    if (
      stage === 'download' &&
      currentLifecycle.phase === 'downloading' &&
      currentLifecycle.expectedCandidate &&
      updaterState.feeds.selectedIndex + 1 < updaterState.feeds.urls.length &&
      isUpdateOriginFailoverEligible(err)
    ) {
      const nextOriginIndex = updaterState.feeds.selectedIndex + 1;
      const attempt: FallbackDownloadAttempt = {
        generation: (updaterState.feeds.fallbackGeneration += 1),
        version: currentLifecycle.version,
        expectedCandidate: currentLifecycle.expectedCandidate,
        deferredError: null,
        terminalRecorded: false,
      };
      updaterState.feeds.fallbackAttempt = attempt;
      trackEvent('app_update_origin_failed', {
        feature_area: 'reliability',
        origin_index: updaterState.feeds.selectedIndex,
        stage: 'download',
      });
      setTimeout(() => void runFallbackDownload(nextOriginIndex, attempt.generation), 0);
      return;
    }
    const isManual = consumeManualCheckFlag();
    if (stage === 'check' && !claimCheckTerminal(activeCheck)) {
      console.error('[AutoUpdater] Ignoring duplicate check error after terminal rejection:', err);
      return;
    }
    const activeVersion = lifecycleVersion();
    const lastProgress = lifecycleProgress();
    const payload =
      stage === 'check'
        ? recordCheckFailureTelemetry(err, isManual)
        : buildUpdateErrorPayload(
            err,
            stage,
            isManual,
            nativePreparationFailed ? 'native-preparation' : stage,
            activeVersion
          );
    console.error(`[AutoUpdater] ${stage} error (manual=${isManual}):`, payload.message);
    if (isManual || stage !== 'check') {
      const win = currentMainWindow();
      if (win) {
        sendUpdateRendererIpc(win, 'update:error', payload);
      }
    }
    const reason = payload.reason ?? 'unknown';
    const errorCode = reason === 'no-manifest' ? 'no_manifest' : reason;
    const errorClass = stage === 'download' ? 'update_download_failed' : 'update_check_failed';
    if (stage !== 'check') {
      trackEvent('app_update_error', {
        feature_area: 'reliability',
        error_class: errorClass,
        ...downloadTelemetryProperties(updaterState.runtime.downloadEpisodes.fail(Date.now())),
        error_code: errorCode,
        stage,
        reason,
        manual: isManual,
        ...(activeVersion ? { version: activeVersion } : {}),
      });
    }
    updaterState.lifecycle = {
      phase: 'failed',
      version: activeVersion,
      progress: lastProgress,
      preservedDownload: activeDownloadedSnapshot(),
    };
  });

  autoUpdater.on('download-progress', (progress) => {
    const nextProgress: DownloadProgress = {
      percent: progress.percent,
      bytesPerSecond: progress.bytesPerSecond,
    };
    if (updaterState.lifecycle.phase === 'downloading') {
      updaterState.lifecycle = { ...updaterState.lifecycle, progress: nextProgress };
    }
    const win = currentMainWindow();
    if (win) {
      sendUpdateRendererIpc(win, 'update:progress', nextProgress);
    }
  });

  if (updaterState.install.pendingRecovery) {
    void runBackgroundCheck('Install recovery check failed');
  }

  const initialDelay = testMode ? TEST_INITIAL_DELAY_MS : INITIAL_CHECK_DELAY_MS;
  let stopped = false;
  let checkHandle: ReturnType<typeof setTimeout> | null = null;
  updaterState.check.scheduleBackground = (delay) => {
    if (stopped) return;
    if (checkHandle) clearTimeout(checkHandle);
    checkHandle = setTimeout(() => {
      checkHandle = null;
      void runBackgroundCheck('Periodic check failed').finally(() => {
        updaterState.check.scheduleBackground?.(nextBackgroundCheckDelay());
      });
    }, delay);
  };
  updaterState.check.scheduleBackground(initialDelay);

  app.on('will-quit', () => {
    stopped = true;
    updaterState.check.scheduleBackground = null;
    if (checkHandle) {
      clearTimeout(checkHandle);
      checkHandle = null;
    }
    if (updaterState.check.manualTimer) {
      clearTimeout(updaterState.check.manualTimer);
      updaterState.check.manualTimer = null;
      updaterState.check.manualInProgress = false;
    }
  });

  registerRetryHandler();
}

function registerInertHandlers(message: string): void {
  updaterState.runtime.disposeHandlers?.();
  updaterState.runtime.disposeHandlers = handleGroup(updateContract, {
    retry: () => undefined,
    checkManual: () => undefined,
    install: (): UpdateInstallResult => ({ status: 'failed', message }),
  });
  mainIpc.removeHandler?.('update:simulate');
  mainIpc.handle('update:simulate', () => undefined);
}

function registerRetryHandler(): void {
  updaterState.runtime.disposeHandlers?.();
  updaterState.runtime.disposeHandlers = handleGroup(updateContract, {
    retry: () => runManualCheck(),
    install: (_event, expectedVersion) => installUpdate(expectedVersion),
    checkManual: async () => {
      if (!app.isPackaged && !FORCE_UPDATER) {
        const win = currentMainWindow();
        if (win) {
          sendRendererIpc(win.webContents, 'update:no-update', {
            version: app.getVersion(),
            isDevMode: true,
          });
        }
        return;
      }
      await runManualCheck();
    },
  });

  mainIpc.removeHandler?.('update:simulate');
  mainIpc.handle('update:simulate', (_event, channel: unknown, payload: unknown) => {
    if (app.isPackaged) return;
    if (typeof channel !== 'string') return;
    const win = currentMainWindow();
    if (win) {
      sendSimulatedUpdateRendererIpc(win, channel, payload ?? {});
    }
  });
}

function currentReadyUpdateCandidate(): DownloadedUpdateCandidate | null {
  const downloaded = activeDownloadedSnapshot();
  return downloaded && downloaded.candidate.version ? downloaded.candidate : null;
}

export function readUpdateInstallCandidate(): DownloadedUpdateCandidate | null {
  return updaterState.install.candidate ?? currentReadyUpdateCandidate();
}

function isCurrentInstallCandidate(candidate: DownloadedUpdateCandidate): boolean {
  const ready = currentReadyUpdateCandidate();
  return Boolean(
    ready && candidate.version === ready.version && candidate.fingerprint === ready.fingerprint
  );
}

function supersededInstallRequest(): UpdateInstallResult {
  return {
    status: 'failed',
    message: 'The downloaded update changed before restart.',
    readyVersion: currentReadyUpdateCandidate()?.version ?? null,
  };
}

export async function installUpdate(expectedVersion?: string): Promise<UpdateInstallResult> {
  const candidate = currentReadyUpdateCandidate();
  if (expectedVersion !== undefined && expectedVersion !== candidate?.version)
    return supersededInstallRequest();
  if (!candidate) return { status: 'failed', message: 'No downloaded update is ready to install.' };
  const requestId = randomUUID();
  const requestedAt = Date.now();
  const parentDownload = updaterState.runtime.downloadEpisodes.operationId;
  const requestState = updateStateProperties();
  const dirty = await readCurrentDirtyState();
  if (!isCurrentInstallCandidate(candidate)) return supersededInstallRequest();
  const win = currentMainWindow();

  if (dirty.hasDirtyWork) {
    const decision = await showUnsavedWorkDialog(win, {
      staged: true,
      details: dirty.details,
    });
    if (decision === 'cancel') {
      trackEvent('app_update_restart_decided', {
        operation_id: requestId,
        version: candidate.version,
        outcome: 'cancelled',
        ...downloadTelemetryParent(parentDownload),
        occurred_at_ms: Date.now(),
        origin_started_at_ms: requestedAt,
        ...requestState,
      });
      if (!isCurrentInstallCandidate(candidate)) return supersededInstallRequest();
      return { status: 'cancelled' };
    }
    if (!isCurrentInstallCandidate(candidate)) return supersededInstallRequest();
    setQuitConsentGranted();
  }
  appendBootLog('update_restart_requested');
  updaterState.install.restartRequestId = requestId;
  updaterState.install.candidate = candidate;
  trackEvent('app_update_restart_decided', {
    operation_id: requestId,
    version: candidate.version,
    outcome: 'started',
    ...downloadTelemetryParent(parentDownload),
    occurred_at_ms: Date.now(),
    origin_started_at_ms: requestedAt,
    ...requestState,
  });
  app.quit();
  return { status: 'started' };
}

export function requestSaveAll(win: BrowserWindow, timeoutMs = 10_000): Promise<void> {
  const rendererGoneError = () =>
    new SaveAllError([
      { documentId: null, error: 'The editor stopped before confirming that changes were saved.' },
    ]);
  if (win.isDestroyed()) return Promise.reject(rendererGoneError());
  const renderer = win.webContents;
  if (renderer.isDestroyed()) return Promise.reject(rendererGoneError());
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let remaining = timeoutMs;
    let expiresAt = 0;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopWatchingPicker();
      mainIpc.removeListener('app:saveAllDone', onDone);
      renderer.removeListener('destroyed', onRendererGone);
      renderer.removeListener('render-process-gone', onRendererGone);
      if (error) reject(error);
      else resolve();
    };
    const onRendererGone = (): void => finish(rendererGoneError());
    const onDone = (
      event: Electron.IpcMainEvent,
      acknowledgedRequestId: string,
      result?: SaveAllResult
    ): void => {
      if (event.sender !== renderer || acknowledgedRequestId !== requestId) return;
      if (result === undefined || result?.status === 'saved') {
        finish();
        return;
      }
      if (result?.status === 'cancelled') {
        finish(new SaveAllCancelled());
        return;
      }
      const validFailures =
        result?.status === 'failed' &&
        Array.isArray(result.failures) &&
        result.failures.every(
          (failure) =>
            failure &&
            (failure.documentId === null || typeof failure.documentId === 'string') &&
            (failure.path === undefined || typeof failure.path === 'string') &&
            typeof failure.error === 'string'
        );
      finish(
        new SaveAllError(
          validFailures
            ? result.failures
            : [{ documentId: null, error: 'The editor did not return a valid save result.' }]
        )
      );
    };
    const timedOut = () => {
      if (settled) return;
      console.warn('[AutoUpdater] Save-all request timed out');
      finish(
        new SaveAllError([
          { documentId: null, error: 'Saving timed out before the editor confirmed completion.' },
        ])
      );
    };
    const stopWatchingPicker = watchSequencePackageSavePicker(renderer, (open) => {
      if (open && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        remaining = Math.max(0, expiresAt - performance.now());
      } else if (!open && timer === undefined) {
        expiresAt = performance.now() + remaining;
        timer = setTimeout(timedOut, remaining);
      }
    });
    mainIpc.on('app:saveAllDone', onDone);
    renderer.once('destroyed', onRendererGone);
    renderer.once('render-process-gone', onRendererGone);
    try {
      sendRendererIpc(renderer, 'app:saveAll', requestId);
    } catch (error) {
      finish(new SaveAllError(failedSaveAllResult(error).failures));
    }
  });
}

export function isUpdateDownloaded(): boolean {
  return activeDownloadedSnapshot() !== null;
}

export function isUpdateInstalling(): boolean {
  return updaterState.lifecycle.phase === 'installing';
}

export function getDownloadedVersion(): string {
  return activeDownloadedSnapshot()?.candidate.version ?? '';
}

export function hasStartedMacUpdatePreparation(): boolean {
  return (
    process.platform === 'darwin' &&
    app.isPackaged &&
    updaterState.install.macNativePreparationStarted
  );
}

export function refuseUpdateRestartAfterShutdownFailure(error: unknown): void {
  recordUpdateInstallOutcome('failed', 'shutdown_failed');
  reportTerminalInstallFailure(error);
  restoreDownloadedUpdateAfterQuitCancellation();
}

export function restoreDownloadedUpdateAfterQuitCancellation(): void {
  const preserved =
    activeDownloadedSnapshot() ??
    (updaterState.lifecycle.phase === 'failed' ? updaterState.lifecycle.preservedDownload : null);
  if (!preserved && !updaterState.install.candidate) return;
  if (preserved) {
    updaterState.lifecycle = { phase: 'downloaded', ...preserved };
  }
  recordUpdateInstallOutcome('cancelled', 'quit_cancelled');
  updaterState.install.acceptedIntent = null;
  updaterState.install.candidate = null;
  updaterState.install.restartRequestId = undefined;
  try {
    clearInstallIntent();
  } catch (error) {
    console.error('[AutoUpdater] Could not clear cancelled install intent:', error);
  }
  const win = currentMainWindow();
  if (preserved && win) {
    sendUpdateRendererIpc(win, 'update:downloaded', { version: preserved.candidate.version });
  }
}

export function prepareUpdateInstallIntent(
  candidate = readUpdateInstallCandidate()
): UpdateInstallResult {
  if (!candidate) return { status: 'failed', message: 'No downloaded update is ready to install.' };
  if (!isCurrentInstallCandidate(candidate)) return supersededInstallRequest();
  if (
    updaterState.install.acceptedIntent?.targetVersion === candidate.version &&
    !updaterState.install.acceptedIntent.measurement?.terminal
  )
    return { status: 'started' };
  const fromVersion = app.getVersion();
  const priorIntent = readInstallIntent();
  const matchesTransition = (intent: Pick<UpdateInstallIntent, 'fromVersion' | 'targetVersion'>) =>
    intent.fromVersion === fromVersion && intent.targetVersion === candidate.version;
  const parentIntent = [priorIntent, updaterState.install.previousAttempt].find(
    (intent) => intent && matchesTransition(intent)
  );
  const parentMeasurement = parentIntent?.measurement;

  const parentAttemptId = isUpdateInstallMeasurementPermitted(
    updaterState.runtime.database,
    parentMeasurement
  )
    ? parentMeasurement?.operationId
    : undefined;
  const intent: UpdateInstallIntent = {
    fromVersion,
    targetVersion: candidate.version,
    attemptedAt: Date.now(),
    measurement: createUpdateInstallMeasurement(
      updaterState.runtime.database,
      updaterState.install.restartRequestId,
      parentAttemptId,
      updaterState.runtime.downloadEpisodes.operationId
    ),
  };
  try {
    persistInstallIntent(intent);
    updaterState.install.acceptedIntent = intent;
    updaterState.install.candidate = candidate;
    recordUpdateInstallMeasurement(
      updaterState.runtime.database,
      intent,
      true,
      readInstallTelemetryReceipt
    );
    return { status: 'started' };
  } catch (error) {
    reportTerminalInstallFailure(error);
    return { status: 'failed', message: getErrorMessage(error) };
  }
}

function recordInstallIntentOutcome(
  intent: UpdateInstallIntent | null,
  outcome: 'succeeded' | 'failed' | 'cancelled',
  code:
    | 'version_advanced'
    | 'same_version_relaunch'
    | 'shutdown_failed'
    | 'native_install_failed'
    | 'quit_cancelled'
): void {
  if (!intent?.measurement || intent.measurement.terminal) return;
  updaterState.install.previousAttempt = {
    fromVersion: intent.fromVersion,
    measurement: intent.measurement,
    targetVersion: intent.targetVersion,
  };
  intent.measurement.terminal = { outcome, code, occurredAtMs: Date.now(), bootId: UPDATE_BOOT_ID };
  try {
    persistInstallIntent(intent);
  } catch {
    console.warn('[AutoUpdater] Install outcome persistence unavailable.');
  }
  recordUpdateInstallMeasurement(
    updaterState.runtime.database,
    intent,
    false,
    readInstallTelemetryReceipt
  );
}

export function recordUpdateInstallOutcome(
  outcome: 'succeeded' | 'failed' | 'cancelled',
  code:
    | 'version_advanced'
    | 'same_version_relaunch'
    | 'shutdown_failed'
    | 'native_install_failed'
    | 'quit_cancelled'
): void {
  recordInstallIntentOutcome(updaterState.install.acceptedIntent, outcome, code);
}

export function quitAndInstall(): UpdateInstallResult {
  if (updaterState.lifecycle.phase === 'installing') {
    app.quit();
    return { status: 'started' };
  }
  const prepared = prepareUpdateInstallIntent();
  if (prepared.status === 'failed') {
    if (updaterState.install.candidate) restoreDownloadedUpdateAfterQuitCancellation();
    return prepared;
  }
  const downloaded = activeDownloadedSnapshot();
  if (!downloaded) {
    return { status: 'failed', message: 'No downloaded update is ready to install.' };
  }
  updaterState.lifecycle = { phase: 'installing', ...downloaded };
  try {
    appendBootLog('update_native_install_started');
    autoUpdater.quitAndInstall(true, true);
    return { status: 'started' };
  } catch (error: unknown) {
    reportTerminalInstallFailure(error);
    return { status: 'failed', message: getErrorMessage(error) };
  }
}

export function checkForVersionUpgrade(db: Database.Database): void {
  const currentVersion = app.getVersion();
  const installIntent = readInstallIntent();
  updaterState.runtime.database = db;
  let lastVersion: string | null = null;
  let downloadedUpdateTarget: string | null = null;
  let legacyBridgeConsumed = false;
  try {
    const selectSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
    const lastVersionRow = selectSetting.get(LAST_APP_VERSION_SETTING) as
      | { value: string }
      | undefined;
    const downloadedTargetRow = selectSetting.get(DOWNLOADED_UPDATE_TARGET_SETTING) as
      | { value: string }
      | undefined;
    const legacyBridgeRow = selectSetting.get(LEGACY_UNMARKED_UPDATE_BRIDGE_SETTING) as
      | { value: string }
      | undefined;
    lastVersion = lastVersionRow?.value ?? null;
    downloadedUpdateTarget = downloadedTargetRow?.value ?? null;
    legacyBridgeConsumed = legacyBridgeRow?.value === 'true';
  } catch (error) {
    console.error('[AutoUpdater] Failed to read persisted version state:', error);
    return;
  }

  const permittedInstallMeasurement = isUpdateInstallMeasurementPermitted(
    db,
    installIntent?.measurement
  )
    ? installIntent?.measurement
    : undefined;
  const versionChanged = Boolean(lastVersion && lastVersion !== currentVersion);
  const exactDownloadedTransition = downloadedUpdateTarget === currentVersion;
  const exactIntentTransition = Boolean(
    installIntent &&
    lastVersion === installIntent.fromVersion &&
    currentVersion === installIntent.targetVersion &&
    currentVersion !== installIntent.fromVersion
  );
  const legacyUnmarkedTransition =
    versionChanged && downloadedUpdateTarget === null && !legacyBridgeConsumed;
  if (
    lastVersion &&
    versionChanged &&
    (exactDownloadedTransition || exactIntentTransition || legacyUnmarkedTransition)
  ) {
    const transitionMeasurement = exactIntentTransition ? permittedInstallMeasurement : undefined;
    trackEvent('app_update_installed', {
      $insert_id: transitionMeasurement?.launchEventId ?? UPDATE_BOOT_ID,
      from_version: lastVersion,
      to_version: currentVersion,
      update_qualification: exactIntentTransition
        ? installIntent?.measurement?.terminal &&
          installIntent.measurement.terminal.outcome !== 'succeeded'
          ? 'late_intent_transition'
          : 'exact_install_intent'
        : exactDownloadedTransition
          ? 'exact_download_marker'
          : 'legacy_bridge',
      update_boot_id: UPDATE_BOOT_ID,
      ...(transitionMeasurement ? { operation_id: transitionMeasurement.operationId } : {}),
    });
  }

  if (installIntent?.measurement) {
    if (exactIntentTransition) {
      recordInstallIntentOutcome(installIntent, 'succeeded', 'version_advanced');
    } else if (lastVersion === currentVersion && currentVersion === installIntent.fromVersion) {
      recordInstallIntentOutcome(installIntent, 'failed', 'same_version_relaunch');
    }
    recordUpdateInstallMeasurement(db, installIntent, false, readInstallTelemetryReceipt);
  }

  const sameVersionAfterInstallAttempt = Boolean(
    installIntent &&
    lastVersion === currentVersion &&
    currentVersion === installIntent.fromVersion &&
    installIntent.targetVersion !== currentVersion
  );
  if (installIntent && sameVersionAfterInstallAttempt) {
    updaterState.install.pendingRecovery = installIntent;
    resetUpdaterLifecycleToIdle();
    trackEvent('app_update_error', {
      feature_area: 'reliability',
      error_class: 'update_install_did_not_advance',
      error_code: 'same_version_relaunch',
      stage: 'install',
      reason: 'unknown',
      manual: false,
      version: installIntent.targetVersion,
      ...(permittedInstallMeasurement
        ? {
            operation_id: permittedInstallMeasurement.operationId,
            origin_boot_id: permittedInstallMeasurement.originBootId,
            origin_started_at_ms: installIntent.attemptedAt,
            occurred_at_ms: Date.now(),
            update_boot_id: UPDATE_BOOT_ID,
          }
        : {}),
    });
  } else {
    updaterState.install.pendingRecovery = null;
  }

  try {
    db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(LAST_APP_VERSION_SETTING, currentVersion, Date.now());
    if (!legacyBridgeConsumed) {
      db.prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ).run(LEGACY_UNMARKED_UPDATE_BRIDGE_SETTING, 'true', Date.now());
    }
    if (versionChanged) {
      db.prepare('DELETE FROM settings WHERE key = ?').run(DOWNLOADED_UPDATE_TARGET_SETTING);
    }
    if (exactIntentTransition) {
      clearInstallIntent();
    }
  } catch (error) {
    console.error('[AutoUpdater] Failed to persist version upgrade state:', error);
  }
}

export function _setUpdateDownloadedForTest(value: boolean, version?: string): void {
  if (value) {
    const resolvedVersion = version ?? (getDownloadedVersion() || app.getVersion());
    updaterState.lifecycle = {
      phase: 'downloaded',
      candidate: { version: resolvedVersion, fingerprint: '' },
      downloadedAtMs: Date.now(),
      automaticRestartVersion: null,
      nativePreparedCandidate: '',
    };
    return;
  }
  resetUpdaterLifecycleToIdle();
}

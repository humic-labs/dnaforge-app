import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import type { UpdateInstallMeasurement } from '../../apps/desktop/src/main/update-install-telemetry';
import { test, expect, fileTreeItemByName, waitForMainTestBridge } from './electron-fixtures';
import { withElectronMainContextRetry } from './custom-reference-import/native-open-dialog';
import { startMockUpdateServer, type MockUpdateServer } from './helpers/mock-update-server';
import { updateIPC } from './helpers/update-ipc';
import {
  startUpdaterRecoveryCollector,
  type UpdaterRecoveryCollector,
} from './helpers/updater-recovery-collector';

type Candidate = {
  downloadedFile: string;
  path: string;
  sha512: string;
  releaseDate: string;
  version: string;
  files: Array<{ url: string; sha512: string; size: number }>;
};
type MainBridge = {
  emitUpdaterDownloadForTest(info: Candidate): Promise<void>;
  cancelUpdateInstallIntentForTest(): Promise<void>;
  prepareUpdateInstallIntentForTest(): { status: string };
};

export function registerUpdaterOperationRecoveryTests(): void {
  let collector: UpdaterRecoveryCollector;
  let feed: MockUpdateServer;
  let previous: Record<string, string | undefined>;
  let offerUpdate = false;
  const key = ['phc', 'e2e3363', 'updater', 'fixture'].join('_');
  const privateMarker = 'E2E3363_PRIVATE_INSTALLER';
  const emptyHash = createHash('sha512').update('').digest('base64');

  const assets =
    process.platform === 'darwin'
      ? ['DNAForge-999.0.0-arm64.dmg', 'DNAForge-999.0.0-arm64-mac.zip']
      : process.platform === 'win32'
        ? ['DNAForge-999.0.0.exe', 'DNAForge-999.0.0-full.nupkg']
        : ['DNAForge-999.0.0.AppImage'];
  const info: Candidate = {
    downloadedFile: `${privateMarker}.zip`,
    path: assets[0],
    sha512: emptyHash,
    releaseDate: new Date().toISOString(),
    version: '999.0.0',
    files: assets.map((url) => ({ url, sha512: emptyHash, size: 0 })),
  };

  test.use({ startupMode: 'production-empty', sidecarOwnership: 'electron' });

  let firstFailure: { value: unknown } | undefined;
  let cleanupStarted = false;

  async function closeRecoveryServers(): Promise<void> {
    if (cleanupStarted) return;
    cleanupStarted = true;
    let cleanupPrimary: { value: unknown } | undefined;
    const secondary: Array<{ stage: string; thrownType: string }> = [];
    const attempt = async (stage: string, action: () => unknown): Promise<void> => {
      try {
        await action();
      } catch (value) {
        if (!firstFailure) {
          firstFailure = { value };
          cleanupPrimary = firstFailure;
        } else if (secondary.length < 8) {
          secondary.push({ stage, thrownType: value === null ? 'null' : typeof value });
        }
      }
    };
    for (const [name, value] of Object.entries(previous ?? {})) {
      await attempt(`env:${name}`, () => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      });
    }

    if (feed) await attempt('feed.stop', () => feed.stop());
    if (collector) await attempt('collector.close', () => collector.close());
    if (secondary.length) {
      try {
        console.error('[E2E3363 recovery cleanup secondary]', secondary);
      } catch (ignoredError) {
        void ignoredError;
      }
    }
    if (cleanupPrimary) throw cleanupPrimary.value;
  }

  test.beforeAll(async () => {
    try {
      collector = await startUpdaterRecoveryCollector(key);
      feed = await startMockUpdateServer({ version: info.version, offerUpdate: () => offerUpdate });
      previous = {};
      for (const name of [
        'POSTHOG_HOST',
        'POSTHOG_API_KEY',
        'WAYPOINT_FORCE_UPDATER',
        'WAYPOINT_UPDATE_FEED_URL',
        'DNAFORGE_RELEASE_CHANNEL',
        'DNAFORGE_TELEMETRY_CANARY_ID',
      ])
        previous[name] = process.env[name];
      process.env.POSTHOG_HOST = collector.url;
      process.env.POSTHOG_API_KEY = key;
      process.env.WAYPOINT_FORCE_UPDATER = '1';
      process.env.WAYPOINT_UPDATE_FEED_URL = feed.url;
      process.env.DNAFORGE_RELEASE_CHANNEL = 'closed_beta';
      process.env.DNAFORGE_TELEMETRY_CANARY_ID = '33630000-0000-4000-8000-000000000001';
    } catch (value) {
      firstFailure = { value };
      await closeRecoveryServers();
      throw value;
    }
  });
  test.beforeEach(() => {
    offerUpdate = false;
  });
  test.afterAll(closeRecoveryServers);

  function download(app: ElectronApplication) {
    return app.evaluate((_electron, candidate) => {
      const bridge = (globalThis as typeof globalThis & { __waypointTest: MainBridge })
        .__waypointTest;
      return bridge.emitUpdaterDownloadForTest(candidate);
    }, info);
  }
  function acceptIntent(app: ElectronApplication) {
    return app.evaluate(() =>
      (
        globalThis as typeof globalThis & { __waypointTest: MainBridge }
      ).__waypointTest.prepareUpdateInstallIntentForTest()
    );
  }

  function readUpdaterAuthority(
    app: ElectronApplication,
    downloadId?: string,
    installId?: string,
    terminalEventId?: string
  ) {
    return withElectronMainContextRetry(() =>
      app.evaluate(
        ({ app: electron }, ids) => {
          const runtime = process as typeof process & { getBuiltinModule(name: string): unknown };
          const module = runtime.getBuiltinModule('module') as typeof import('node:module');
          const path = runtime.getBuiltinModule('path') as typeof import('node:path');
          const requireFromApp = module.createRequire(
            path.join(electron.getAppPath(), 'package.json')
          );
          const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
          const db = new Database(path.join(electron.getPath('userData'), 'dnaforge.db'), {
            readonly: true,
            fileMustExist: true,
          });
          try {
            const setting = (key: string) => {
              const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
                | { value: string }
                | undefined;
              return row ? JSON.parse(row.value) : null;
            };
            const current = setting('analytics_optional_context_v1');
            const episode = setting('_update_download_episode');
            const row = db
              .prepare(
                'SELECT event_id, origin_json, sent_at_ms FROM analytics_event_outbox WHERE event_id = ?'
              )
              .get(ids.downloadId ?? episode?.operationId ?? '') as
              | { event_id: string; origin_json: string; sent_at_ms: number | null }
              | undefined;
            const authority = row ? JSON.parse(row.origin_json) : null;
            const deferred = ids.installId
              ? setting(`_update_install_telemetry_receipt_v1:${ids.installId}`)
              : null;
            const consent = db
              .prepare('SELECT value, updated_at FROM settings WHERE key = ?')
              .get('analytics_consent') as { value: string; updated_at: number } | undefined;
            const consentVersion = db
              .prepare('SELECT value FROM settings WHERE key = ?')
              .get('analytics_consent_version') as { value: string } | undefined;
            const outbox = (eventId: string | null) => {
              if (!eventId) return null;
              const event = db
                .prepare(
                  'SELECT event_id, event_name, created_at_ms, send_attempts, last_attempt_at_ms, sent_at_ms FROM analytics_event_outbox WHERE event_id = ?'
                )
                .get(eventId) as
                | {
                    event_id: string;
                    event_name: string;
                    created_at_ms: number;
                    send_attempts: number;
                    last_attempt_at_ms: number | null;
                    sent_at_ms: number | null;
                  }
                | undefined;
              return event
                ? {
                    eventId: event.event_id,
                    eventName: event.event_name,
                    createdAtMs: event.created_at_ms,
                    sendAttempts: event.send_attempts,
                    lastAttemptAtMs: event.last_attempt_at_ms,
                    sentAtMs: event.sent_at_ms,
                  }
                : null;
            };
            const terminalEvent =
              !ids.terminalEventId && ids.installId
                ? db
                    .prepare(
                      "SELECT event_id FROM analytics_event_outbox WHERE reference_kind = 'updater_operation' AND reference_id = ? AND event_name = 'app_update_install_attempt' AND event_id <> ? ORDER BY created_at_ms, event_id LIMIT 1"
                    )
                    .pluck()
                    .get(ids.installId, ids.installId)
                : undefined;
            const terminalOutbox = outbox(
              ids.terminalEventId ?? (typeof terminalEvent === 'string' ? terminalEvent : null)
            );
            const lastVersion = db
              .prepare('SELECT value FROM settings WHERE key = ?')
              .get('_last_app_version') as { value: string } | undefined;
            return {
              currentVersion: electron.getVersion(),
              lastVersion: lastVersion?.value ?? null,
              consent: {
                enabled: consent?.value === 'true',
                version: consentVersion?.value ?? null,
                epoch: consent?.updated_at ?? null,
              },
              installStartOutbox: outbox(ids.installId),
              terminalOutbox,
              terminalOutboxPresent:
                ids.terminalEventId || ids.installId ? terminalOutbox !== null : null,
              current: current
                ? {
                    consentScope: current.consentScope,
                    contextId: current.contextId,
                    classification: current.classification,
                    kind: current.identity.kind,
                  }
                : null,
              download: row
                ? {
                    eventId: row.event_id,
                    sentAtMs: row.sent_at_ms,
                    origin: authority.origin,
                    kind: authority.context.kind,
                  }
                : null,
              episode: episode
                ? {
                    operationId: episode.operationId,
                    startedAtMs: episode.startedAtMs,
                    completedAtMs: episode.completedAtMs,
                  }
                : null,
              deferred: deferred
                ? {
                    attemptedAt: deferred.attemptedAt,
                    operationId: deferred.measurement?.operationId,
                    consentEpoch: deferred.measurement?.consentEpoch,
                    terminalEventId: deferred.measurement?.terminalEventId,
                    origin: deferred.measurement?.telemetryOrigin,
                    terminal: deferred.measurement?.terminal,
                  }
                : null,
            };
          } finally {
            db.close();
          }
        },
        {
          downloadId: downloadId ?? null,
          installId: installId ?? null,
          terminalEventId: terminalEventId ?? null,
        }
      )
    );
  }

  function readNativeInstallIntent(path: string) {
    return existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as {
          attemptedAt: number;
          measurement: UpdateInstallMeasurement;
        })
      : null;
  }

  async function waitForVersionCheckpoint(app: ElectronApplication) {
    await expect
      .poll(async () => {
        const state = await readUpdaterAuthority(app);
        return state.lastVersion === state.currentVersion;
      })
      .toBe(true);
  }

  async function offerUpdateWithTelemetryAuthority(app: ElectronApplication, page: Page) {
    await expect
      .poll(async () => (await readUpdaterAuthority(app)).current?.kind)
      .toBe('anonymous');
    await page.evaluate(() => window.electronAPI.update.checkManual());
    offerUpdate = true;
    await page.evaluate(() => window.electronAPI.update.checkManual());
    const { episode } = await readUpdaterAuthority(app);
    if (!episode) throw new Error('Native product download episode is missing');
    const { current, download } = await readUpdaterAuthority(app, episode.operationId);
    expect(download).toMatchObject({
      eventId: episode.operationId,
      kind: 'anonymous',
      origin: {
        consentScope: current?.consentScope,
        contextId: current?.contextId,
      },
    });
  }

  test('cached readiness and an interrupted native intent recover once through a real same-profile restart', async ({
    electronApp,
    page,
    relaunchElectron,
    workspace,
    userDataProfile,
  }) => {
    try {
      test.setTimeout(120_000);
      expect(
        await page.evaluate(async () => {
          const bridge = (
            window as typeof window & {
              __test: {
                setAuthState(value: { status: 'signed-out' }): void;
                setAnalyticsConsent(value: boolean): Promise<boolean>;
              };
            }
          ).__test;
          bridge.setAuthState({ status: 'signed-out' });
          return bridge.setAnalyticsConsent(true);
        })
      ).toBe(true);
      const telemetry = await page.evaluate(async () => {
        const bridge = (
          window as typeof window & {
            electronAPI: {
              analytics: {
                getOptIn(): Promise<boolean>;
                getRuntimeConfig(): Promise<{
                  apiKey: string;
                  host: string;
                  isSynthetic: boolean;
                } | null>;
              };
            };
          }
        ).electronAPI.analytics;
        return { enabled: await bridge.getOptIn(), config: await bridge.getRuntimeConfig() };
      });
      expect(telemetry).toMatchObject({
        enabled: true,
        config: { apiKey: key, host: collector.url, isSynthetic: true },
      });
      await waitForVersionCheckpoint(electronApp);
      const cursor = collector.cursor();
      await offerUpdateWithTelemetryAuthority(electronApp, page);
      const bytes = readFileSync(workspace.gbFile);
      const pid = electronApp.process().pid;
      for (let i = 0; i < 3; i += 1) {
        await download(electronApp);
      }
      const ready = page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: /Update v999\.0\.0 ready/ });
      await expect(ready.getByRole('button', { name: 'Restart now' })).toBeVisible();

      expect(await acceptIntent(electronApp)).toEqual({ status: 'started' });
      const persisted = JSON.parse(
        readFileSync(join(userDataProfile.path, 'update-install-intent.json'), 'utf8')
      ) as { measurement: UpdateInstallMeasurement };
      const consentRows = await page.evaluate(async () =>
        (
          window as typeof window & {
            electronAPI: {
              db: {
                select<T>(sql: string): Promise<T[]>;
              };
            };
          }
        ).electronAPI.db.select<{ key: string; value: string; updated_at: number }>(
          "SELECT key, value, updated_at FROM settings WHERE key IN ('analytics_consent', 'analytics_consent_version') ORDER BY key"
        )
      );
      expect(consentRows).toEqual([
        { key: 'analytics_consent', value: 'true', updated_at: expect.any(Number) },
        { key: 'analytics_consent_version', value: '3', updated_at: expect.any(Number) },
      ]);
      expect(persisted.measurement).toMatchObject({
        consentEpoch: expect.any(Number),
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      expect(persisted.measurement.consentEpoch).toBe(consentRows[0].updated_at);
      const rows = await page.evaluate(async () =>
        (
          window as typeof window & {
            electronAPI: {
              db: {
                select<T>(sql: string): Promise<T[]>;
              };
            };
          }
        ).electronAPI.db.select<{ event_name: string; properties_json: string }>(
          "SELECT event_name, properties_json FROM analytics_event_outbox WHERE reference_kind = 'updater_operation'"
        )
      );
      expect(
        rows.map((row) => ({ event: row.event_name, ...JSON.parse(row.properties_json) }))
      ).toContainEqual(
        expect.objectContaining({
          event: 'app_update_install_attempt',
          operation_id: persisted.measurement.operationId,
          action_phase: 'start',
        })
      );
      const receipt = await collector.waitForAcceptedEvent(
        (event) => event.event === 'app_update_downloaded',
        { after: cursor }
      );
      expect(receipt.properties?.operation_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(receipt.properties?.occurred_at_ms).toEqual(expect.any(Number));
      const start = await collector
        .waitForAcceptedEvent(
          (event) =>
            event.event === 'app_update_install_attempt' &&
            event.properties?.action_phase === 'start',
          { after: cursor }
        )
        .catch(async (error: unknown) => {
          const deliveryRows = await page
            .evaluate(async () =>
              (
                window as typeof window & {
                  electronAPI: {
                    db: {
                      select<T>(sql: string): Promise<T[]>;
                    };
                  };
                }
              ).electronAPI.db.select<{
                event_name: string;
                send_attempts: number;
                sent_at_ms: number | null;
              }>(
                "SELECT event_name, send_attempts, sent_at_ms FROM analytics_event_outbox WHERE reference_kind = 'updater_operation'"
              )
            )
            .catch(() => []);
          console.error(
            '[E2E3363 bounded delivery diagnostic]',
            JSON.stringify({
              deliveryRows,
              acceptedEvents: collector.eventsSince(cursor).map((event) => ({
                event: event.event,
                phase: event.properties?.action_phase,
              })),
              responses: collector.requestsSince(cursor).map((request) => request.responseStatus),
              traffic: collector
                .trafficSince()
                .map((request) => ({ path: request.path, category: request.category })),
            })
          );
          throw error;
        });
      expect(start.properties?.download_operation_id).toBe(receipt.properties?.operation_id);
      const operationId = start.properties?.operation_id;
      expect(operationId).toMatch(/^[0-9a-f-]{36}$/);

      await updateIPC.clearDownloaded(electronApp);
      const restarted = await relaunchElectron(undefined, 'app');
      await waitForMainTestBridge(restarted);
      const reopened = await restarted.firstWindow();
      expect(restarted.process().pid).not.toBe(pid);
      await expect
        .poll(
          () =>
            readNativeInstallIntent(join(userDataProfile.path, 'update-install-intent.json'))
              ?.measurement.terminal?.code
        )
        .toBe('same_version_relaunch');
      const recoveredAuthority = await readUpdaterAuthority(
        restarted,
        String(receipt.properties?.operation_id),
        String(operationId),
        persisted.measurement.terminalEventId
      );
      await test.info().attach('updater-positive-restart-authority', {
        body: Buffer.from(JSON.stringify(recoveredAuthority)),
        contentType: 'application/json',
      });
      expect(recoveredAuthority.consent).toEqual({
        enabled: true,
        version: '3',
        epoch: persisted.measurement.consentEpoch,
      });
      const terminal = await collector
        .waitForAcceptedEvent(
          (event) =>
            event.event === 'app_update_install_attempt' &&
            event.properties?.operation_id === operationId &&
            event.properties?.action_phase === 'error',
          { after: cursor }
        )
        .catch(async (error: unknown) => {
          let diagnosticStage = 'readonly authority';
          try {
            const authority = await readUpdaterAuthority(
              restarted,
              String(receipt.properties?.operation_id),
              String(operationId),
              persisted.measurement.terminalEventId
            );
            diagnosticStage = 'authority attachment';
            await test.info().attach('updater-positive-terminal-outbox-after-timeout', {
              body: Buffer.from(
                JSON.stringify({
                  ...authority,
                  acceptedEvents: collector
                    .eventsSince(cursor)
                    .slice(0, 40)
                    .map(({ event, properties }) => ({
                      event,
                      phase: properties?.action_phase,
                      matchesInstall: properties?.operation_id === operationId,
                    })),
                  responseStatuses: collector
                    .requestsSince(cursor)
                    .slice(0, 40)
                    .map((row) => row.responseStatus),
                })
              ),
              contentType: 'application/json',
            });
          } catch (diagnosticError) {
            try {
              console.error(
                '[E2E3363 secondary terminal diagnostic failure]',
                diagnosticStage,
                diagnosticError
              );
            } catch (ignoredError) {
              void ignoredError;
            }
            try {
              await test.info().attach('updater-positive-terminal-diagnostic-failed', {
                body: Buffer.from(
                  JSON.stringify({
                    status: 'failed',
                    stage: diagnosticStage,
                    thrownType: diagnosticError === null ? 'null' : typeof diagnosticError,
                  })
                ),
                contentType: 'application/json',
              });
            } catch (attachmentError) {
              try {
                console.error(
                  '[E2E3363 secondary diagnostic-error attachment failure]',
                  attachmentError
                );
              } catch (ignoredError) {
                void ignoredError;
              }
            }
          }
          throw error;
        });
      expect(terminal.properties).toMatchObject({
        outcome: 'failed',
        error_code: 'same_version_relaunch',
        origin_started_at_ms: start.properties?.origin_started_at_ms,
        origin_boot_id: start.properties?.origin_boot_id,
      });
      expect(terminal.properties?.update_boot_id).not.toBe(start.properties?.origin_boot_id);
      expect(readFileSync(workspace.gbFile)).toEqual(bytes);
      await expect(reopened.getByTestId('files-button')).toBeEnabled();
      await reopened.getByTestId('files-button').click();
      if ((await reopened.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await reopened.getByTestId('files-button').click();
      await expect(
        fileTreeItemByName(reopened, workspace.gbFile.split(/[\\/]/).pop() ?? '')
      ).toBeVisible();
      await download(restarted);
      expect(await acceptIntent(restarted)).toEqual({ status: 'started' });
      const retry = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'app_update_install_attempt' &&
          event.properties?.retry_parent_attempt_id === operationId,
        { after: cursor }
      );
      expect(retry.properties?.operation_id).not.toBe(operationId);
      await restarted.evaluate(() =>
        (
          globalThis as typeof globalThis & { __waypointTest: MainBridge }
        ).__waypointTest.cancelUpdateInstallIntentForTest()
      );
      await collector
        .waitForAcceptedEvent(
          (event) =>
            event.event === 'app_update_install_attempt' &&
            event.properties?.operation_id === retry.properties?.operation_id &&
            event.properties?.outcome === 'cancelled',
          { after: cursor }
        )
        .catch(async (error: unknown) => {
          try {
            const authority = await readUpdaterAuthority(
              restarted,
              undefined,
              String(retry.properties?.operation_id)
            );
            await test.info().attach('updater-retry-cancellation-outbox-after-timeout', {
              body: Buffer.from(
                JSON.stringify({
                  ...authority,
                  acceptedInstallEvents: collector
                    .eventsSince(cursor)
                    .filter(({ event }) => event === 'app_update_install_attempt')
                    .slice(0, 40)
                    .map(({ properties }) => ({
                      phase: properties?.action_phase,
                      outcome: properties?.outcome,
                      matchesRetry: properties?.operation_id === retry.properties?.operation_id,
                    })),
                  responseStatuses: collector
                    .requestsSince(cursor)
                    .slice(0, 40)
                    .map((request) => request.responseStatus),
                })
              ),
              contentType: 'application/json',
            });
          } catch (diagnosticError) {
            void diagnosticError;
          }
          throw error;
        });
      await updateIPC.clearDownloaded(restarted);
      await collector.waitForTrafficQuiet({ quietMs: 300 });
      const events = collector.eventsSince(cursor);
      expect(events.filter((event) => event.event === 'app_update_downloaded')).toHaveLength(1);
      expect(
        events.filter(
          (event) =>
            event.event === 'app_update_install_attempt' &&
            event.properties?.operation_id === operationId &&
            event.properties?.action_phase !== 'start'
        )
      ).toHaveLength(1);
      expect(
        events.filter(
          (event) =>
            event.event === 'telemetry_payload_rejected' &&
            String(event.properties?.rejected_event).startsWith('app_update_')
        )
      ).toEqual([]);
      expect(
        collector.findLeaks([privateMarker, info.files[0].sha512, workspace.dir], {
          ignoreReplay: true,
        })
      ).toEqual([]);
    } catch (value) {
      firstFailure ??= { value };
      throw value;
    }
  });

  test('anonymous identity rotation fences a retired download join while product recovery keeps its UUID and clocks', async ({
    electronApp,
    page,
    relaunchElectron,
    workspace,
    userDataProfile,
  }) => {
    try {
      test.setTimeout(120_000);
      expect(
        await page.evaluate(async () => {
          const bridge = window.__test as typeof window.__test & {
            setAuthState(value: { status: 'signed-out' }): void;
            setAnalyticsConsent(value: boolean): Promise<boolean>;
          };
          bridge.setAuthState({ status: 'signed-out' });
          return bridge.setAnalyticsConsent(true);
        })
      ).toBe(true);
      expect(
        await page.evaluate(() => window.electronAPI.analytics.getRuntimeConfig())
      ).toMatchObject({ apiKey: key, host: collector.url, isSynthetic: true });
      await waitForVersionCheckpoint(electronApp);
      const cursor = collector.cursor();
      await offerUpdateWithTelemetryAuthority(electronApp, page);
      const bytes = readFileSync(workspace.gbFile);
      await download(electronApp);
      const allocated = await readUpdaterAuthority(electronApp);
      const episode = allocated.episode;
      if (!episode || typeof episode.operationId !== 'string')
        throw new Error('Native product download episode is missing');
      const original = await collector
        .waitForAcceptedEvent(
          (event) =>
            event.event === 'app_update_downloaded' &&
            event.properties?.operation_id === episode.operationId,
          { after: cursor }
        )
        .catch(async (error: unknown) => {
          const state = await readUpdaterAuthority(electronApp, episode.operationId).catch(
            () => null
          );
          try {
            console.error(
              '[E2E3363 download receipt diagnostic]',
              JSON.stringify({
                episodeRetained: state?.episode?.operationId === episode.operationId,
                episodeCompleted: typeof state?.episode?.completedAtMs === 'number',
                outboxRetained: Boolean(state?.download),
                outboxSent: typeof state?.download?.sentAtMs === 'number',
                sameAuthority: Boolean(
                  state?.current &&
                  state.download?.origin?.consentScope === state.current.consentScope &&
                  state.download.origin.contextId === state.current.contextId
                ),
                acceptedEvents: collector
                  .eventsSince(cursor)
                  .slice(0, 40)
                  .map(({ event, properties }) => ({
                    event,
                    hasOperationId: typeof properties?.operation_id === 'string',
                    matchesEpisode: properties?.operation_id === episode.operationId,
                  })),
                responseStatuses: collector
                  .requestsSince(cursor)
                  .slice(0, 40)
                  .map((row) => row.responseStatus),
              })
            );
          } catch (diagnosticError) {
            void diagnosticError;
          }
          throw error;
        });
      const downloadReceiptId = original.properties?.$insert_id;
      expect(downloadReceiptId).toMatch(/^[0-9a-f-]{36}$/);
      expect(downloadReceiptId).not.toBe(episode.operationId);
      await expect
        .poll(
          async () =>
            (await readUpdaterAuthority(electronApp, String(downloadReceiptId))).download?.sentAtMs
        )
        .toEqual(expect.any(Number));
      await expect
        .poll(
          async () =>
            (await readUpdaterAuthority(electronApp, episode.operationId)).download?.sentAtMs
        )
        .toEqual(expect.any(Number));
      const before = await readUpdaterAuthority(electronApp, episode.operationId);
      expect(before.current?.kind).toBe('anonymous');
      expect(before.download?.kind).toBe('anonymous');
      expect(before.episode?.operationId).toBe(original.properties?.operation_id);

      const rotatedIdentity = {
        distinctId: randomUUID(),
        sessionId: randomUUID(),
        kind: 'anonymous' as const,
        generation: 10_000,
      };
      expect(
        await page.evaluate(
          (context) => window.electronAPI.analytics.syncContext(context),
          rotatedIdentity
        )
      ).toMatchObject({ accepted: true });
      await download(electronApp);
      await download(electronApp);
      const rotated = await readUpdaterAuthority(electronApp, episode.operationId);
      expect(rotated.current?.kind).toBe('anonymous');
      expect(rotated.current?.consentScope).toBe(before.current?.consentScope);
      expect(rotated.current?.contextId).not.toBe(before.current?.contextId);
      expect(rotated.download).toEqual(before.download);
      expect(rotated.episode).toEqual(before.episode);
      expect(await acceptIntent(electronApp)).toEqual({ status: 'started' });
      const intentPath = join(userDataProfile.path, 'update-install-intent.json');
      const intent = JSON.parse(readFileSync(intentPath, 'utf8')) as {
        attemptedAt: number;
        measurement: UpdateInstallMeasurement;
      };
      if (!rotated.current) throw new Error('Accepted rotated context is missing');
      expect(intent.measurement.telemetryOrigin).toMatchObject({
        consentScope: rotated.current.consentScope,
        contextId: rotated.current.contextId,
        classification: rotated.current.classification,
      });
      expect(intent.measurement).not.toHaveProperty('downloadOperationId');
      const start = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'app_update_install_attempt' &&
          event.properties?.operation_id === intent.measurement.operationId &&
          event.properties?.action_phase === 'start',
        { after: cursor }
      );
      expect(start.properties).not.toHaveProperty('download_operation_id');
      await test.info().attach('updater-real-rotation-authority', {
        body: Buffer.from(
          JSON.stringify({
            before,
            rotated,
            acceptedMeasurement: intent.measurement,
            observedSdkStart: start.properties,
          })
        ),
        contentType: 'application/json',
      });

      const pid = electronApp.process().pid;
      await updateIPC.clearDownloaded(electronApp);
      const restarted = await relaunchElectron(undefined, 'app');
      const reopened = await restarted.firstWindow();
      expect(restarted.process().pid).not.toBe(pid);
      await expect(reopened.getByTestId('files-button')).toBeEnabled();
      expect(readFileSync(workspace.gbFile)).toEqual(bytes);

      await expect
        .poll(() => readNativeInstallIntent(intentPath)?.measurement.terminal?.code)
        .toBe('same_version_relaunch');
      expect(readNativeInstallIntent(intentPath)).toMatchObject({
        attemptedAt: intent.attemptedAt,
        measurement: { operationId: intent.measurement.operationId },
      });

      const restartedIdentity = {
        distinctId: randomUUID(),
        sessionId: randomUUID(),
        kind: 'anonymous' as const,
        generation: 20_000,
      };
      expect(
        await reopened.evaluate(
          (context) => window.electronAPI.analytics.syncContext(context),
          restartedIdentity
        )
      ).toMatchObject({ accepted: true });
      await expect
        .poll(
          async () =>
            (
              await readUpdaterAuthority(
                restarted,
                episode.operationId,
                intent.measurement.operationId
              )
            ).deferred?.terminal?.code
        )
        .toBe('same_version_relaunch');
      const recovered = await readUpdaterAuthority(
        restarted,
        episode.operationId,
        intent.measurement.operationId,
        intent.measurement.terminalEventId
      );
      if (!recovered.current) throw new Error('Post-restart context was not accepted');
      expect(recovered.current.kind).toBe('anonymous');
      expect(recovered.current.consentScope).toBe(rotated.current.consentScope);
      expect(recovered.current.contextId).not.toBe(rotated.current.contextId);
      expect(recovered.current.contextId).not.toBe(before.current?.contextId);
      expect(recovered.terminalOutboxPresent).toBe(false);
      expect(recovered.episode).toEqual(before.episode);
      expect(recovered.download).toEqual(before.download);
      expect(recovered.deferred).toMatchObject({
        attemptedAt: intent.attemptedAt,
        operationId: intent.measurement.operationId,
        origin: intent.measurement.telemetryOrigin,
        terminal: { outcome: 'failed', code: 'same_version_relaunch' },
      });
      await collector.waitForTrafficQuiet({ quietMs: 300 });
      const events = collector.eventsSince(cursor);
      expect(events.filter((event) => event.event === 'app_update_downloaded')).toHaveLength(1);
      expect(
        events.filter(
          (event) =>
            event.event === 'app_update_install_attempt' &&
            event.properties?.operation_id === intent.measurement.operationId
        )
      ).toEqual([start]);
      expect(
        collector.findLeaks([privateMarker, info.files[0].sha512, workspace.dir], {
          ignoreReplay: true,
        })
      ).toEqual([]);
      await test.info().attach('updater-retired-origin-product-recovery', {
        body: Buffer.from(JSON.stringify(recovered)),
        contentType: 'application/json',
      });
    } catch (value) {
      firstFailure ??= { value };
      throw value;
    }
  });
}

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import type { UpdateInstallMeasurementReceipt } from '../../apps/desktop/src/main/update-install-telemetry';
import { waitForMainTestBridge } from './electron-fixtures';
import { startMockUpdateServer, type MockUpdateServer } from './helpers/mock-update-server';
import { expect, test, workflowConsent } from './helpers/native-workflow-telemetry';
import { updateIPC } from './helpers/update-ipc';

export function registerUpdaterInstallIntentLineageTests(): void {
  const targetVersion = '999.0.0';
  let previous: Record<string, string | undefined> = {};
  let feed: MockUpdateServer | undefined;

  test.use({ startupMode: 'production-empty', sidecarOwnership: 'electron' });

  test.beforeAll(async () => {
    previous = {
      WAYPOINT_FORCE_UPDATER: process.env.WAYPOINT_FORCE_UPDATER,
      WAYPOINT_UPDATE_FEED_URL: process.env.WAYPOINT_UPDATE_FEED_URL,
    };
    feed = await startMockUpdateServer({
      version: targetVersion,
      arch: process.arch === 'x64' ? 'x64' : 'arm64',
      offerUpdate: () => false,
    });
    process.env.WAYPOINT_FORCE_UPDATER = '1';
    process.env.WAYPOINT_UPDATE_FEED_URL = feed.url;
  });

  test.afterAll(async () => {
    try {
      await feed?.stop();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  function downloadedCandidate(version: string) {
    const sha512 = createHash('sha512').update('').digest('base64');
    const assets =
      process.platform === 'darwin'
        ? [`DNAForge-${version}-${process.arch}.dmg`, `DNAForge-${version}-${process.arch}-mac.zip`]
        : process.platform === 'win32'
          ? [`DNAForge-${version}.exe`, `DNAForge-${version}-full.nupkg`]
          : [`DNAForge-${version}.AppImage`];
    return {
      downloadedFile: assets[0],
      path: assets[0],
      sha512,
      releaseDate: new Date().toISOString(),
      version,
      files: assets.map((url) => ({ url, sha512, size: 0 })),
    };
  }

  async function prepareReadyInstall(app: ElectronApplication) {
    return app.evaluate(() => {
      const bridge = Reflect.get(globalThis, '__waypointTest');
      return bridge.prepareUpdateInstallIntentForTest();
    });
  }

  async function prepareInstall(app: ElectronApplication) {
    try {
      return await app.evaluate(async (_electron, candidate) => {
        const bridge = Reflect.get(globalThis, '__waypointTest');
        await bridge.emitUpdaterDownloadForTest(candidate);
        return bridge.prepareUpdateInstallIntentForTest();
      }, downloadedCandidate(targetVersion));
    } finally {
      await updateIPC.clearDownloaded(app);
    }
  }

  async function readInstallAuthority(app: ElectronApplication) {
    return app.evaluate(({ app: electron }) => {
      const { createRequire } = process.getBuiltinModule('module') as typeof import('node:module');
      const { join } = process.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = createRequire(join(electron.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(join(electron.getPath('userData'), 'dnaforge.db'), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        const row = db
          .prepare("SELECT value FROM settings WHERE key = 'analytics_optional_context_v1'")
          .get() as { value: string } | undefined;
        if (!row) return null;
        const authority = JSON.parse(row.value) as {
          consentScope: string;
          contextId: string;
          liveIdentity?: { kind: string; rendererInstanceId?: string };
        };
        return {
          consentScope: authority.consentScope,
          contextId: authority.contextId,
          kind: authority.liveIdentity?.kind,
          rendererInstanceId: authority.liveIdentity?.rendererInstanceId,
        };
      } finally {
        db.close();
      }
    });
  }

  test('a retained install intent from another app version cannot parent a new install', async ({
    electronApp,
    page,
    relaunchElectron,
    userDataProfile,
    workflowCollector,
  }, info) => {
    test.setTimeout(120_000);
    await waitForMainTestBridge(electronApp);
    await page.evaluate(() => {
      const bridge = Reflect.get(window, '__test');
      bridge.setAuthState({ status: 'signed-out' });
    });
    await workflowConsent(page);
    await expect
      .poll(
        async () => {
          const authority = await readInstallAuthority(electronApp);
          return authority?.kind === 'anonymous' && !!authority.rendererInstanceId;
        },
        {
          timeout: 20_000,
          message: 'Initial renderer has not established anonymous analytics authority',
        }
      )
      .toBe(true);
    const initialRenderer = (await readInstallAuthority(electronApp))?.rendererInstanceId;
    expect(initialRenderer).toBeTruthy();
    const intentPath = join(userDataProfile.path, 'update-install-intent.json');
    const readIntent = () => {
      const intent: UpdateInstallMeasurementReceipt = JSON.parse(readFileSync(intentPath, 'utf8'));
      if (!intent.measurement?.telemetryOrigin)
        throw new Error('The native intent has no telemetry origin');
      return {
        ...intent,
        measurement: intent.measurement,
        origin: intent.measurement.telemetryOrigin,
      };
    };
    const startReceipt = (id: string, after: number) =>
      workflowCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'app_update_install_attempt' &&
          event.properties?.action_phase === 'start' &&
          event.properties?.operation_id === id,
        { after, timeoutMs: 20_000 }
      );
    const firstCursor = workflowCollector.cursor();
    expect(await prepareInstall(electronApp)).toEqual({ status: 'started' });
    const original = readIntent();
    const currentVersion = await electronApp.evaluate(({ app }) => app.getVersion());
    expect(currentVersion).not.toBe('0.0.1');
    expect(original).toMatchObject({ fromVersion: currentVersion, targetVersion });
    await startReceipt(original.measurement.operationId, firstCursor);
    writeFileSync(
      intentPath,
      JSON.stringify({
        fromVersion: '0.0.1',
        targetVersion,
        attemptedAt: original.attemptedAt,
        measurement: original.measurement,
      })
    );

    const restartCursor = workflowCollector.cursor();
    const restarted = await relaunchElectron(undefined, 'app');
    await waitForMainTestBridge(restarted);
    expect(await restarted.evaluate(({ app }) => app.getVersion())).toBe(currentVersion);
    expect(readIntent()).toMatchObject({ fromVersion: '0.0.1', targetVersion });
    await expect
      .poll(
        async () => {
          const authority = await readInstallAuthority(restarted);
          return (
            authority?.kind === 'anonymous' &&
            !!authority.rendererInstanceId &&
            authority.rendererInstanceId !== initialRenderer &&
            authority.consentScope === original.origin.consentScope &&
            authority.contextId === original.origin.contextId
          );
        },
        {
          timeout: 20_000,
          message: 'Relaunched renderer has not resumed the original analytics authority',
        }
      )
      .toBe(true);
    expect(await prepareInstall(restarted)).toEqual({ status: 'started' });
    const next = readIntent();
    expect(next).toMatchObject({ fromVersion: currentVersion, targetVersion });
    expect(next.measurement.telemetryOrigin).toMatchObject({
      consentScope: original.origin.consentScope,
      contextId: original.origin.contextId,
    });
    expect(next.measurement.consentEpoch).toBe(original.measurement.consentEpoch);
    expect(next.measurement.operationId).not.toBe(original.measurement.operationId);
    const receipt = await startReceipt(next.measurement.operationId, restartCursor);
    expect(receipt.properties).not.toHaveProperty('retry_parent_attempt_id');
    expect(next.measurement).not.toHaveProperty('parentAttemptId');
    await info.attach('updater-install-intent-lineage', {
      body: JSON.stringify({
        priorVersion: '0.0.1',
        currentVersion,
        targetVersion,
        distinctOperation: true,
        retainedConsentEpoch: true,
        retryParent: false,
      }),
      contentType: 'application/json',
    });
  });

  const corruptIntentCase =
    'a corrupt install intent is cleared before a fresh download can install';

  test(corruptIntentCase, async ({ electronApp, relaunchElectron, userDataProfile }, info) => {
    await waitForMainTestBridge(electronApp);
    const currentVersion = await electronApp.evaluate(({ app }) => app.getVersion());
    const intentPath = join(userDataProfile.path, 'update-install-intent.json');
    const corruptIntent = '{"fromVersion":';
    writeFileSync(intentPath, corruptIntent, { mode: 0o600 });
    expect(readFileSync(intentPath, 'utf8')).toBe(corruptIntent);

    const restarted = await relaunchElectron(undefined, 'app');
    await waitForMainTestBridge(restarted);
    expect(await restarted.evaluate(({ app }) => app.getVersion())).toBe(currentVersion);
    await expect.poll(() => existsSync(intentPath)).toBe(false);
    const beforeDownload = await prepareReadyInstall(restarted);
    expect(beforeDownload).toEqual({
      status: 'failed',
      message: 'No downloaded update is ready to install.',
    });
    expect(existsSync(intentPath)).toBe(false);

    expect(await prepareInstall(restarted)).toEqual({ status: 'started' });
    const fresh: UpdateInstallMeasurementReceipt = JSON.parse(readFileSync(intentPath, 'utf8'));
    expect(fresh).toMatchObject({
      fromVersion: currentVersion,
      targetVersion,
      measurement: { operationId: expect.any(String) },
    });
    expect(fresh.measurement).not.toHaveProperty('parentAttemptId');
    expect(restarted.process().exitCode).toBeNull();
    await info.attach('updater-corrupt-intent-recovery', {
      body: JSON.stringify({
        currentVersion,
        targetVersion,
        corruptIntentCleared: true,
        refusedBeforeDownload: true,
        preparedAfterDownload: true,
        retryParent: false,
      }),
      contentType: 'application/json',
    });
  });

  test('an expired install intent cannot resume after restart', async ({
    electronApp,
    relaunchElectron,
    userDataProfile,
  }, info) => {
    await waitForMainTestBridge(electronApp);
    const currentVersion = await electronApp.evaluate(({ app }) => app.getVersion());
    const intentPath = join(userDataProfile.path, 'update-install-intent.json');
    expect(await prepareInstall(electronApp)).toEqual({ status: 'started' });
    const expired: UpdateInstallMeasurementReceipt = JSON.parse(readFileSync(intentPath, 'utf8'));
    expect(expired).toMatchObject({
      fromVersion: currentVersion,
      targetVersion,
      measurement: { operationId: expect.any(String) },
    });
    writeFileSync(
      intentPath,
      JSON.stringify({ ...expired, attemptedAt: expired.attemptedAt - 25 * 60 * 60 * 1000 })
    );

    const restarted = await relaunchElectron(undefined, 'app');
    await waitForMainTestBridge(restarted);
    expect(await restarted.evaluate(({ app }) => app.getVersion())).toBe(currentVersion);
    await expect.poll(() => existsSync(intentPath)).toBe(false);
    expect(await prepareReadyInstall(restarted)).toEqual({
      status: 'failed',
      message: 'No downloaded update is ready to install.',
    });
    expect(existsSync(intentPath)).toBe(false);

    expect(await prepareInstall(restarted)).toEqual({ status: 'started' });
    const fresh: UpdateInstallMeasurementReceipt = JSON.parse(readFileSync(intentPath, 'utf8'));
    expect(fresh).toMatchObject({
      fromVersion: currentVersion,
      targetVersion,
      measurement: { operationId: expect.any(String) },
    });
    expect(fresh.measurement?.operationId).not.toBe(expired.measurement?.operationId);
    expect(fresh.measurement).not.toHaveProperty('parentAttemptId');
    await info.attach('updater-expired-intent-recovery', {
      body: JSON.stringify({ currentVersion, targetVersion, expiredIntentCleared: true }),
      contentType: 'application/json',
    });
  });

  test('a newer download supersedes a retained install intent after restart', async ({
    electronApp,
    relaunchElectron,
    userDataProfile,
  }, info) => {
    await waitForMainTestBridge(electronApp);
    const currentVersion = await electronApp.evaluate(({ app }) => app.getVersion());
    const intentPath = join(userDataProfile.path, 'update-install-intent.json');
    expect(await prepareInstall(electronApp)).toEqual({ status: 'started' });
    const retained: UpdateInstallMeasurementReceipt = JSON.parse(readFileSync(intentPath, 'utf8'));
    expect(retained).toMatchObject({
      fromVersion: currentVersion,
      targetVersion,
      measurement: { operationId: expect.any(String) },
    });

    const restarted = await relaunchElectron(undefined, 'app');
    await waitForMainTestBridge(restarted);
    expect(await restarted.evaluate(({ app }) => app.getVersion())).toBe(currentVersion);
    expect(JSON.parse(readFileSync(intentPath, 'utf8'))).toMatchObject({
      targetVersion,
      measurement: { operationId: retained.measurement?.operationId },
    });
    expect(await prepareReadyInstall(restarted)).toEqual({
      status: 'failed',
      message: 'No downloaded update is ready to install.',
    });

    const replacementVersion = '999.1.0';
    try {
      await restarted.evaluate(async (_electron, candidate) => {
        const bridge = Reflect.get(globalThis, '__waypointTest');
        await bridge.emitUpdaterDownloadForTest(candidate);
      }, downloadedCandidate(replacementVersion));
      await expect.poll(() => existsSync(intentPath)).toBe(false);
      expect(await prepareReadyInstall(restarted)).toEqual({ status: 'started' });
      const fresh: UpdateInstallMeasurementReceipt = JSON.parse(readFileSync(intentPath, 'utf8'));
      expect(fresh).toMatchObject({
        fromVersion: currentVersion,
        targetVersion: replacementVersion,
        measurement: { operationId: expect.any(String) },
      });
      expect(fresh.measurement?.operationId).not.toBe(retained.measurement?.operationId);
      expect(fresh.measurement).not.toHaveProperty('parentAttemptId');
      await info.attach('updater-superseded-intent-recovery', {
        body: JSON.stringify({
          currentVersion,
          targetVersion,
          replacementVersion,
          retryParent: false,
        }),
        contentType: 'application/json',
      });
    } finally {
      await updateIPC.clearDownloaded(restarted);
    }
  });
}

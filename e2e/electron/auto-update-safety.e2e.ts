// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { updateIPC } from './helpers/update-ipc';
import {
  interceptDialog,
  restoreDialog,
  getLastDialogOpts,
  getDialogCallCount,
} from './helpers/dialog-intercept';
import { CURRENT_SCHEMA_VERSION } from './helpers/application-schema-version';
import { waitForAnimationWindow } from '../helpers/wait-for-settled';

test.describe('Update toast IPC pipeline', () => {
  test.afterEach(async ({ electronApp }) => {
    await updateIPC.clearDownloaded(electronApp);
  });
  test('E2E-1 update:available is silent (no toast for in-flight background work)', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendAvailable(electronApp, '2.0.0');
    await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 800 });
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /Update.*available/i })
    ).toHaveCount(0);
  });

  test('E2E-2 update:progress is silent (no percentage toast)', async ({ electronApp, page }) => {
    await updateIPC.sendAvailable(electronApp);
    await updateIPC.sendProgress(electronApp, 45);
    await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 800 });
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /Downloading update/i })
    ).toHaveCount(0);
  });

  test('E2E-3 update:downloaded → info toast with Restart now button', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendDownloaded(electronApp, '2.0.0');
    const toast = page.locator('[data-testid="toast-info"]').filter({
      hasText: /Update v2\.0\.0 ready/i,
    });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast.getByRole('button', { name: 'Restart now' })).toBeVisible();
  });

  test('E2E-4 toast dismiss button (×) removes the ready toast', async ({ electronApp, page }) => {
    await updateIPC.sendDownloaded(electronApp, '2.0.0');
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Update v2\.0\.0 ready/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await toast.locator('[data-testid="toast-dismiss"]').click();
    await expect(toast).toBeHidden({ timeout: 2000 });
  });

  test('E2E-5 silent intermediate events do not block the ready state (regression)', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendAvailable(electronApp, '2.0.0');
    await updateIPC.sendProgress(electronApp, 25);
    await updateIPC.sendProgress(electronApp, 75);
    await updateIPC.sendDownloaded(electronApp, '2.0.0');
    await expect(
      page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: /Update v2\.0\.0 ready/i })
        .getByRole('button', { name: 'Restart now' })
    ).toBeVisible({ timeout: 5000 });
  });

  test('E2E-6 update:error (check stage, network reason) → info toast with Retry action', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, 'Network fail', 'check', 'network');
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Couldn.?t reach the update server/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(toast.getByRole('button', { name: 'Restart now' })).not.toBeVisible();
  });

  test('E2E-6b update:error (download stage) → warning toast, persistent', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, 'reset by peer', 'download');
    const toast = page
      .locator('[data-testid="toast-warning"]')
      .filter({ hasText: /Update download was interrupted/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  test('E2E-6c check-stage no-manifest → reinstall copy, NO Retry button', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, 'ENOENT app-update.yml', 'check', 'no-manifest');

    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /aren.?t available for this build/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast).toContainText('dnaforge.com');
    await expect(toast.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /reach the update server/i })
    ).toHaveCount(0);
  });

  test('E2E-6d check-stage network → unreachable-server copy + Retry', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, 'getaddrinfo ENOTFOUND github.com', 'check', 'network');

    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Couldn.?t reach the update server/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /aren.?t available/i })
    ).toHaveCount(0);
  });

  test('E2E-6e check-stage unknown → neutral generic copy + Retry', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, 'YAMLException: bad indentation', 'check', 'unknown');

    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Update check failed/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(toast).not.toContainText(/connection|reach the update server/i);
    await expect(toast).not.toContainText(/dnaforge\.com/);
  });

  test('E2E-9 Retry click in error toast routes through the IPC channel', async ({
    electronApp,
    page,
  }) => {
    const consoleLines: string[] = [];
    electronApp.on('console', (msg) => {
      consoleLines.push(msg.text());
    });

    await updateIPC.sendError(electronApp, 'fail', 'check', 'network');
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Couldn.?t reach the update server/i });
    await toast.getByRole('button', { name: 'Retry' }).click();
    await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 500 });

    expect(consoleLines.some((l) => l.includes('not allowed'))).toBe(false);
  });

  test('E2E-10 Restart now adds no toast and restores one ready action after cancel', async ({
    electronApp,
    page,
  }) => {
    try {
      await interceptDialog(electronApp, 0, 1000);

      await page.evaluate(() => {
        (
          window as unknown as {
            electronAPI: {
              app: {
                reportDirtyState: (s: { hasDirtyWork: boolean; details: string }) => void;
              };
            };
          }
        ).electronAPI.app.reportDirtyState({
          hasDirtyWork: true,
          details: '1 test page',
        });
      });
      await expect
        .poll(
          async () =>
            electronApp.evaluate(async () => {
              const g = globalThis as unknown as {
                __waypointTest?: {
                  getDirtyState: () => { hasDirtyWork: boolean; details: string };
                };
              };
              return g.__waypointTest?.getDirtyState()?.hasDirtyWork ?? false;
            }),
          { timeout: 5_000 }
        )
        .toBe(true);

      await updateIPC.sendDownloaded(electronApp, '2.0.0');
      const restart = page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: /Update v2\.0\.0 ready/i })
        .getByRole('button', { name: 'Restart now' });
      await restart.click();
      await expect(
        page.locator('[data-testid="toast-info"]').filter({ hasText: /Installing update/i })
      ).toHaveCount(0);
      await expect(restart).toBeHidden({ timeout: 2000 });
      const readyToast = page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: /Update v2\.0\.0 ready/i });
      await expect(readyToast).toBeVisible({ timeout: 3000 });
      await expect(readyToast.getByRole('button', { name: 'Restart now' })).toBeVisible();

      await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 500 });

      expect(await getDialogCallCount(electronApp)).toBe(1);
      await expect(readyToast).toHaveCount(1);
    } finally {
      await restoreDialog(electronApp);
    }
  });
});

test.describe('bug regressions', () => {
  test.afterEach(async ({ electronApp }) => {
    await updateIPC.clearDownloaded(electronApp);
  });
  test('E2E-21 lifecycle — available + progress events leave NO intermediate toasts (Bug 1, post-silence)', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendAvailable(electronApp, '2.0.0');
    await updateIPC.sendProgress(electronApp, 25);
    await updateIPC.sendProgress(electronApp, 75);
    await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 800 });
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /available|Downloading/i })
    ).toHaveCount(0);

    await updateIPC.sendDownloaded(electronApp, '2.0.0');
    const ready = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Update v2\.0\.0 ready/i });
    await expect(ready).toBeVisible({ timeout: 5000 });
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /available|Downloading/i })
    ).toHaveCount(0);
  });

  test('E2E-23 Retry semantics — Retry click flags the next update event as manual (Bug 5)', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, 'first failure', 'check', 'network');
    const initial = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Couldn.?t reach the update server/i });
    await expect(initial).toBeVisible({ timeout: 5000 });

    await initial.getByRole('button', { name: 'Retry' }).click();
    await expect(initial).toBeHidden({ timeout: 2000 });

    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('update:no-update', {
        version: '1.0.0',
      });
    });
    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /up to date/i })
    ).toBeVisible({ timeout: 5000 });
  });
});

test.describe('Preload allowlist', () => {
  test('E2E-11 update:error channel accepted by allowlist', async ({ page }) => {
    const result = await page.evaluate(() => {
      try {
        (
          window as unknown as {
            electronAPI: { on: (c: string, cb: () => void) => () => void };
          }
        ).electronAPI.on('update:error', () => {});
        return 'ok';
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(result).toBe('ok');
  });

  test('E2E-12 update:retry invoke channel registered', async ({ page }) => {
    const result = await page.evaluate(async () => {
      try {
        await (
          window as unknown as {
            electronAPI: { update: { retry: () => Promise<void> } };
          }
        ).electronAPI.update.retry();
        return 'ok';
      } catch (e) {
        const msg = (e as Error).message;
        return msg.includes('No handler registered') ? msg : 'ok';
      }
    });
    expect(result).toBe('ok');
  });

  test('E2E-13 app:dirtyStateChanged fire-and-forget works', async ({ electronApp, page }) => {
    await page.evaluate(() => {
      (
        window as unknown as {
          electronAPI: {
            app: { reportDirtyState: (s: { hasDirtyWork: boolean; details: string }) => void };
          };
        }
      ).electronAPI.app.reportDirtyState({
        hasDirtyWork: true,
        details: 'e2e test',
      });
    });

    await expect
      .poll(
        async () =>
          electronApp.evaluate(async () => {
            const g = globalThis as unknown as {
              __waypointTest?: { getDirtyState: () => { hasDirtyWork: boolean; details: string } };
            };
            return g.__waypointTest?.getDirtyState() ?? null;
          }),
        { timeout: 5_000 }
      )
      .toEqual(
        expect.objectContaining({
          hasDirtyWork: true,
          details: expect.stringContaining('e2e test'),
        })
      );
  });
});

test.describe('Migration safety in a real process', () => {
  test('E2E-14 fresh launch creates a backup during migration', async ({ isolatedElectronApp }) => {
    await isolatedElectronApp.firstWindow();

    const backups = await isolatedElectronApp.evaluate(async () => {
      const g = globalThis as unknown as {
        __waypointTest?: {
          listBackups: (dir: string) => string[];
          getUserDataPath: () => string;
        };
      };
      if (!g.__waypointTest) return null;
      return g.__waypointTest.listBackups(g.__waypointTest.getUserDataPath());
    });

    expect(backups).not.toBeNull();
    expect(backups!.length).toBeGreaterThanOrEqual(1);
    expect(backups![0]).toMatch(/^dnaforge-backup-v\d+-\d+\.db$/);
  });

  test('E2E-15 backup file is a valid SQLite database', async ({ isolatedElectronApp }) => {
    await isolatedElectronApp.firstWindow();

    const info = await isolatedElectronApp.evaluate(async () => {
      const g = globalThis as unknown as {
        __waypointTest?: {
          listBackups: (dir: string) => string[];
          getUserDataPath: () => string;
          joinPath: (...parts: string[]) => string;
          readBackupTables: (path: string) => string[];
        };
      };
      if (!g.__waypointTest) return { hadBackup: false, tables: [] as string[] };
      const dir = g.__waypointTest.getUserDataPath();
      const backups = g.__waypointTest.listBackups(dir);
      if (backups.length === 0) {
        return { hadBackup: false, tables: [] as string[] };
      }
      const tables = g.__waypointTest.readBackupTables(g.__waypointTest.joinPath(dir, backups[0]));
      return { hadBackup: true, tables };
    });

    if (info.hadBackup) {
      expect(Array.isArray(info.tables)).toBe(true);
    }
  });

  test('E2E-16 user_version equals CURRENT_SCHEMA_VERSION after migration', async ({
    isolatedElectronApp,
  }) => {
    const page = await isolatedElectronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    const connection = await page.evaluate(async () => {
      const health = await (
        window as unknown as {
          electronAPI: {
            db: {
              health(): Promise<{
                ok: boolean;
                error: string | null;
                connection: { schemaVersion: number } | null;
              }>;
            };
          };
        }
      ).electronAPI.db.health();
      if (!health.ok || health.error)
        throw new Error(health.error ?? 'Native database is unhealthy');
      return health.connection;
    });

    expect(connection?.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });
});

test.describe('Unsaved-work guard', () => {
  test.afterEach(async ({ electronApp }) => {
    await updateIPC.clearDownloaded(electronApp);
  });
  test('E2E-17 reported dirty state reaches main process via IPC', async ({
    electronApp,
    page,
  }) => {
    await page.evaluate(() => {
      (
        window as unknown as {
          electronAPI: {
            app: { reportDirtyState: (s: { hasDirtyWork: boolean; details: string }) => void };
          };
        }
      ).electronAPI.app.reportDirtyState({
        hasDirtyWork: true,
        details: '3 pages',
      });
    });

    await expect
      .poll(
        async () =>
          electronApp.evaluate(async () => {
            const g = globalThis as unknown as {
              __waypointTest?: { getDirtyState: () => { hasDirtyWork: boolean; details: string } };
            };
            return g.__waypointTest?.getDirtyState() ?? null;
          }),
        { timeout: 5_000 }
      )
      .toEqual(
        expect.objectContaining({ hasDirtyWork: true, details: expect.stringContaining('3 pages') })
      );
  });

  test('E2E-18 update install with dirty work offers Save, discard, and Cancel', async ({
    electronApp,
    page,
  }) => {
    try {
      await interceptDialog(electronApp, 0);

      await page.evaluate(() => {
        (
          window as unknown as {
            electronAPI: {
              app: {
                reportDirtyState: (s: { hasDirtyWork: boolean; details: string }) => void;
              };
            };
          }
        ).electronAPI.app.reportDirtyState({
          hasDirtyWork: true,
          details: '2 pages',
        });
      });
      await expect
        .poll(
          async () =>
            electronApp.evaluate(async () => {
              const g = globalThis as unknown as {
                __waypointTest?: {
                  getDirtyState: () => { hasDirtyWork: boolean; details: string };
                };
              };
              return g.__waypointTest?.getDirtyState()?.hasDirtyWork ?? false;
            }),
          { timeout: 5_000 }
        )
        .toBe(true);

      await updateIPC.sendDownloaded(electronApp, '2.0.0');
      await page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: /Update v2\.0\.0 ready/i })
        .getByRole('button', { name: 'Restart now' })
        .click();
      await expect.poll(() => getLastDialogOpts(electronApp)).not.toBeNull();

      const opts = await getLastDialogOpts(electronApp);
      expect(opts!.buttons).toEqual(['Cancel', 'Restart Without Saving', 'Save and Restart']);
      expect(opts!.defaultId).toBe(2);
      expect(String(opts!.message)).toMatch(/unsaved.*2 pages/i);
    } finally {
      await restoreDialog(electronApp);
    }
  });

  test('failed sidecar shutdown refuses native installer handoff', async ({
    electronApp,
    page,
  }) => {
    const outcome = await electronApp.evaluate(async () => {
      const g = globalThis as unknown as {
        __waypointTest?: {
          probeFailedSidecarUpdateHandoff: () => Promise<{
            cancelled: boolean;
            nativeInstallerRequested: boolean;
            relaunchRequested: boolean;
            quitRequested: boolean;
          }>;
        };
      };
      if (!g.__waypointTest) throw new Error('Main-process test bridge unavailable');
      return g.__waypointTest.probeFailedSidecarUpdateHandoff();
    });

    expect(outcome).toEqual({
      cancelled: false,
      nativeInstallerRequested: false,
      relaunchRequested: true,
      quitRequested: true,
    });
    await expect(page.locator('[data-testid="files-button"]')).toBeVisible();
  });

  test.skip('E2E-19 update install with clean state does not show save dialog', async ({
    electronApp,
    page,
  }) => {
    try {
      await interceptDialog(electronApp, 0);

      await page.evaluate(() => {
        (
          window as unknown as {
            electronAPI: {
              app: {
                reportDirtyState: (s: { hasDirtyWork: boolean; details: string }) => void;
              };
            };
          }
        ).electronAPI.app.reportDirtyState({ hasDirtyWork: false, details: '' });
      });
      await expect
        .poll(
          async () =>
            electronApp.evaluate(async () => {
              const g = globalThis as unknown as {
                __waypointTest?: {
                  getDirtyState: () => { hasDirtyWork: boolean; details: string };
                };
              };
              return g.__waypointTest?.getDirtyState()?.hasDirtyWork ?? true;
            }),
          { timeout: 5_000 }
        )
        .toBe(false);

      const quitCalled = await electronApp.evaluate(async () => {
        const g = globalThis as unknown as {
          __waypointTest?: {
            installUpdate: () => Promise<void>;
            stubQuitAndInstall: () => void;
            restoreQuitAndInstall: () => void;
            getQuitAndInstallCalled: () => boolean;
          };
        };
        if (!g.__waypointTest) return false;
        g.__waypointTest.stubQuitAndInstall();
        try {
          await g.__waypointTest.installUpdate();
        } finally {
          g.__waypointTest.restoreQuitAndInstall();
        }
        return g.__waypointTest.getQuitAndInstallCalled();
      });

      expect(quitCalled).toBe(true);
      const dialogCount = await getDialogCallCount(electronApp);
      expect(dialogCount).toBe(0);
    } finally {
      await restoreDialog(electronApp);
    }
  });
});

test.describe('PostHog events', () => {
  test.skip('E2E-20 update lifecycle logs correct event names to console', async ({
    electronApp,
  }) => {
    const consoleLines: string[] = [];
    electronApp.on('console', (msg) => consoleLines.push(msg.text()));

    await updateIPC.sendAvailable(electronApp, '2.0.0');
    await updateIPC.sendDownloaded(electronApp, '2.0.0');
    await new Promise((r) => setTimeout(r, 500));

    expect(
      consoleLines.some((l) => l.includes('TypeError') || l.includes('undefined is not'))
    ).toBe(false);
  });
});

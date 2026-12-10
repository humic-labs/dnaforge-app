// @electron-lane linux
import { test, expect } from './electron-fixtures';
import type { ElectronApplication, Page } from '@playwright/test';
import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';

const SERVICE = 'dnaforge';
const LEGACY_SERVICE = 'waypoint';
const ACCOUNT = 'anthropic_api_key';

interface SafeStorageCounts {
  isAvail: number;
  enc: number;
  dec: number;
}

async function instrumentSafeStorage(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ safeStorage }) => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__ssCounts = { isAvail: 0, enc: 0, dec: 0 };
    if (g.__ssPatched) return;
    const origAvail = safeStorage.isEncryptionAvailable.bind(safeStorage);
    const origEnc = safeStorage.encryptString.bind(safeStorage);
    const origDec = safeStorage.decryptString.bind(safeStorage);
    safeStorage.isEncryptionAvailable = ((...a: unknown[]) => {
      (g.__ssCounts as SafeStorageCounts).isAvail++;
      return (origAvail as (...x: unknown[]) => boolean)(...a);
    }) as typeof safeStorage.isEncryptionAvailable;
    safeStorage.encryptString = ((...a: unknown[]) => {
      (g.__ssCounts as SafeStorageCounts).enc++;
      return (origEnc as (...x: unknown[]) => Buffer)(...a);
    }) as typeof safeStorage.encryptString;
    safeStorage.decryptString = ((...a: unknown[]) => {
      (g.__ssCounts as SafeStorageCounts).dec++;
      return (origDec as (...x: unknown[]) => string)(...a);
    }) as typeof safeStorage.decryptString;
    g.__ssPatched = true;
  });
}

async function resetCounts(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    (globalThis as unknown as Record<string, unknown>).__ssCounts = {
      isAvail: 0,
      enc: 0,
      dec: 0,
    };
  });
}

async function getCounts(app: ElectronApplication): Promise<SafeStorageCounts> {
  return app.evaluate(
    () => (globalThis as unknown as Record<string, unknown>).__ssCounts as SafeStorageCounts
  );
}

async function readyPage(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
  return page;
}

test.describe('keychain — no first-run prompt', () => {
  test('opening the AI surface for a no-key profile performs ZERO safeStorage calls', async ({
    isolatedElectronApp,
  }) => {
    const page = await readyPage(isolatedElectronApp);
    await instrumentSafeStorage(isolatedElectronApp);
    await resetCounts(isolatedElectronApp);

    await page.evaluate(async () => {
      await (
        window as unknown as {
          __aiSettingsStore: { getState(): { refreshProviderStatuses(): Promise<void> } };
        }
      ).__aiSettingsStore
        .getState()
        .refreshProviderStatuses();
    });

    await page.getByTestId('settings-button').click();
    await page.waitForSelector('[data-testid="settings-panel"]', { timeout: 10000 });
    await page.evaluate(() => {
      (window as unknown as { __test?: { openChatTab?: () => void } }).__test?.openChatTab?.();
    });
    await page.evaluate(async () => {
      await (
        window as unknown as {
          __aiSettingsStore: { getState(): { refreshProviderStatuses(): Promise<void> } };
        }
      ).__aiSettingsStore
        .getState()
        .refreshProviderStatuses();
    });

    const counts = await getCounts(isolatedElectronApp);
    expect(counts.isAvail).toBe(0);
    expect(counts.enc).toBe(0);
    expect(counts.dec).toBe(0);

    const available = await isolatedElectronApp.evaluate(({ safeStorage }) =>
      safeStorage.isEncryptionAvailable()
    );
    test.skip(!available, 'safeStorage unavailable on this runner — cannot run the sentinel');
    await page.evaluate(
      async ([service, account]) => {
        await (
          window as unknown as {
            electronAPI: {
              keyring: { setPassword(s: string, n: string, p: string): Promise<void> };
            };
          }
        ).electronAPI.keyring.setPassword(service, account, 'sk-sentinel');
      },
      [SERVICE, ACCOUNT]
    );
    const afterSave = await getCounts(isolatedElectronApp);
    expect(afterSave.enc).toBeGreaterThan(0);

    await page.evaluate(
      async ([service, account]) => {
        await (
          window as unknown as {
            electronAPI: { keyring: { deletePassword(s: string, n: string): Promise<void> } };
          }
        ).electronAPI.keyring.deletePassword(service, account);
      },
      [SERVICE, ACCOUNT]
    );
  });

  test('a legacy waypoint-* credential is dual-read and migrated on save (never stranded)', async ({
    isolatedElectronApp,
  }) => {
    const available = await isolatedElectronApp.evaluate(({ safeStorage }) =>
      safeStorage.isEncryptionAvailable()
    );
    test.skip(
      !available,
      'safeStorage unavailable on this runner — dual-read needs encrypt/decrypt'
    );

    const page = await readyPage(isolatedElectronApp);

    await page.evaluate(
      async ([service, account]) => {
        await (
          window as unknown as {
            electronAPI: {
              keyring: { setPassword(s: string, n: string, p: string): Promise<void> };
            };
          }
        ).electronAPI.keyring.setPassword(service, account, 'sk-legacy-value');
      },
      [SERVICE, ACCOUNT]
    );

    const userDataDir = await isolatedElectronApp.evaluate(({ app }) => app.getPath('userData'));
    const credentialsDir = join(userDataDir, 'credentials');
    await rename(
      join(credentialsDir, `${SERVICE}-${ACCOUNT}.enc`),
      join(credentialsDir, `${LEGACY_SERVICE}-${ACCOUNT}.enc`)
    );
    const afterRename = await readdir(credentialsDir);
    expect(afterRename).toContain(`${LEGACY_SERVICE}-${ACCOUNT}.enc`);
    expect(afterRename).not.toContain(`${SERVICE}-${ACCOUNT}.enc`);

    const present = await page.evaluate(
      ([service, account]) =>
        (
          window as unknown as {
            electronAPI: { keyring: { hasPassword(s: string, n: string): Promise<boolean> } };
          }
        ).electronAPI.keyring.hasPassword(service, account),
      [SERVICE, ACCOUNT]
    );
    expect(present).toBe(true);

    const value = await page.evaluate(
      ([service, account]) =>
        (
          window as unknown as {
            electronAPI: { keyring: { getPassword(s: string, n: string): Promise<string | null> } };
          }
        ).electronAPI.keyring.getPassword(service, account),
      [SERVICE, ACCOUNT]
    );
    expect(value).toBe('sk-legacy-value');

    await page.evaluate(
      async ([service, account]) => {
        await (
          window as unknown as {
            electronAPI: {
              keyring: { setPassword(s: string, n: string, p: string): Promise<void> };
            };
          }
        ).electronAPI.keyring.setPassword(service, account, 'sk-new-value');
      },
      [SERVICE, ACCOUNT]
    );

    const afterMigrate = await readdir(credentialsDir);
    expect(afterMigrate).toContain(`${SERVICE}-${ACCOUNT}.enc`);
    expect(afterMigrate).not.toContain(`${LEGACY_SERVICE}-${ACCOUNT}.enc`);

    const migrated = await page.evaluate(
      ([service, account]) =>
        (
          window as unknown as {
            electronAPI: { keyring: { getPassword(s: string, n: string): Promise<string | null> } };
          }
        ).electronAPI.keyring.getPassword(service, account),
      [SERVICE, ACCOUNT]
    );
    expect(migrated).toBe('sk-new-value');

    await page.evaluate(
      async ([service, account]) => {
        await (
          window as unknown as {
            electronAPI: { keyring: { deletePassword(s: string, n: string): Promise<void> } };
          }
        ).electronAPI.keyring.deletePassword(service, account);
      },
      [SERVICE, ACCOUNT]
    );
  });
});

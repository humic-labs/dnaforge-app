// @electron-lane manual: runs against a packaged release build; needs DNAFORGE_EXPECT_RELEASE_BUILD
import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { CURRENT_SCHEMA_VERSION } from './helpers/application-schema-version';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';

const APP_PATH = process.env.WAYPOINT_APP_PATH;
const EXPECT_RELEASE_BUILD = process.env.DNAFORGE_EXPECT_RELEASE_BUILD === '1';

if (process.platform === 'darwin' && !APP_PATH) {
  throw new Error(
    'WAYPOINT_APP_PATH is required for the packaged release-only migrations acceptance test'
  );
}

function resolveExecutable(appPath: string): string {
  return process.platform === 'darwin' ? join(appPath, 'Contents', 'MacOS', 'DNAForge') : appPath;
}

async function launch(
  userDataPath: string,
  sharedProfileContract: boolean
): Promise<{ app: ElectronApplication; page: Page }> {
  if (!APP_PATH) throw new Error('WAYPOINT_APP_PATH is required');
  const { app, page } = await launchPackagedElectronOverCdp({
    executablePath: resolveExecutable(APP_PATH),
    args: [
      `--user-data-dir=${userDataPath}`,
      ...(sharedProfileContract ? ['--dnaforge-test-shared-profile'] : []),
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...process.env,
      DNAFORGE_RELEASE_BUILD: '1',
      WAYPOINT_TEST: '1',
      ELECTRON_DISABLE_GPU: '1',
      NODE_ENV: 'test',
    },
    timeoutMs: 120_000,
  });
  await page.waitForLoadState('domcontentloaded');
  await page.getByTestId('appbar-right-controls').waitFor({ timeout: 30_000 });
  return { app, page };
}

function sqliteNumber(dbPath: string, sql: string): number {
  return Number(execFileSync('sqlite3', [dbPath, sql], { encoding: 'utf8' }).trim());
}

function sqliteText(dbPath: string, sql: string): string {
  return execFileSync('sqlite3', [dbPath, sql], { encoding: 'utf8' }).trim();
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test.describe('packaged release-only migrations', () => {
  test.skip(
    process.platform !== 'darwin',
    'packaged CDP acceptance currently runs on the macOS package-gate matrix'
  );

  test('launch applies the exact packaged build identity to a seeded older profile', async () => {
    const testInfo = test.info();
    const root = join(homedir(), '.waypoint-test');
    mkdirSync(root, { recursive: true });
    const sharedUserData = mkdtempSync(join(root, 'e2e1770-shared-profile-'));
    const privateUserData = `${sharedUserData}-dev`;
    const fenceExpiry = Date.now() + 60 * 60 * 1_000;
    for (const userDataPath of [sharedUserData, privateUserData]) {
      writeTelemetrySuppressionFence({
        userDataPath,
        reason: 'packaged_validation_test',
        expiresAtMs: fenceExpiry,
      });
    }
    const sharedDbPath = join(sharedUserData, 'dnaforge.db');
    const privateDbPath = join(privateUserData, 'dnaforge.db');
    let running: ElectronApplication | null = null;

    try {
      ({ app: running } = await launch(sharedUserData, false));
      await running.close();
      running = null;
      execFileSync('sqlite3', [
        sharedDbPath,
        [
          `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION - 1};`,
          "DELETE FROM settings WHERE key = 'database_last_writer';",
          "INSERT INTO settings (key, value, updated_at) VALUES ('e2e1770_shared_sentinel', 'shared-data-intact', 1) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;",
          'PRAGMA wal_checkpoint(TRUNCATE);',
        ].join(' '),
      ]);
      const sharedHashBeforeLaunch = sha256(sharedDbPath);

      const launched = await launch(sharedUserData, true);
      running = launched.app;
      const provenance = await launched.page.evaluate(() =>
        window.electronAPI.runtime.getProvenance()
      );

      expect(provenance.isReleaseBuild).toBe(EXPECT_RELEASE_BUILD);
      if (EXPECT_RELEASE_BUILD) {
        expect(provenance.userDataPath).toBe(sharedUserData);
        await expect(launched.page.getByTestId('appbar-non-release-profile')).not.toBeVisible();
      } else {
        expect(provenance.userDataPath).toBe(`${sharedUserData}-dev`);
        const profileBadge = launched.page.getByTestId('appbar-non-release-profile');
        await expect(profileBadge).toHaveText('dev');
        const profileBadgeTitle = await profileBadge.getAttribute('title');
        expect(profileBadgeTitle).toContain('Dev profile (isolated DB).');
        expect(profileBadgeTitle).toContain(`${sharedUserData}-dev`);

        await launched.page.screenshot({
          path: testInfo.outputPath('development-profile.png'),
        });
      }

      await running.close();
      running = null;

      if (EXPECT_RELEASE_BUILD) {
        expect(sqliteNumber(sharedDbPath, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION);
        expect(existsSync(privateDbPath)).toBe(false);
        expect(
          sqliteText(
            sharedDbPath,
            "SELECT value FROM settings WHERE key = 'e2e1770_shared_sentinel';"
          )
        ).toBe('shared-data-intact');
      } else {
        expect(sqliteNumber(sharedDbPath, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION - 1);
        expect(sqliteNumber(privateDbPath, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION);
        expect(sha256(sharedDbPath)).toBe(sharedHashBeforeLaunch);
        expect(
          sqliteText(
            privateDbPath,
            "SELECT value FROM settings WHERE key = 'e2e1770_shared_sentinel';"
          )
        ).toBe('shared-data-intact');
      }

      const activeDbPath = EXPECT_RELEASE_BUILD ? sharedDbPath : privateDbPath;
      const writerJson = execFileSync(
        'sqlite3',
        [activeDbPath, "SELECT value FROM settings WHERE key = 'database_last_writer';"],
        { encoding: 'utf8' }
      ).trim();
      expect(JSON.parse(writerJson)).toMatchObject({
        last_writer_is_release: EXPECT_RELEASE_BUILD,
      });
    } finally {
      await running?.close().catch(() => {});
      rmSync(sharedUserData, { recursive: true, force: true });
      rmSync(privateUserData, { recursive: true, force: true });
    }
  });
});

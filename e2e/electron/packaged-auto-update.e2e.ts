// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { test as base, expect } from '@playwright/test';
import { join } from 'path';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import {
  startMockUpdateServer,
  expectedFeedManifestPath,
  type MockUpdateServer,
} from './helpers/mock-update-server';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const APP_PATH = process.env.WAYPOINT_APP_PATH;

const FEED_PORT = Number(process.env.WAYPOINT_UPDATE_FEED_PORT ?? '8788');

function archFromAppPath(appPath: string): 'arm64' | 'x64' {
  return /mac-x64|mac-intel/.test(appPath) ? 'x64' : 'arm64';
}

function resolveExecutable(appPath: string): string {
  if (process.platform === 'darwin') {
    return join(appPath, 'Contents', 'MacOS', 'DNAForge');
  }
  return appPath;
}

function stageAppUpdateYml(appPath: string, feedUrl: string): void {
  const yml =
    `provider: generic\n` +
    `url: ${feedUrl}\n` +
    `channel: latest\n` +
    `updaterCacheDirName: dnaforge-fastloop-test-updater\n`;
  writeFileSync(join(appPath, 'Contents', 'Resources', 'app-update.yml'), yml);
}

type Fixtures = {
  mockServer: MockUpdateServer;
  packagedApp: {
    session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>>;
    userData: string;
  };
};

const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  mockServer: async ({}, use) => {
    const arch = APP_PATH ? archFromAppPath(APP_PATH) : 'arm64';
    const server = await startMockUpdateServer({ version: '999.0.0', arch, port: FEED_PORT });
    await use(server);
    await server.stop();
  },

  // eslint-disable-next-line no-empty-pattern
  packagedApp: async ({}, use) => {
    const userData = mkdtempSync(join(tmpdir(), 'waypoint-pkg-update-'));
    stageAppUpdateYml(
      APP_PATH as string,
      `http://127.0.0.1:${FEED_PORT}/__fallback_must_not_be_used__`
    );
    const {
      WAYPOINT_UPDATE_FEED_URL: _drop1,
      WAYPOINT_FORCE_UPDATER: _drop2,
      ...cleanEnv
    } = process.env;
    void _drop1;
    void _drop2;
    let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
    try {
      session = await launchPackagedElectronOverCdp({
        executablePath: resolveExecutable(APP_PATH as string),
        args: [`--user-data-dir=${userData}`, ...(process.env.CI ? ['--no-sandbox'] : [])],
        env: {
          ...cleanEnv,
          ELECTRON_DISABLE_GPU: '1',
          NODE_ENV: 'test',
          WAYPOINT_TEST: '1',
          WAYPOINT_PACKAGED_E2E_SHOW_WINDOW: '1',
          WAYPOINT_UPDATER_DISABLE_AUTODOWNLOAD: '1',
        },
        timeoutMs: 60_000,
      });
      await use({ session, userData });
    } finally {
      await session?.app.close().catch(() => undefined);
      try {
        rmSync(join(APP_PATH as string, 'Contents', 'Resources', 'app-update.yml'), {
          force: true,
        });
      } catch {}
      try {
        rmSync(userData, { recursive: true, force: true });
      } catch {}
    }
  },
});

test.describe('Packaged auto-update', () => {
  test.skip(
    !APP_PATH || process.platform !== 'darwin',
    'packaged auto-update — needs WAYPOINT_APP_PATH (a test-only package with ' +
      'WAYPOINT_UPDATE_FEED_BASE baked at http://127.0.0.1:<FEED_PORT>) and a macOS host'
  );

  test('packaged updater resolves the per-arch R2 feed and fires update-available', async ({
    mockServer,
    packagedApp,
  }) => {
    const { page, mainOutput } = packagedApp.session;
    await page.waitForLoadState('domcontentloaded');

    await page.evaluate(() => {
      interface Bridge {
        __updateAvailableFired?: boolean;
        __updateAvailableVersion?: string;
        electronAPI?: { on?: (channel: string, cb: (...args: unknown[]) => void) => void };
      }
      const w = window as unknown as Bridge;
      w.__updateAvailableFired = false;
      w.electronAPI?.on?.('update:available', (payload: unknown) => {
        w.__updateAvailableFired = true;
        const p = payload as { version?: string } | undefined;
        if (p?.version) w.__updateAvailableVersion = p.version;
      });
    });

    await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });

    await page.evaluate(async () => {
      const w = window as unknown as {
        electronAPI?: { update?: { checkManual?: () => Promise<void> } };
      };
      try {
        await w.electronAPI?.update?.checkManual?.();
      } catch {}
    });

    try {
      await page.waitForFunction(
        () =>
          (window as unknown as { __updateAvailableFired?: boolean }).__updateAvailableFired ===
          true,
        { timeout: 45_000 }
      );
    } catch (err) {
      console.error('=== MAIN PROCESS LOGS ===\n' + (mainOutput() || '(none captured)'));
      console.error(
        '=== MOCK SERVER REQUESTS ===\n' + (mockServer.requests.join('\n') || '(none)')
      );
      throw err;
    }

    const arch = archFromAppPath(APP_PATH as string);
    const wantPath = expectedFeedManifestPath(arch);
    expect(
      mockServer.requests,
      `packaged updater never requested ${wantPath}. Recorded requests:\n` +
        (mockServer.requests.join('\n') || '(none)') +
        '\n— the build did not resolve the per-arch R2 feed (regression in ' +
        'resolveUpdateFeedUrl or the baked __UPDATE_FEED_BASE__).'
    ).toContain(wantPath);

    const version = await page.evaluate(
      () => (window as unknown as { __updateAvailableVersion?: string }).__updateAvailableVersion
    );
    expect(version).toBe('999.0.0');
  });
});

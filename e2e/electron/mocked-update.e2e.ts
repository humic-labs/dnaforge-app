// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test as base, _electron, type ElectronApplication } from '@playwright/test';
import { join } from 'path';
import { mkdtempSync, rmSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { startMockUpdateServer, type MockUpdateServer } from './helpers/mock-update-server';

const TEST_API_PORT = '8099';

type Fixtures = {
  mockServer: MockUpdateServer;
  electronWithMockedUpdater: ElectronApplication;
};

const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  mockServer: async ({}, use) => {
    const server = await startMockUpdateServer({ version: '999.0.0' });
    await use(server);
    await server.stop();
  },

  electronWithMockedUpdater: async ({ mockServer }, use) => {
    const tmpUserData = mkdtempSync(join(tmpdir(), 'waypoint-mocked-update-'));
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          `--user-data-dir=${tmpUserData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: {
          ...process.env,
          ELECTRON_DISABLE_GPU: '1',
          NODE_ENV: 'test',
          WAYPOINT_TEST: '1',
          WAYPOINT_FORCE_UPDATER: '1',
          WAYPOINT_UPDATE_FEED_URL: mockServer.url,
        },
        timeout: 30_000,
      });
      await use(app);
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {}
      }
      if (existsSync(BUILD_ENV_LOCAL)) {
        try {
          unlinkSync(BUILD_ENV_LOCAL);
        } catch {}
      }
      try {
        rmSync(tmpUserData, { recursive: true, force: true });
      } catch {}
    }
  },
});

test('real electron-updater check against local mock fires update:available', async ({
  electronWithMockedUpdater,
}) => {
  test.setTimeout(30_000);

  const mainLogs: string[] = [];
  electronWithMockedUpdater.process().stdout?.on('data', (d) => mainLogs.push(String(d)));
  electronWithMockedUpdater.process().stderr?.on('data', (d) => mainLogs.push(String(d)));

  const page = await electronWithMockedUpdater.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.evaluate(() => {
    interface UpdateEventBridge {
      __updateAvailableFired?: boolean;
      electronAPI?: {
        on?: (channel: string, callback: (...args: unknown[]) => void) => void;
      };
    }
    const w = window as unknown as UpdateEventBridge;
    w.__updateAvailableFired = false;
    w.electronAPI?.on?.('update:available', () => {
      w.__updateAvailableFired = true;
    });
  });

  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });

  try {
    await page.waitForFunction(
      () => {
        const w = window as unknown as { __updateAvailableFired?: boolean };
        return w.__updateAvailableFired === true;
      },
      { timeout: 15_000 }
    );
  } catch (err) {
    console.error('=== MAIN PROCESS LOGS ===\n' + mainLogs.join(''));
    throw err;
  }
});

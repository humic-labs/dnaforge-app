// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { test, expect, type Page } from '@playwright/test';
import { join } from 'path';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';

import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const APP_PATH = process.env.WAYPOINT_APP_PATH;

function resolveExecutable(appPath: string): string {
  if (process.platform === 'darwin') {
    return join(appPath, 'Contents', 'MacOS', 'DNAForge');
  }
  return appPath;
}

test.describe('test-bridge-prod-gate (packaged)', () => {
  test.skip(
    !APP_PATH || process.platform !== 'darwin',
    'packaged-app gate test — needs WAYPOINT_APP_PATH and macOS host'
  );

  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let userData = '';

  test.afterEach(async () => {
    if (session) {
      await session.app.close().catch(() => undefined);
      session = undefined;
    }
    if (userData) {
      try {
        rmSync(userData, { recursive: true, force: true });
      } catch {}
      userData = '';
    }
  });

  test('window.__test is undefined in the packaged renderer (natural launch + adversarial ?e2e=true)', async () => {
    userData = mkdtempSync(join(tmpdir(), 'waypoint-prodgate-'));

    session = await launchPackagedElectronOverCdp({
      executablePath: resolveExecutable(APP_PATH!),
      args: [`--user-data-dir=${userData}`, ...(process.env.CI ? ['--no-sandbox'] : [])],
      env: {
        ...process.env,
        ELECTRON_DISABLE_GPU: '1',
        NODE_ENV: 'test',
      },
      timeoutMs: 120000,
    });

    const page: Page = session.page;
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('body', { timeout: 30000 });

    const naturalBridgeType = await page.evaluate(
      () => typeof (window as unknown as { __test?: unknown }).__test
    );
    expect(naturalBridgeType).toBe('undefined');

    await session.evaluateMain<boolean>(`(async () => {
      const require = process.getBuiltinModule('module').createRequire(process.execPath);
      const { BrowserWindow } = require('electron');
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error('no BrowserWindow to mutate');
      const url = new URL(win.webContents.getURL());
      url.searchParams.set('e2e', 'true');
      await win.webContents.loadURL(url.toString());
      return true;
    })()`);

    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('body', { timeout: 30000 });

    const e2eParam = await page.evaluate(() =>
      new URLSearchParams(window.location.search).get('e2e')
    );
    expect(e2eParam).toBe('true');

    const adversarialBridgeType = await page.evaluate(
      () => typeof (window as unknown as { __test?: unknown }).__test
    );
    expect(adversarialBridgeType).toBe('undefined');
  });
});

// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const APP_PATH = process.env.WAYPOINT_APP_PATH;
const CONFIRM_CHANNEL = 'agent:confirm-destructive-file';
const REPO_ROOT = resolve(__dirname, '../..');
const SCREENSHOT_PATH = resolve(
  REPO_ROOT,
  '.evidence/E2E-2228/agent-inline-confirmation-packaged.png'
);

function resolveExecutable(appPath: string): string {
  return process.platform === 'darwin' ? join(appPath, 'Contents', 'MacOS', 'DNAForge') : appPath;
}

test.describe('packaged inline agent approval', () => {
  test.skip(
    !APP_PATH || process.platform !== 'darwin',
    'packaged proof — needs WAYPOINT_APP_PATH + macOS host'
  );

  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let page: Page;
  let userDataDir: string | undefined;

  test.beforeAll(async () => {
    if (!APP_PATH || process.platform !== 'darwin') return;
    const userDataRoot = join(homedir(), '.waypoint-test');
    mkdirSync(userDataRoot, { recursive: true });
    userDataDir = mkdtempSync(join(userDataRoot, 'e2e2228-inline-approval-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    session = await launchPackagedElectronOverCdp({
      executablePath: resolveExecutable(APP_PATH),
      args: [`--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        ELECTRON_DISABLE_GPU: '1',
        NODE_ENV: 'test',
        WAYPOINT_TEST: '1',
      },
      timeoutMs: 120_000,
    });
    page = session.page;
    await page.waitForLoadState('domcontentloaded');
  });

  test.afterAll(async () => {
    await session?.app.close();
    if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('the packaged app boots and renders the renderer (main-process changes do not break packaging)', async () => {
    await expect(page.locator('body')).toBeVisible();
    const html = await page.evaluate(() => document.body.innerHTML.length);
    expect(html).toBeGreaterThan(0);
  });

  test('DENY: the inline approval renders in the .app and routes { allow: false } to main', async () => {
    const reply = await driveConfirm(session!, page, 'pkg-deny', 'agent-confirm-deny');
    expect(reply).toEqual({ allow: false, choice: 'deny' });
  });

  test('ALLOW: the inline approval routes { allow: true } to main', async () => {
    const reply = await driveConfirm(session!, page, 'pkg-allow', 'agent-confirm-allow');
    expect(reply).toEqual({ allow: true, choice: 'once' });
  });
});

async function driveConfirm(
  session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>>,
  page: Page,
  requestId: string,
  buttonTestId: string
): Promise<unknown> {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 15000 });

  await session.evaluateMain<boolean>(`(() => {
    const require = process.getBuiltinModule('module').createRequire(process.execPath);
    const { ipcMain, BrowserWindow } = require('electron');
    const channel = ${JSON.stringify(CONFIRM_CHANNEL)};
    const id = ${JSON.stringify(requestId)};
    globalThis.__pkgReply = undefined;
    ipcMain.once(channel + ':response:' + id, (_event, response) => {
      globalThis.__pkgReply = response;
    });
    BrowserWindow.getAllWindows()[0]?.webContents.send(channel, {
      requestId: id,
      toolName: 'Write',
      operation: 'Overwrite file',
      resolvedPath: '/Users/tester/workspace/design.gb',
    });
    return true;
  })()`);

  const approval = page.getByTestId('agent-confirm-inline');
  await expect(approval).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-chat-drop-zone]')).toContainText('design.gb');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByTestId('destructive-confirm-dialog')).toHaveCount(0);
  if (requestId === 'pkg-deny') {
    mkdirSync(resolve(REPO_ROOT, '.evidence/E2E-2228'), { recursive: true });
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false });
  }
  await page.getByTestId(buttonTestId).click();
  await expect(approval).toBeHidden();

  await expect
    .poll(() => session.evaluateMain<unknown>('globalThis.__pkgReply'), { timeout: 15_000 })
    .not.toBeUndefined();
  return session.evaluateMain<unknown>('globalThis.__pkgReply');
}

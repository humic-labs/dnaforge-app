// @electron-lane informational

import { test, expect } from './electron-fixtures';
import type { Locator, Page } from '@playwright/test';
import { updateIPC } from './helpers/update-ipc';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

async function waitForToastSettled(page: Page, toast: Locator): Promise<void> {
  await toast
    .evaluate((el) =>
      Promise.all(
        el.getAnimations({ subtree: true }).map((anim) => anim.finished.catch(() => undefined))
      )
    )
    .catch(() => undefined);
  await waitForPaintFlush(page, 2);
}

const SCREENSHOT_OPTS = {
  threshold: 0.1,
  maxDiffPixelRatio: 0.01,
  animations: 'disabled' as const,
};

test.describe('update toast visual regression (+)', () => {
  test.skip(
    process.platform !== 'darwin',
    'darwin-only baselines committed; Linux baselines deferred (see plan doc)'
  );

  test('no-update info toast', async ({ electronApp, page }) => {
    await electronApp.evaluate(({ BrowserWindow }, version) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('update:no-update', { version });
    }, '1.2.3');
    const toast = page.locator('[data-testid="toast-info"]').filter({ hasText: /up to date/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await waitForToastSettled(page, toast);
    await expect(toast).toHaveScreenshot('toast-no-update.png', SCREENSHOT_OPTS);
  });

  test('update downloaded toast (Restart now)', async ({ electronApp, page }) => {
    await updateIPC.sendDownloaded(electronApp, '99.0.0');
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Update v99\.0\.0 ready/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await waitForToastSettled(page, toast);
    await expect(toast).toHaveScreenshot('toast-update-downloaded.png', SCREENSHOT_OPTS);
  });

  test('check error: network', async ({ electronApp, page }) => {
    await updateIPC.sendError(electronApp, 'getaddrinfo ENOTFOUND github.com', 'check', 'network');
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Couldn.?t reach the update server/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await waitForToastSettled(page, toast);
    await expect(toast).toHaveScreenshot('toast-error-network.png', SCREENSHOT_OPTS);
  });

  test('check error: no-manifest (visual confirms NO Retry button)', async ({
    electronApp,
    page,
  }) => {
    await updateIPC.sendError(electronApp, "ENOENT: open 'app-update.yml'", 'check', 'no-manifest');
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /aren.?t available for this build/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await waitForToastSettled(page, toast);
    await expect(toast).toHaveScreenshot('toast-error-no-manifest.png', SCREENSHOT_OPTS);
  });

  test('check error: unknown', async ({ electronApp, page }) => {
    await updateIPC.sendError(
      electronApp,
      'YAMLException: bad indentation of a mapping entry',
      'check',
      'unknown'
    );
    const toast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: /Update check failed/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await waitForToastSettled(page, toast);
    await expect(toast).toHaveScreenshot('toast-error-unknown.png', SCREENSHOT_OPTS);
  });

  test('download error toast (warning-toned)', async ({ electronApp, page }) => {
    await updateIPC.sendError(electronApp, 'connection reset by peer', 'download');
    const toast = page
      .locator('[data-testid="toast-warning"]')
      .filter({ hasText: /Update download was interrupted/i });
    await expect(toast).toBeVisible({ timeout: 5000 });
    await waitForToastSettled(page, toast);
    await expect(toast).toHaveScreenshot('toast-error-download.png', SCREENSHOT_OPTS);
  });
});

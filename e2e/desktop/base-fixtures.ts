import type {} from './types/window';
import {
  test as base,
  expect,
  type ConsoleMessage,
  type Frame,
  type Page,
  type Request,
  type TestInfo,
} from '@playwright/test';

import { desktopE2EUrl } from './desktop-e2e-url';

export type BaseTestFixtures = {
  desktopPage: Page;
};

export const test = base.extend<BaseTestFixtures>({
  desktopPage: async ({ page }, use, testInfo) => {
    await page.addInitScript(() => {
      if (window.top !== window) return;
      const key = 'dnaforge:e2e-document-boot-count';
      const previous = Number(sessionStorage.getItem(key) ?? '0');
      sessionStorage.setItem(key, String(previous + 1));
    });
    await page.goto(desktopE2EUrl());
    await page.waitForLoadState('domcontentloaded');

    await dismissWhatsNewDialog(page);
    await dismissConsentBanner(page);
    await clearAmbientToasts(page);

    const stopRecording = recordUnexpectedNavigations(page);
    await use(page);
    await stopRecording(testInfo);
  },
});

function recordUnexpectedNavigations(page: Page): (testInfo: TestInfo) => Promise<void> {
  const startedAt = Date.now();
  const events: string[] = [];
  let navigations = 0;
  const at = () => `+${Date.now() - startedAt}ms`;
  const keep = (line: string) => {
    events.push(line);
    if (events.length > 60) events.shift();
  };
  const onRequest = (request: Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      navigations += 1;
      keep(`${at()} navigation request ${request.method()} ${request.url()}`);
    }
  };
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) keep(`${at()} main frame now at ${frame.url()}`);
  };
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      keep(`${at()} console.${message.type()}: ${message.text().slice(0, 300)}`);
    }
  };
  const onPageError = (error: Error) => keep(`${at()} page error: ${error.message.slice(0, 300)}`);
  const onCrash = () => keep(`${at()} renderer crashed`);
  page.on('request', onRequest);
  page.on('framenavigated', onNavigated);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('crash', onCrash);
  return async (testInfo) => {
    page.off('request', onRequest);
    page.off('framenavigated', onNavigated);
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('crash', onCrash);
    if (navigations === 0 || testInfo.status === testInfo.expectedStatus) return;
    const report = [`[E2E-3244] ${navigations} navigation(s) after setup:`, ...events].join('\n');
    console.log(report);
    await testInfo.attach('unexpected-navigation', { body: report, contentType: 'text/plain' });
  };
}

export { expect };
export type { Page, Locator } from '@playwright/test';

export async function dismissWhatsNewDialog(page: Page): Promise<void> {
  const dialog = page.locator('[data-testid="whats-new-dialog"]');
  try {
    await dialog
      .or(page.locator('[data-testid="files-button"]'))
      .first()
      .waitFor({ state: 'visible', timeout: 3000 });
    if (await dialog.isVisible()) {
      await dialog.locator('button').click();
      await dialog.waitFor({ state: 'hidden', timeout: 2000 });
    }
  } catch {}
}

export async function dismissConsentBanner(page: Page): Promise<void> {
  if (new URL(page.url()).searchParams.get('e2e') === 'true') return;

  const consentToast = page
    .locator('[data-testid="toast-container"]')
    .locator('[data-testid^="toast-"]')
    .filter({ hasText: /DNAForge shares optional usage analytics to help improve the app/ });
  try {
    await consentToast.waitFor({ state: 'visible', timeout: 3000 });
    await consentToast.getByTestId('toast-dismiss').click();
    await consentToast.waitFor({ state: 'hidden', timeout: 2000 });
  } catch {}
}

export async function clearAmbientToasts(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () =>
        typeof (window as unknown as { __waypoint_clearToasts?: () => void })
          .__waypoint_clearToasts === 'function',
      null,
      { timeout: 5000 }
    )
    .catch(() => undefined);

  await page.evaluate(() => {
    const win = window as unknown as { __waypoint_clearToasts?: () => void };
    win.__waypoint_clearToasts?.();
  });
}

export async function ensureWorkspaceSelected(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 15000 });
}

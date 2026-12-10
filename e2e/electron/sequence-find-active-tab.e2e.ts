// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { mountedFixtureSequencePath } from './helpers/mounted-fixture-sequence';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-find-active-tab-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

async function openSequenceTab(page: Page, filePath: string): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(async (p) => {
    await (window as unknown as DesktopTestWindow).__test.openSequenceTab(p);
  }, filePath);
  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 60_000,
  });
}

async function pressFind(page: Page): Promise<void> {
  await page
    .locator('[data-testid="sequence-viewer-container"]')
    .first()
    .click({ position: { x: 24, y: 24 } });
  await page.evaluate(() => {
    const isMac = /Mac|iPhone|iPad|iPod/i.test(
      (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ??
        navigator.platform ??
        ''
    );
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
      })
    );
  });
}

async function closeFind(page: Page): Promise<void> {
  await page.evaluate(() => {
    document
      .querySelector('[role="search"][aria-label="Find in sequence"] input')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

test.describe('Cmd+F binds Find to the active sequence tab', () => {
  test('opens Find on the visible tab with multiple sequence tabs open', async ({ page }) => {
    test.setTimeout(120_000);
    const findShell = page.locator('[role="search"][aria-label="Find in sequence"]');
    const workspace = createTestWorkspace({
      name: 'find-active-tab',
      fixture: 'smallCircular',
      additionalFiles: ['largeCircular'],
    });
    try {
      const small = await mountedFixtureSequencePath(page, workspace.gbFile);
      const largeSource = workspace.files.find((file) => file !== workspace.gbFile);
      if (!largeSource) throw new Error('Large circular fixture was not copied');
      const large = (await waitForPackagedSequence(workspace.dir, largeSource)).product;

      await openSequenceTab(page, small);
      await openSequenceTab(page, large);

      await pressFind(page);
      await expect(
        findShell,
        'Cmd+F opened Find on the active tab (not an off-screen one)'
      ).toBeVisible({ timeout: 10_000 });
      await closeFind(page);
      await expect(findShell).toBeHidden({ timeout: 10_000 });

      const firstTab = page.locator('[role="tab"][data-tab-id]').first();
      await firstTab.click();
      await pressFind(page);
      await expect(
        findShell,
        'after switching tabs, Cmd+F opens Find on the newly-active tab'
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      workspace.cleanup();
    }
  });
});

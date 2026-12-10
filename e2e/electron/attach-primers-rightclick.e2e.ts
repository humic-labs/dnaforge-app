// @electron-lane macos-gpu

import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import { openEditableSequenceFixture } from './fixtures/editable-sequence';
import { waitForAnimationWindow, waitForPaintFlush } from '../helpers/wait-for-settled';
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
      `electron-userdata-e2e-791-attach-primers-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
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

const FIXTURE_PATH = fixturePath('linearSfgfpCds');

/* eslint-disable @typescript-eslint/no-explicit-any */

async function openFixture(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await openEditableSequenceFixture(page, FIXTURE_PATH);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
}

async function currentSelectionKind(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const map = (window as unknown as DesktopTestWindow).__test?.workspaceSelection ?? {};
    const path = Object.keys(map)[0];
    return path ? (map[path]?.selection?.kind ?? null) : null;
  });
}

async function currentCanvasSelection(page: Page): Promise<{ start: number; end: number } | null> {
  return page.evaluate(() => {
    const map = (window as unknown as DesktopTestWindow).__test?.canvasInteraction ?? {};
    const path = Object.keys(map)[0];
    return path ? (map[path]?.canvasSelection ?? null) : null;
  });
}

async function seed2DSelection(page: Page): Promise<void> {
  await page.keyboard.press('Escape').catch(() => undefined);
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await canvas.click({ position: { x: 20, y: 20 } }).catch(() => undefined);
  await waitForPaintFlush(page, 1);
  await canvas.dragTo(canvas, {
    sourcePosition: { x: 80, y: 60 },
    targetPosition: { x: 220, y: 60 },
    force: true,
  });
  await expect.poll(() => currentSelectionKind(page), { timeout: 5_000 }).toBe('range');
}

async function menuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((el) =>
      Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
    );
  });
}

async function openAttachPrimersMenu(page: Page): Promise<string[]> {
  const positions = [
    { x: 120, y: 60 },
    { x: 180, y: 60 },
    { x: 300, y: 60 },
    { x: 240, y: 55 },
    { x: 120, y: 50 },
    { x: 360, y: 60 },
  ];
  const canvas = page.getByTestId('sequence-canvas-interactive');
  let last: string[] = [];
  for (const position of positions) {
    await canvas.click({ button: 'right', position, force: true });
    await expect
      .poll(() => menuLabels(page), { timeout: 500, intervals: [50, 100] })
      .not.toEqual([])
      .catch(() => undefined);
    last = await menuLabels(page);
    if (last.some((l) => l.startsWith('Attach Primers'))) return last;
    await page.keyboard.press('Escape').catch(() => undefined);
  }
  throw new Error(`No "Attach Primers" item found. Last menu: ${JSON.stringify(last)}`);
}

async function clickAttachPrimers(page: Page): Promise<void> {
  const handle = await page.evaluateHandle(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    for (const menu of menus) {
      for (const button of Array.from(menu.querySelectorAll('button'))) {
        if ((button.textContent ?? '').trim().startsWith('Attach Primers')) return button;
      }
    }
    return null;
  });
  const element = handle.asElement();
  if (!element) throw new Error('Attach Primers menu item not found');

  await element.dispatchEvent('mousedown');
}

async function regionModeValue(page: Page): Promise<string> {
  const select = page.getByTestId('region-mode-select');
  await expect(select).toBeVisible({ timeout: 10_000 });
  return select.inputValue();
}

test.describe('right-click Attach Primers', () => {
  test('whole-sequence scope when there is no selection', async ({ page }) => {
    test.setTimeout(150_000);
    await openFixture(page);

    await page.keyboard.press('Escape').catch(() => undefined);
    await expect.poll(() => currentSelectionKind(page), { timeout: 5_000 }).not.toBe('range');

    const labels = await openAttachPrimersMenu(page);
    expect(labels).toContain('Attach Primers');

    expect(labels).not.toContain('Attach Primers to selection');
    expect(labels).not.toContain('Design Primers');

    await clickAttachPrimers(page);

    await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });

    await expect(page.getByTestId('primer-search-panel')).toBeVisible({ timeout: 10_000 });
    expect(await regionModeValue(page)).toBe('entire');

    await expect(page.getByTestId('primer-search-panel')).toHaveAttribute(
      'data-has-searched',
      'false'
    );
    await expect(page.getByTestId('primer-search-button')).toBeVisible();
  });

  test('selection scope when a region is highlighted', async ({ page }) => {
    test.setTimeout(150_000);
    await openFixture(page);

    await seed2DSelection(page);

    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position: { x: 120, y: 60 }, force: true });
    await expect
      .poll(() => menuLabels(page), { timeout: 5_000 })
      .toEqual(expect.arrayContaining(['Attach Primers']));

    const selection = await currentCanvasSelection(page);
    expect(selection).not.toBeNull();

    await clickAttachPrimers(page);

    await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('primer-search-panel')).toBeVisible({ timeout: 10_000 });

    expect(await regionModeValue(page)).toBe('custom');
    await expect(page.getByTestId('region-start-input')).toHaveValue(String(selection!.start));
    await expect(page.getByTestId('region-end-input')).toHaveValue(String(selection!.end));

    await expect(page.getByTestId('primer-search-panel')).toHaveAttribute(
      'data-has-searched',
      'false'
    );
  });

  test('reopening the primers drawer normally does NOT replay the Attach scope', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await openFixture(page);

    await page.keyboard.press('Escape').catch(() => undefined);
    await openAttachPrimersMenu(page);
    await clickAttachPrimers(page);
    await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('region-mode-select')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toHaveCount(0, { timeout: 10_000 });

    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });

    await waitForAnimationWindow(page, { minFrames: 6, minDurationMs: 500 });
    await expect(page.getByTestId('region-mode-select')).toHaveCount(0);
    await expect(page.getByTestId('primer-search-panel')).toHaveCount(0);
  });
});

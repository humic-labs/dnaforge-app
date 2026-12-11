// @electron-lane linux
import type { InstalledMainTestGlobals } from '../../apps/desktop/src/main/test-bridge';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';

type SequenceTestBridge = {
  openSequenceTab(filePath: string): Promise<string | null>;
  getCanvasState(): {
    panels: Array<{ tabs: Array<{ id: string; type: string; entityId: string }> }>;
  };
  getLoadedSequences(): {
    sequences: Array<{ documentId: string; dirty: boolean }>;
  };
};

type MainDirtyState = { hasDirtyWork: boolean; details: string };

async function openSequenceTab(page: Page, filePath: string): Promise<string> {
  const documentId = await page.evaluate(async (path) => {
    const bridge = (window as unknown as { __test?: SequenceTestBridge }).__test;
    if (!bridge) throw new Error('window.__test bridge is not available');
    const tabId = await bridge.openSequenceTab(path);
    if (!tabId) throw new Error(`Opening sequence source failed: ${path}`);
    const tab = bridge
      .getCanvasState()
      .panels.flatMap((panel) => panel.tabs)
      .find((candidate) => candidate.id === tabId);
    if (tab?.type !== 'sequence') throw new Error(`Opened tab ${tabId} is not a sequence tab`);
    return tab.entityId;
  }, filePath);

  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
  return documentId;
}

async function sequenceDirty(page: Page, documentId: string): Promise<boolean | null> {
  return page.evaluate((id) => {
    const bridge = (window as unknown as { __test?: SequenceTestBridge }).__test;
    if (!bridge) return null;
    return bridge.getLoadedSequences().sequences.find((sequence) => sequence.documentId === id)
      ?.dirty;
  }, documentId);
}

async function mainDirtyState(electronApp: ElectronApplication): Promise<MainDirtyState | null> {
  return electronApp.evaluate(() => {
    const testBridge = (globalThis as unknown as Partial<InstalledMainTestGlobals>).__waypointTest;
    return testBridge?.getDirtyState() ?? null;
  });
}

async function menuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((menu) =>
      Array.from(menu.querySelectorAll('button')).map((button) => button.textContent?.trim() ?? '')
    );
  });
}

async function openSequenceMenuWithLabel(page: Page, label: string): Promise<string[]> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  const positions = [
    { x: 120, y: 60 },
    { x: 180, y: 60 },
    { x: 240, y: 60 },
    { x: 300, y: 60 },
    { x: 120, y: 80 },
  ];

  let lastLabels: string[] = [];
  for (const position of positions) {
    await canvas.click({ button: 'right', position, force: true });
    await expect
      .poll(() => menuLabels(page), { timeout: 500, intervals: [50, 100] })
      .not.toEqual([])
      .catch(() => undefined);
    lastLabels = await menuLabels(page);
    if (lastLabels.includes(label)) return lastLabels;
    await page.keyboard.press('Escape').catch(() => undefined);
  }

  throw new Error(`No "${label}" item found. Last menu: ${JSON.stringify(lastLabels)}`);
}

test.describe('sequence view orientation state', () => {
  test('flipping orientation persists view metadata without dirtying the sequence file', async ({
    electronApp,
    page,
    workspace,
  }) => {
    const documentId = await openSequenceTab(page, workspace.gbFile);
    expect(await sequenceDirty(page, documentId)).toBe(false);
    expect(await mainDirtyState(electronApp)).toMatchObject({ hasDirtyWork: false });

    await openSequenceMenuWithLabel(page, 'Reverse complement viewing direction');
    await page
      .getByRole('menuitem', { name: 'Reverse complement viewing direction', exact: true })
      .click();

    await openSequenceMenuWithLabel(page, 'Reset sequence view');
    await page.keyboard.press('Escape');

    // window: a delayed orientation save must leave the sequence clean.
    await page.waitForTimeout(750);
    expect(await sequenceDirty(page, documentId)).toBe(false);
    expect(await mainDirtyState(electronApp)).toMatchObject({ hasDirtyWork: false });
    await expect(page.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  });

  test('offers "Re-index here" for a bare-location right-click on a circular sequence', async ({
    page,
    workspace,
  }) => {
    await openSequenceTab(page, workspace.gbFile);
    await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });

    const locationLabels = await openSequenceMenuWithLabel(page, 'Re-index here');
    expect(locationLabels).toContain('Re-index here');
  });
});

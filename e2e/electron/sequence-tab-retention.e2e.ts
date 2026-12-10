// @electron-lane linux
import { expect, type Page } from '@playwright/test';
import { basename } from 'path';
import { fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, FIXTURE_FILES } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-tab-retention',
      additionalFiles: ['homingEndoTargets', 'circularOriginSpanningCDS'],
    });
    await use(ws);
    ws.cleanup();
  },
});

type RuntimeWithPressure = {
  electronAPI: {
    runtime: {
      forceMemoryPressure(level: string | null): Promise<{ level: string; source: string }>;
    };
  };
};

test.describe('Sequence tab retention', () => {
  test('switching back reuses the drawn map, and memory pressure unmounts hidden tabs', async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const tabs: string[] = [];
    for (const fixture of [
      FIXTURE_FILES.smallCircular,
      FIXTURE_FILES.homingEndoTargets,
      FIXTURE_FILES.circularOriginSpanningCDS,
    ]) {
      await fileTreeItemByName(page, basename(fixture)).dblclick();
      const id = await waitForActiveSequenceTab(page, tabs);
      await tagMapCanvas(page, id);
      tabs.push(id);
    }
    const [first, second, third] = tabs;

    for (const id of [first, second, third, first, third]) {
      await showTab(page, id);
      expect(await mapCanvasTag(page, id), `map canvas of ${id} after switching back`).toBe(id);
    }

    const forced = await page.evaluate(() =>
      (window as unknown as RuntimeWithPressure).electronAPI.runtime.forceMemoryPressure('critical')
    );
    expect(forced).toMatchObject({ level: 'critical', source: 'forced' });
    try {
      expect(await mapCanvasTag(page, third)).toBe(third);
      for (const id of [first, second]) {
        await showTab(page, id);
        expect(await mapCanvasTag(page, id), `${id} was evicted under critical pressure`).not.toBe(
          id
        );
      }
    } finally {
      await page.evaluate(() =>
        (window as unknown as RuntimeWithPressure).electronAPI.runtime.forceMemoryPressure(null)
      );
    }
  });
});

async function showTab(page: Page, tabId: string): Promise<void> {
  await page.locator(`[data-testid="tab-${tabId}"]`).click();
  await expect(
    page.locator(`#tab-content-${tabId} [data-minimap-type="webgl"] canvas`)
  ).toBeVisible({ timeout: 30_000 });
}

async function tagMapCanvas(page: Page, tabId: string): Promise<void> {
  await page.evaluate((id) => {
    const canvas = document
      .getElementById(`tab-content-${id}`)
      ?.querySelector('[data-minimap-type="webgl"] canvas') as HTMLCanvasElement | null;
    if (!canvas) throw new Error(`No map canvas for ${id}`);
    canvas.dataset.e2e2974 = id;
  }, tabId);
}

async function mapCanvasTag(page: Page, tabId: string): Promise<string | null> {
  return page.evaluate((id) => {
    const canvas = document
      .getElementById(`tab-content-${id}`)
      ?.querySelector('[data-minimap-type="webgl"] canvas') as HTMLCanvasElement | null;
    return canvas?.dataset.e2e2974 ?? null;
  }, tabId);
}

async function waitForActiveSequenceTab(page: Page, known: string[]): Promise<string> {
  const handle = await page.waitForFunction(
    (knownIds) => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore?.getState();
      const panel = store?.panels[store.focusedPanelId];
      const tab = panel?.tabs.find((item: { id: string }) => item.id === panel.activeTabId);
      if (!tab || tab.type !== 'sequence' || knownIds.includes(tab.id)) return null;
      const host = document.getElementById(`tab-content-${tab.id}`);
      return host?.querySelector('[data-minimap-type="webgl"] canvas') ? (tab.id as string) : null;
    },
    known,
    { timeout: 60_000 }
  );
  return (await handle.jsonValue()) as string;
}

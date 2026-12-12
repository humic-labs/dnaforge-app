// @electron-lane linux
import { expect } from '@playwright/test';
import { test } from './electron-fixtures';

const MAP_TOGGLE = '[data-testid="sequence-renderer-visibility-map"]';
const SEQUENCE_TOGGLE = '[data-testid="sequence-renderer-visibility-sequence"]';
const SPLIT_TOGGLE = '[data-testid="sequence-map-placement-horizontal"]';
const SURFACE_LAYOUT = '[data-testid="sequence-map-surface-layout"]';
const SEQUENCE_PANE = '[data-testid="sequence-viewer-container"]';

async function paneWidth(page: import('@playwright/test').Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  return Math.round(box?.width ?? 0);
}

test.describe('new assembly opens on the map', () => {
  test('opens map-only, and the Sequence/Split control still works', async ({
    page,
    electronApp,
    workspace,
  }) => {
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });

    await page.evaluate(async (workspaceRoot) => {
      const bridge = window.__test as typeof window.__test & {
        createAssemblyArtifact: (context: {
          workspaceRoot: string;
          parentPath: string;
          artifactTitle: string;
          artifactFileName: string;
        }) => Promise<void>;
      };
      await bridge.createAssemblyArtifact({
        workspaceRoot,
        parentPath: workspaceRoot,
        artifactTitle: 'E2E Assembly',
        artifactFileName: 'E2E Assembly.wpdesign.json',
      });
    }, workspace.dir);
    await expect(page.getByRole('tab', { name: /E2E Assembly/ })).toBeVisible({ timeout: 20_000 });

    const designId = await page.evaluate(() => {
      const store = (
        window as unknown as { __test: { getDesignStore: () => Record<string, never> } }
      ).__test.getDesignStore() as unknown as {
        activeDesignId: string | null;
        addRegion: (id: string, region: Record<string, unknown>) => void;
      };
      const id = store.activeDesignId;
      if (!id) return null;
      store.addRegion(id, {
        sourceSequenceId: '/tmp/seed.gb',
        sourceSequenceName: 'seed',
        sourceStart: 0,
        sourceEnd: 600,
        sequence: 'ATGC'.repeat(150),
        annotations: [],
        sourceType: 'pcr',
      });
      return id;
    });
    expect(designId, 'the new assembly should be the active design').not.toBeNull();

    await page.waitForSelector(SURFACE_LAYOUT, { state: 'visible', timeout: 20_000 });
    await page.waitForSelector(MAP_TOGGLE, { state: 'visible', timeout: 20_000 });

    await expect(page.locator(MAP_TOGGLE)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(SEQUENCE_TOGGLE)).toHaveAttribute('aria-pressed', 'false');

    const surfaceWidth = await paneWidth(page, SURFACE_LAYOUT);
    expect(surfaceWidth).toBeGreaterThan(0);

    expect(await paneWidth(page, SEQUENCE_PANE)).toBe(0);

    await page.click(SPLIT_TOGGLE);
    await expect(page.locator(MAP_TOGGLE)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator(SEQUENCE_TOGGLE)).toHaveAttribute('aria-pressed', 'false');

    await expect
      .poll(async () => paneWidth(page, SEQUENCE_PANE), { timeout: 10_000 })
      .toBeGreaterThan(0);

    const splitSequenceWidth = await paneWidth(page, SEQUENCE_PANE);
    expect(splitSequenceWidth).toBeLessThan(surfaceWidth);

    await page.click(MAP_TOGGLE);
    await expect(page.locator(MAP_TOGGLE)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => paneWidth(page, SEQUENCE_PANE), { timeout: 10_000 }).toBe(0);
  });
});

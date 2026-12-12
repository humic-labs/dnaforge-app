import { test, expect } from './base-fixtures';

test('@evidence deferred-oversized loadStatus renders DeferredSequenceTab', async ({
  desktopPage,
}) => {
  await desktopPage.evaluate(() => {
    const w = window as unknown as { __canvasStore?: { setState: (s: unknown) => void } };
    const store = w.__canvasStore;
    if (!store) throw new Error('__canvasStore not exposed in browser-mode');
    store.setState({
      panels: {
        main: {
          id: 'main',
          tabs: [
            {
              id: 'evidence-tab',
              type: 'sequence',
              entityId: '/mock/oversize/giant-genome.gb',
              label: 'giant-genome.gb',
              loadStatus: 'deferred-oversized',
              fileSizeBytes: 200 * 1024 * 1024,
            },
          ],
          activeTabId: 'evidence-tab',
        },
      },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
      oversizeScanComplete: true,
    });
  });

  await expect(desktopPage.locator('[data-testid="canvas-deferred-sequence-tab"]')).toBeVisible({
    timeout: 5000,
  });
  await expect(desktopPage.locator('[data-testid="sequence-loaded"]')).toHaveCount(0);
  await expect(desktopPage.locator('[data-testid="canvas-deferred-sequence-tab"]')).toContainText(
    'giant-genome.gb'
  );
  await expect(desktopPage.locator('[data-testid="canvas-deferred-sequence-tab"]')).toContainText(
    '200.0 MB'
  );
});

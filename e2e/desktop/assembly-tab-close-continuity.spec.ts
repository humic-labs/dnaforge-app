import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { test, expect } from './base-fixtures';

test.describe('assembly tab close continuity', () => {
  test('@evidence @tripwire/closing the middle tab exposes its right neighbor with painted sequence content', async ({
    desktopPage,
  }) => {
    await desktopPage.waitForFunction(
      () =>
        typeof (
          window as unknown as {
            __scenarios?: { applyDevScenarioPreset?: unknown };
          }
        ).__scenarios?.applyDevScenarioPreset === 'function'
    );
    await desktopPage.evaluate(async () => {
      await (
        window as unknown as {
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
        }
      ).__scenarios.applyDevScenarioPreset('real-assembly-many-tabs');
    });

    const transition = await desktopPage.evaluate(() => {
      const store = window.__canvasStore.getState();
      const panel = store.panels.main;
      const targetId = panel.activeTabId;
      const targetIndex = panel.tabs.findIndex((tab) => tab.id === targetId);
      const survivorId = panel.tabs[targetIndex + 1]?.id;
      if (!targetId || !survivorId) throw new Error('scenario did not open an active middle tab');
      return { targetId, survivorId };
    });

    await desktopPage.getByTestId(`tab-close-${transition.targetId}`).click();

    await expect
      .poll(() =>
        desktopPage.evaluate(() => window.__canvasStore.getState().panels.main.activeTabId)
      )
      .toBe(transition.survivorId);
    await expect(desktopPage.getByTestId(`tab-${transition.targetId}`)).toHaveCount(0);
    await expect(desktopPage.getByTestId(`tab-${transition.survivorId}`)).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect
      .poll(() =>
        desktopPage.evaluate((survivorId) => {
          const host = document.getElementById(`tab-content-${survivorId}`);
          return host?.parentElement?.dataset.testid ?? null;
        }, transition.survivorId)
      )
      .toBe('tab-portal-target');

    await assertCanvasHasContent(desktopPage, 'sequence-viewer-1d');
  });
});

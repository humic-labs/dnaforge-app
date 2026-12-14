import { test, expect } from '../scenario-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario, DESIGN_ID } from './fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

test.describe('Junction workbench navigation controls', () => {
  test('each junction jump button focuses the design tab and scrolls to that junction position', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(
      createWorkbenchScenario({
        variant: 'gibson-3region',
        inlineSourceContext: true,
      })
    );
    await ensureAssemblyDrawerOpen(desktopPage);

    const expectedPositions = await desktopPage.evaluate((designId) => {
      const design = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.().designs[
        designId
      ];
      const homologyRegions = (design?.homologyRegions ?? []) as Array<{
        junctionIndex: number;
        junctionPosition: number;
      }>;
      return [...homologyRegions]
        .sort((left, right) => left.junctionIndex - right.junctionIndex)
        .map((homology) => homology.junctionPosition);
    }, DESIGN_ID);
    expect(expectedPositions.length).toBeGreaterThan(1);

    const buttons = desktopPage.getByTestId(/^assembly-workbench-junction-jump-/);
    await expect(buttons).toHaveCount(expectedPositions.length);

    await desktopPage.evaluate((designId) => {
      (window as unknown as DesktopTestWindow).__navScrollLog = [] as number[];
      (window as unknown as DesktopTestWindow).__navScrollSampler = window.setInterval(() => {
        const value = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.().designs[
          designId
        ]?.scrollToPosition;
        if (value != null) (window as unknown as DesktopTestWindow).__navScrollLog.push(value);
      }, 5);
    }, DESIGN_ID);

    try {
      for (let index = 0; index < expectedPositions.length; index++) {
        await desktopPage.evaluate(() => {
          (window as unknown as DesktopTestWindow).__navScrollLog = [];
        });
        await buttons.nth(index).click();
        await expect
          .poll(
            async () =>
              desktopPage.evaluate(
                () => (window as unknown as DesktopTestWindow).__navScrollLog as number[]
              ),
            {
              message: `junction ${index} should set the sequence viewer scroll target`,
            }
          )
          .toContain(expectedPositions[index]);

        const activeDesignTab = await desktopPage.evaluate((designId) => {
          const canvas = (window as unknown as DesktopTestWindow).__test?.getCanvasStore?.();
          const panels = (canvas?.panels ?? {}) as Record<
            string,
            {
              id: string;
              activeTabId: string;
              tabs: Array<{ id: string; type: string; entityId: string }>;
            }
          >;
          for (const panel of Object.values(panels)) {
            const activeTab = panel.tabs.find((tab) => tab.id === panel.activeTabId);
            if (activeTab?.type === 'design' && activeTab.entityId === designId) {
              return { panelId: panel.id, tabId: activeTab.id };
            }
          }
          return null;
        }, DESIGN_ID);
        expect(activeDesignTab).not.toBeNull();
      }
    } finally {
      await desktopPage.evaluate(() => {
        window.clearInterval((window as unknown as DesktopTestWindow).__navScrollSampler);
      });
    }
  });
});

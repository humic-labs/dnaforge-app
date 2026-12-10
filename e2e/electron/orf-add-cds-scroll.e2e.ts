// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';
import type { Page } from '@playwright/test';
import { wrapNucleotidePoints } from '../helpers/wrap-viewer';
import { openOrfContextMenuAtBp } from './helpers/orf-context-menu';
import {
  waitForAnimationWindow,
  waitForCanvasContent,
  waitForPaintFlush,
} from '../helpers/wait-for-settled';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type ViewportBridge = {
  getLastViewportCenterBp: () => number | null;
  getLastViewportRange: () => { start: number; end: number; wraps?: boolean } | null;
  scrollToBp: (bp: number) => void;
};

async function centerBp(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __test?: { workspaceViewer?: ViewportBridge } };
    return w.__test?.workspaceViewer?.getLastViewportCenterBp?.() ?? null;
  });
}

async function viewRange(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __test?: { workspaceViewer?: ViewportBridge } };
    return w.__test?.workspaceViewer?.getLastViewportRange?.() ?? null;
  });
}

test.describe('Add ORF as CDS — viewport stability', () => {
  for (const selectBasesFirst of [false, true]) {
    test(`does not scroll the viewport to the beginning of the ORF${selectBasesFirst ? ' with a visible selection' : ''}`, async ({
      page,
      workspace,
    }) => {
      const fileName = basename(workspace.gbFile);
      await page.evaluate(() => {
        try {
          (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
          localStorage.setItem('waypoint-orf-visible', 'true');
        } catch {}
      });
      await fileTreeItemByName(page, fileName).dblclick();
      await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
        timeout: 10000,
      });
      await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
      await waitForCanvasContent(page, { timeout: 10000 }).catch(() => waitForPaintFlush(page, 2));

      await page.evaluate(() => {
        const w = window as unknown as { __test?: { workspaceViewer?: ViewportBridge } };
        w.__test?.workspaceViewer?.scrollToBp?.(1700);
      });
      await expect
        .poll(
          async () => {
            const c = await centerBp(page);
            return c != null && Math.abs(c - 1700) < 250;
          },
          { timeout: 5000 }
        )
        .toBe(true);
      await waitForPaintFlush(page, 2);

      if (selectBasesFirst) {
        const [start, end] = await wrapNucleotidePoints(page, [1640, 1720]);
        const canvas = await page.getByTestId('sequence-canvas-interactive').boundingBox();
        if (!canvas) throw new Error('Missing Wrap canvas bounds');
        await page.mouse.move(canvas.x + start.x, canvas.y + start.y);
        await page.mouse.down();
        await page.mouse.move(canvas.x + end.x, canvas.y + end.y, { steps: 8 });
        await page.mouse.up();
        const selections = await page.evaluate(() => {
          const w = window as unknown as {
            __test?: { sequenceSelection?: Record<string, { getSelection: () => unknown }> };
          };
          return Object.values(w.__test?.sequenceSelection ?? {}).map((bridge) =>
            bridge.getSelection()
          );
        });
        expect(selections).toContainEqual(
          expect.objectContaining({ kind: 'range', start: 1639, end: 1719 })
        );
      }

      await openOrfContextMenuAtBp(page, 1700);

      const c1 = await centerBp(page);
      await page.click('text=/Add ORF as CDS/');
      await expect(
        page.getByTestId('annotation-add-form').getByTestId('edit-type-input')
      ).toHaveValue('CDS', { timeout: 5000 });
      await waitForAnimationWindow(page, { minFrames: 10, minDurationMs: 700 });
      const c2 = await centerBp(page);

      await page.getByTestId('add-cancel-button').click();
      await expect(page.getByTestId('annotation-add-form')).toBeHidden({ timeout: 5000 });
      await page.evaluate(() => {
        const w = window as unknown as { __test?: { workspaceViewer?: ViewportBridge } };
        w.__test?.workspaceViewer?.scrollToBp?.(1700);
      });
      await expect
        .poll(
          async () => {
            const c = await centerBp(page);
            return c != null && Math.abs(c - 1700) < 250;
          },
          { timeout: 5000 }
        )
        .toBe(true);
      await waitForPaintFlush(page, 2);

      await openOrfContextMenuAtBp(page, 1700);

      const c3 = await centerBp(page);
      await page.click('text=/Add ORF as CDS/');
      await expect(
        page.getByTestId('annotation-add-form').getByTestId('edit-type-input')
      ).toHaveValue('CDS', { timeout: 5000 });
      await waitForAnimationWindow(page, { minFrames: 10, minDurationMs: 700 });
      const c4 = await centerBp(page);
      const r4 = await viewRange(page);

      const firstDelta = c1 != null && c2 != null ? Math.abs(c2 - c1) : NaN;
      const secondDelta = c3 != null && c4 != null ? Math.abs(c4 - c3) : NaN;
      // eslint-disable-next-line no-console
      console.log(
        `[ORF-scroll] first-add(drawer opens): c1=${c1} c2=${c2} delta=${firstDelta} | ` +
          `second-add(drawer already open): c3=${c3} c4=${c4} delta=${secondDelta} range4=${JSON.stringify(r4)}`
      );

      expect(c1, 'center bp readable before first add').not.toBeNull();
      expect(c2, 'center bp readable after first add').not.toBeNull();
      expect(c3, 'center bp readable before second add').not.toBeNull();
      expect(c4, 'center bp readable after second add').not.toBeNull();
      expect(firstDelta, 'first add moved the viewport').toBeLessThan(20);
      expect(secondDelta, 'second add moved the viewport').toBeLessThan(20);
    });
  }
});

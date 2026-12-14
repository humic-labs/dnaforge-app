// @electron-lane linux
import { expect, test, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { basename } from 'path';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const largeFixtureTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'e2e-anno-autoscroll', fixture: 'linearReference' });
    await use(ws);
    ws.cleanup();
  },
});

largeFixtureTest.describe('Annotation drawer autoscroll', () => {
  largeFixtureTest(
    'retains an annotation draft when its row scrolls out of view',
    async ({ page, workspace }) => {
      await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible();
      await page.getByTestId('toolbar-auto-annotate').click();

      const scroller = page.getByTestId('annotation-list-scroll');
      const row = scroller.getByTestId('annotation-row-0');
      await row.getByRole('button', { name: 'Expand annotation editor' }).click();
      const name = scroller.getByTestId('edit-name-input');
      await name.fill('Retained annotation draft');

      await scroller.evaluate((list) => {
        list.scrollTop = list.scrollHeight;
      });
      await expect.poll(() => scroller.evaluate((list) => list.scrollTop)).toBeGreaterThan(500);
      await expect(row).not.toBeInViewport();
      await expect(scroller.getByTestId('annotation-row-1')).toHaveCount(0);

      await scroller.evaluate((list) => {
        list.scrollTop = 0;
      });
      await expect(row).toBeInViewport();
      await expect(name).toHaveValue('Retained annotation draft');
      await expect(scroller.getByTestId('edit-save-button')).toBeEnabled();
    }
  );

  largeFixtureTest(
    'right-click → Edit on a far-down annotation scrolls it into view, expanded',
    async ({ page, workspace }) => {
      const fileName = basename(workspace.gbFile);
      await fileTreeItemByName(page, fileName).dblclick();
      await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
        timeout: 15000,
      });
      const documentId = await page.evaluate(
        () => window.__test!.getLoadedSequences().activeDocumentId
      );
      expect(documentId).toBeTruthy();

      await page.waitForFunction(
        (path) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const t = (window as unknown as DesktopTestWindow).__test;
          const seq = t?.getSequenceStore?.().sequences?.[path];
          return (
            Boolean(seq?.annotations?.length) && typeof t?.editAnnotationFromViewer === 'function'
          );
        },
        documentId!,
        { timeout: 15000 }
      );

      const target = await page.evaluate((path) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const anns = (window as unknown as DesktopTestWindow).__test.getSequenceStore().sequences[
          path
        ].annotations as Array<{ name: string; start: number; end: number }>;
        let bestIdx = -1;
        for (let i = 0; i < anns.length; i++) {
          const a = anns[i];
          if (!a.name) continue;
          if (bestIdx === -1 || a.start > anns[bestIdx].start) bestIdx = i;
        }
        const a = anns[bestIdx];
        return {
          originalIndex: bestIdx,
          name: a.name,
          start: a.start,
          end: a.end,
          total: anns.length,
        };
      }, documentId!);

      expect(target.total, 'fixture must have many annotations').toBeGreaterThan(60);
      expect(target.originalIndex, 'a named far-down annotation must exist').toBeGreaterThanOrEqual(
        0
      );

      await page.evaluate(
        (t) =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (window as unknown as DesktopTestWindow).__test.editAnnotationFromViewer({
            name: t.name,
            start: t.start,
            end: t.end,
          }),
        target
      );

      const editForm = page.locator('[data-testid="annotation-edit-form"]');
      await expect(editForm).toBeVisible({ timeout: 5000 });
      await expect(page.locator('[data-testid="edit-name-input"]')).toHaveValue(target.name, {
        timeout: 5000,
      });

      const scroller = page.getByTestId('annotation-list-scroll');
      await expect
        .poll(async () => scroller.evaluate((el) => (el as HTMLElement).scrollTop), {
          timeout: 5000,
          message: 'annotation list must scroll down to the far-down edit target',
        })
        .toBeGreaterThan(0);

      const targetRow = page.getByTestId(`annotation-row-${target.originalIndex}`);
      await expect(targetRow).toBeVisible({ timeout: 5000 });
      const rowBox = await targetRow.boundingBox();
      const scrollerBox = await scroller.boundingBox();
      expect(rowBox, 'target row bounding box').not.toBeNull();
      expect(scrollerBox, 'scroller bounding box').not.toBeNull();
      if (rowBox && scrollerBox) {
        expect(rowBox.y).toBeGreaterThanOrEqual(scrollerBox.y - 2);
        expect(rowBox.y).toBeLessThanOrEqual(scrollerBox.y + scrollerBox.height);
      }
    }
  );
});

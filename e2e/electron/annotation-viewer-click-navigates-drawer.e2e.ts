// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForAnimationWindow } from '../helpers/wait-for-settled';

const largeFixtureTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'e2e-anno-viewer-click', fixture: 'linearReference' });
    await use(ws);
    ws.cleanup();
  },
});

largeFixtureTest.describe('Viewer annotation click navigates the drawer', () => {
  largeFixtureTest(
    'gates on drawer-open, then navigates to the clicked annotation',
    async ({ page, workspace }) => {
      const opened = await page.evaluate(
        async (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened?.documentId).toBeTruthy();
      const documentId = opened!.documentId;
      await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
        timeout: 15000,
      });
      await page.waitForFunction(
        (path) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const t = (window as unknown as DesktopTestWindow).__test;
          const seq = t?.getSequenceStore?.().sequences?.[path];
          return (
            Boolean(seq?.annotations?.length) &&
            typeof t?.activateAnnotationFromViewer === 'function' &&
            typeof t?.editAnnotationFromViewer === 'function'
          );
        },
        documentId,
        { timeout: 15000 }
      );

      const targets = await page.evaluate((path) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const anns = (window as unknown as DesktopTestWindow).__test.getSequenceStore().sequences[
          path
        ].annotations as Array<{
          name: string;
          start: number;
          end: number;
        }>;
        const first = anns.find((a) => a.name) ?? anns[0];
        let farIdx = -1;
        for (let i = 0; i < anns.length; i++) {
          if (!anns[i].name) continue;
          if (farIdx === -1 || anns[i].start > anns[farIdx].start) farIdx = i;
        }
        const far = anns[farIdx];
        return {
          first: { name: first.name, start: first.start, end: first.end },
          far: { name: far.name, start: far.start, end: far.end },
        };
      }, documentId);

      await page.evaluate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (a) => (window as unknown as DesktopTestWindow).__test.activateAnnotationFromViewer(a),
        targets.far
      );
      await waitForAnimationWindow(page, { minFrames: 4, minDurationMs: 300 });
      await expect(page.locator('[data-testid="annotation-edit-form"]')).toHaveCount(0);

      await page.evaluate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (a) => (window as unknown as DesktopTestWindow).__test.editAnnotationFromViewer(a),
        targets.first
      );
      await expect(page.locator('[data-testid="edit-name-input"]')).toHaveValue(
        targets.first.name,
        {
          timeout: 5000,
        }
      );

      await page.evaluate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (a) => (window as unknown as DesktopTestWindow).__test.activateAnnotationFromViewer(a),
        targets.far
      );

      await expect(page.locator('[data-testid="edit-name-input"]')).toHaveValue(targets.far.name, {
        timeout: 5000,
      });
      await expect
        .poll(
          async () =>
            page
              .getByTestId('annotation-list-scroll')
              .evaluate((el) => (el as HTMLElement).scrollTop),
          { timeout: 5000, message: 'list must scroll to the clicked far-down annotation' }
        )
        .toBeGreaterThan(0);
    }
  );
});

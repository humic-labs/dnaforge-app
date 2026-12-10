// @electron-lane linux
import { basename } from 'path';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  assertCanvasHasContentEventually,
  assertSamplesDiffer,
  sampleCanvasBand,
} from '../helpers/canvas-pixel-assertions';

const linearTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'e2e-ecoli', fixture: 'linearReference' });
    await use(ws);
    ws.cleanup();
  },
});

import {
  scrollWrapToPosition,
  wrapAnnotationTarget,
  wrapNucleotidePoints,
} from '../helpers/wrap-viewer';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function openFixtureFile(page: import('@playwright/test').Page, workspace: TestWorkspace) {
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );
}

test.describe('Wrap sequence viewer (Electron) — circular', () => {
  test('circular fixture renders content in Wrap', async ({ page, workspace }) => {
    await openFixtureFile(page, workspace);
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
        minNonBackground: 500,
      },
      { timeout: 15_000 }
    );
  });

  test('drag creates a range; feature click clears it through semantic state', async ({
    page,
    workspace,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
    });
    await openFixtureFile(page, workspace);
    const documentId = await page.evaluate(() => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      const panel = store.panels[store.focusedPanelId];
      return panel.tabs.find((tab: { id: string }) => tab.id === panel.activeTabId).entityId;
    });
    const selection = () =>
      page.evaluate(
        (id) =>
          (window as unknown as DesktopTestWindow).__test.workspaceSelection?.[id]?.selection ??
          null,
        documentId
      );
    await scrollWrapToPosition(page, 450);
    const [from, to] = await wrapNucleotidePoints(page, [460, 490]);
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await canvas.dragTo(canvas, { sourcePosition: from, targetPosition: to });
    await expect
      .poll(selection)
      .toMatchObject({ kind: 'range', start: expect.any(Number), end: expect.any(Number) });
    const range = await selection();
    expect(range.end).toBeGreaterThan(range.start);

    const target = await wrapAnnotationTarget(page);
    await page.mouse.click(target.clientX, target.clientY);
    await expect.poll(selection).toEqual({ kind: 'none' });

    const layoutVersion = await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
          .layoutVersion
    );
    expect(layoutVersion).toEqual(expect.any(Number));
    await page.setViewportSize({ width: 1120, height: 768 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
              .layoutVersion
        )
      )
      .toBeGreaterThan(layoutVersion);
    await scrollWrapToPosition(
      page,
      Math.floor((target.annotation.start + target.annotation.end) / 2)
    );
    const updatedTarget = await wrapAnnotationTarget(page, target.annotation);
    await page.mouse.dblclick(updatedTarget.clientX, updatedTarget.clientY);
    await expect.poll(selection).toMatchObject({
      kind: 'range',
      start: target.annotation.start - 1,
      end: target.annotation.end - 1,
    });
  });
});

linearTest.describe('Wrap sequence viewer (Electron) — linear', () => {
  linearTest('linear fixture renders content in Wrap', async ({ page, workspace }) => {
    linearTest.skip(
      process.platform === 'linux',
      'E2E-3380: on the Linux runner the first Wrap frame of the linear fixture samples 0 painted pixels for 15 s; after scrolling it paints (next test). Passes on macOS.'
    );
    await openFixtureFile(page, workspace);
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
        minNonBackground: 500,
      },
      { timeout: 15_000 }
    );
  });

  linearTest(
    'scroll produces new content rather than a stale frame',
    async ({ page, workspace }) => {
      await openFixtureFile(page, workspace);
      await scrollWrapToPosition(page, 1000);
      const before = await sampleCanvasBand(page, 'sequence-viewer-container', {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      });
      await page.getByTestId('sequence-scroll-container').evaluate((element) => {
        element.scrollTop += 2000;
        element.dispatchEvent(new Event('scroll'));
      });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
                .centerBp
          )
        )
        .toBeGreaterThan(1500);
      const after = await sampleCanvasBand(page, 'sequence-viewer-container', {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      });
      expect(after.nonBackground).toBeGreaterThan(500);
      assertSamplesDiffer(before, after);
    }
  );
});

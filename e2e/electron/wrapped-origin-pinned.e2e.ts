// @electron-lane linux
import { resolve } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import type { TestWorkspace } from './fixtures/git-workspace';
import {
  createSequenceSourceWorkspace,
  mountWorkspaceSequence,
} from './helpers/openable-workspace-sequence';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ regionWorkspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  regionWorkspace: async ({}, use) => {
    const workspace = createSequenceSourceWorkspace(
      resolve(__dirname, '../../test-fixtures/sequences/linear/ecoli-mg1655-region.gb'),
      'wrapped-origin-region'
    );
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('linear Wrap keeps base one at the top-left through button and slider zoom', async ({
  page,
  regionWorkspace,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(
    () => typeof (window as unknown as DesktopTestWindow).__test?.openSequenceTab === 'function'
  );
  await page.evaluate(
    (path) => (window as unknown as DesktopTestWindow).__test.openSequenceTab(path),
    await mountWorkspaceSequence(page, regionWorkspace.dir, regionWorkspace.gbFile)
  );
  const viewport = page.getByTestId('sequence-scroll-container');
  const canvas = page.getByTestId('sequence-canvas-main');
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await expect(canvas).toHaveAttribute('data-renderer', 'webgl2');
  await slider.press('End');
  const state = () =>
    page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const first = geometry.rows.find((row: any) => row.lineIndex === 0);
      const anchor = w.__sequenceViewerDiagnostics.viewportAnchor();
      return {
        topBp: geometry.summary.topBp,
        firstStart: first?.startPos,
        firstX: first?.xOffset ?? 0,
        firstY: first?.y,
        expectedY: geometry.summary.rowYOffsets[0],
        acknowledged: anchor.ackMatchesDisplayedLayout,
        pending: anchor.presentationPending,
        zoom: Number(
          (document.querySelector('[data-testid="sequence-pane-zoom-slider"]') as HTMLInputElement)
            .value
        ),
      };
    });
  const anchored = async () => {
    await viewport.evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(async () => {
        const current = await state();
        return {
          topBp: current.topBp,
          firstStart: current.firstStart,
          firstX: current.firstX,
          atTop: current.firstY === current.expectedY,
          acknowledged: current.acknowledged,
          pending: current.pending,
        };
      })
      .toEqual({
        topBp: 0,
        firstStart: 0,
        firstX: 0,
        atTop: true,
        acknowledged: true,
        pending: false,
      });
  };
  await anchored();
  await info.attach('initial-maximum-zoom', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const before = await state();
  await slider.locator('xpath=..').getByTestId('toolbar-zoom-out').click();
  await expect.poll(async () => (await state()).zoom).toBeLessThan(before.zoom);
  await anchored();
  const afterZoomOut = await state();
  await info.attach('button-zoomed-out', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await slider.press('Home');
  await anchored();
  await slider.press('End');
  await anchored();
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  await info.attach('restored-maximum-zoom', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await info.attach('wrapped-origin-geometry', {
    body: JSON.stringify({ before, afterZoomOut, afterSlider: await state(), errors }, null, 2),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});

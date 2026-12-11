// @electron-lane macos-gpu
import type { Page, TestInfo } from '@playwright/test';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  sequenceFixtureTreeItem,
  waitForPackagedSequence,
} from './helpers/workspace-file-tree-readiness';
import { measureAnnotationRings, type GenomeCircle } from './helpers/annotation-ring-pixels';

const test = base.extend({
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ fixture: 'mg1655Complete' });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

async function verifyRings(page: Page, info: TestInfo, name: string) {
  const canvas = page.locator('[data-testid="sequence-minimap"] canvas');
  const circle = await canvas.evaluate((element) => {
    const w = window as unknown as {
      __webglRenderer: { getCurrentPathMapper(): { arcCircle(): GenomeCircle | null } };
      __webglState: { width: number; height: number };
    };
    const circle = w.__webglRenderer.getCurrentPathMapper().arcCircle();
    if (!circle) throw new Error('Expected the circular genome ruler');
    const box = element.getBoundingClientRect();
    if (
      Math.abs(w.__webglState.width - box.width) > 2 ||
      Math.abs(w.__webglState.height - box.height) > 2
    )
      throw new Error('Canvas and genome camera dimensions disagree');
    return circle;
  });
  const png = await canvas.screenshot({ scale: 'css' });
  const result = await measureAnnotationRings(
    png,
    circle,
    await canvas.evaluate((el) => el.getBoundingClientRect().width)
  );
  await info.attach(name, { body: png, contentType: 'image/png' });
  await info.attach(name + '-geometry', {
    body: JSON.stringify(result),
    contentType: 'application/json',
  });
  expect(result.minimumRulerSectorPixels, 'visible genome ruler in every sector').toBeGreaterThan(
    4
  );
  expect(result.minimumSectorPixels, 'annotation ink around all 16 sectors').toBeGreaterThan(30);
  expect(result.minimumInnerRadius, 'annotations outside the genome ruler').toBeGreaterThan(
    circle.radius - 6
  );
  expect(result.maximumOuterRadius, 'annotation ink within the outermost track').toBeLessThan(
    circle.radius + 165
  );
  expect(
    result.radialSpread,
    'difference between annotation radii around the ruler, in pixels'
  ).toBeLessThan(18);
}

for (const density of [1, 2]) {
  test.describe('MG1655 circular overview at display scale ' + density, () => {
    test.use({ deviceScaleFactor: density });
    test('keeps annotation pixels on the genome through pane resizing and zoom return', async ({
      page,
      workspace,
      electronApp,
    }, info) => {
      test.setTimeout(150_000);
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(1800, 1100)
      );
      await page.evaluate(() => {
        window.__webglExposeForTests = true;
      });
      await waitForPackagedSequence(workspace.dir, workspace.gbFile);
      await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
      const layout = page.getByTestId('sequence-map-surface-layout');
      await expect(layout).toBeVisible();
      for (let i = 0; i < 3 && (await layout.getAttribute('data-map-placement')) !== 'right'; i++)
        await page.getByTestId('sequence-map-placement-horizontal').click();
      await expect(layout).toHaveAttribute('data-map-placement', 'right');
      const canvas = page.locator('[data-testid="sequence-minimap"] canvas');
      await expect(canvas).toBeVisible();
      await page.waitForFunction(
        () => window.__webglReady && window.__webglGenome?.length === 4_641_652
      );
      const setZoom = async (zoom: number) => {
        await page.evaluate((z) => {
          window.__webglSetMorph?.(1);
          window.__webglSetZoom?.(z);
          window.__webglRenderNowForTests?.();
        }, zoom);
        await page.waitForFunction(
          (z) => Math.abs((window.__webglState?.zoom ?? 0) - z) < 0.01,
          zoom
        );
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done()))
            )
        );
      };
      await setZoom(1);
      await verifyRings(page, info, 'initial');
      const handle = await page.getByTestId('sequence-map-side-resize-handle').boundingBox();
      if (!handle) throw new Error('Missing pane divider');
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      for (const [from, to] of [
        [x, x - 160],
        [x - 160, x + 60],
      ]) {
        await page.mouse.move(from, y);
        await page.mouse.down();
        await page.mouse.move(to, y, { steps: 8 });
        await page.mouse.up();
        await verifyRings(page, info, 'resize-' + to);
      }
      expect(
        await canvas.evaluate(
          (el: HTMLCanvasElement) => el.width / devicePixelRatio - el.getBoundingClientRect().width
        ),
        'exercise a clipped backing wider than the visible map'
      ).toBeGreaterThan(40);
      await setZoom(1.35);
      await verifyRings(page, info, 'zoom-in');
      await setZoom(1);
      await verifyRings(page, info, 'return');
    });
  });
}

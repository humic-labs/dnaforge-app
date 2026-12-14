// @electron-lane linux
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName, type Page } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function enterSplitView(page: Page): Promise<void> {
  const horizontal = page.locator('[data-testid="sequence-map-placement-horizontal"]');
  const vertical = page.locator('[data-testid="sequence-map-placement-vertical"]');
  if (
    (await horizontal.getAttribute('data-active')) !== 'true' &&
    (await vertical.getAttribute('data-active')) !== 'true'
  ) {
    await vertical.click();
  }
  await expect
    .poll(
      async () =>
        (await horizontal.getAttribute('data-active')) === 'true' ||
        (await vertical.getAttribute('data-active')) === 'true'
    )
    .toBe(true);
}

async function selectMapPlacement(
  page: Page,
  placement: 'left' | 'right' | 'top' | 'bottom'
): Promise<void> {
  const axis = placement === 'left' || placement === 'right' ? 'horizontal' : 'vertical';
  const button = page.locator(`[data-testid="sequence-map-placement-${axis}"]`);
  const placementReady = () =>
    page.evaluate(
      ({ axis: wantedAxis, placement: wantedPlacement }) => {
        const control = document.querySelector(
          `[data-testid="sequence-map-placement-${wantedAxis}"]`
        );
        const icon = control?.querySelector('svg[data-sidebar-view-icon]');
        return (
          control?.getAttribute('data-active') === 'true' &&
          icon?.getAttribute('data-sidebar-view-icon') === `placement-${wantedPlacement}`
        );
      },
      { axis, placement }
    );
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await placementReady()) return;
    await button.click();
    const arrived = await page
      .waitForFunction(
        ({ axis: wantedAxis, placement: wantedPlacement }) => {
          const control = document.querySelector(
            `[data-testid="sequence-map-placement-${wantedAxis}"]`
          );
          const icon = control?.querySelector('svg[data-sidebar-view-icon]');
          return (
            control?.getAttribute('data-active') === 'true' &&
            icon?.getAttribute('data-sidebar-view-icon') === `placement-${wantedPlacement}`
          );
        },
        { axis, placement },
        { timeout: 3_000 }
      )
      .then(
        () => true,
        () => false
      );
    if (arrived) return;
  }
  throw new Error(`could not drive split placement to ${placement}`);
}

async function surfacePaneMetrics(page: Page): Promise<{
  sequenceWidth: number;
  mapWidth: number;
  mapCanvasWidth: number;
}> {
  return page.evaluate(() => {
    const sequence = document.querySelector<HTMLElement>(
      '[data-testid="sequence-viewer-container"]'
    );
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const mapCanvas = map?.querySelector<HTMLCanvasElement>('canvas');
    return {
      sequenceWidth: sequence?.getBoundingClientRect().width ?? -1,
      mapWidth: map?.getBoundingClientRect().width ?? -1,
      mapCanvasWidth: mapCanvas?.clientWidth ?? -1,
    };
  });
}

async function cameraZoom(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number((window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom())
  );
}

async function dragHandle(
  page: Page,
  testId: string,
  deltaX: number,
  deltaY: number
): Promise<void> {
  const box = await page.locator(`[data-testid="${testId}"]`).boundingBox();
  expect(box, `${testId} must be measurable`).not.toBeNull();
  const startX = box!.x + box!.width / 2;
  const startY = box!.y + box!.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  try {
    await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 8 });
  } finally {
    await page.mouse.up();
  }
}

test('side-by-side map resize keeps the WebGL camera zoom', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);

  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="sequence-wrap-mode"]')).toBeVisible({
    timeout: 10_000,
  });

  await enterSplitView(page);
  await selectMapPlacement(page, 'right');
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(async () =>
      page.locator('[data-testid="sequence-map-surface-layout"]').evaluate((element) => ({
        orientation: (element as HTMLElement).dataset.layoutOrientation ?? null,
        placement: (element as HTMLElement).dataset.mapPlacement ?? null,
      }))
    )
    .toEqual({ orientation: 'horizontal', placement: 'right' });
  await expect(
    page.locator('[data-testid="sequence-viewer-container"] canvas').first()
  ).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator('[data-testid="sequence-minimap"] canvas').first()).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator('[data-testid="sequence-map-side-resize-handle"]')).toBeVisible();
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect
    .poll(async () =>
      page.locator('[data-testid="sequence-minimap"]').evaluate((element) => {
        const map = element as HTMLElement;
        const geometryHeight = Number(map.dataset.webglGeometryHeight ?? Number.NaN);
        return {
          renderPaneHeight: map.getBoundingClientRect().height > 300,
          geometryResolved: Number.isFinite(geometryHeight) && geometryHeight >= 180,
        };
      })
    )
    .toEqual({ renderPaneHeight: true, geometryResolved: true });
  await expect
    .poll(async () => {
      const sizing = await surfacePaneMetrics(page);
      const totalWidth = sizing.sequenceWidth + sizing.mapWidth;
      return totalWidth > 0 ? Math.abs(sizing.mapWidth / totalWidth - 0.5) : 1;
    })
    .toBeLessThan(0.12);

  const splitZoomBounds = (await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoomBounds()
  )) as { min: number; max: number };
  const splitZoom = splitZoomBounds.max * 0.4;
  expect(splitZoom).toBeGreaterThan(splitZoomBounds.min);
  await page.evaluate((zoom) => {
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(zoom);
  }, splitZoom);
  await expect.poll(() => cameraZoom(page)).toBeCloseTo(splitZoom, 2);
  const zoomBeforeResize = await cameraZoom(page);
  const beforeDrag = await surfacePaneMetrics(page);
  await test.info().attach('before-side-resize', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await dragHandle(page, 'sequence-map-side-resize-handle', -140, 0);
  await expect
    .poll(async () => {
      const after = await surfacePaneMetrics(page);
      return {
        mapGrew: after.mapWidth > beforeDrag.mapWidth + 70,
        sequenceShrank: after.sequenceWidth < beforeDrag.sequenceWidth - 70,
        canvasTracksPane: Math.abs(after.mapCanvasWidth - after.mapWidth) <= 4,
      };
    })
    .toEqual({ mapGrew: true, sequenceShrank: true, canvasTracksPane: true });

  const afterDrag = await surfacePaneMetrics(page);
  const zoomAfterResize = await cameraZoom(page);
  await test.info().attach('after-side-resize', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('zoom-readback', {
    body: JSON.stringify({ zoomBeforeResize, zoomAfterResize, beforeDrag, afterDrag }),
    contentType: 'application/json',
  });
  await expect.poll(() => cameraZoom(page)).toBeCloseTo(zoomBeforeResize, 1);
});

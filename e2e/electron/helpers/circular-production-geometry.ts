import { expect, type Page } from '@playwright/test';
import {
  clampSideMapPaneWidth,
  usableSideSplitWidth,
} from '../../../apps/desktop/src/features/sequence/components/side-map-pane-width';

async function readMapViewport(page: Page) {
  const canvas = await page.locator('[data-testid="sequence-minimap"] canvas').boundingBox();
  if (!canvas) throw new Error('Circular map canvas is unavailable');
  const pane = await page.getByTestId('sequence-minimap').boundingBox();
  if (!pane) throw new Error('Circular map pane is unavailable');
  const layout = await page.getByTestId('sequence-map-surface-layout').boundingBox();
  if (!layout) throw new Error('The actual side-by-side layout is unavailable');
  const state = await page.evaluate(() => {
    const w = window as unknown as { __webglState: { width: number; height: number } };
    return { width: w.__webglState.width, height: w.__webglState.height };
  });
  return { canvas, pane, layoutWidth: layout.width, state };
}

export async function exerciseCircularResizeTransitions(page: Page) {
  const handle = page.getByTestId('sequence-map-side-resize-handle');
  const initial = await handle.boundingBox();
  if (!initial) throw new Error('Side-by-side map resize handle is unavailable');
  const before = await readMapViewport(page);
  const ratio = before.state.width / before.canvas.width;
  const results = [];
  let resized = false;
  for (const offset of [-80, 80, 0]) {
    await setMapZoomPercent(page, 0.3);
    const bounds = await handle.boundingBox();
    if (!bounds) throw new Error('Side-by-side map resize handle disappeared');
    const previous = await readMapViewport(page);
    const targetX = initial.x + initial.width / 2 + offset;
    const deltaX = targetX - (bounds.x + bounds.width / 2);
    const requestedWidth = previous.pane.width + (previous.pane.x < bounds.x ? deltaX : -deltaX);
    const expectedWidth = clampSideMapPaneWidth(
      requestedWidth,
      usableSideSplitWidth(previous.layoutWidth, true)
    );
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetX, bounds.y + bounds.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await expect
      .poll(async () => Math.abs((await readMapViewport(page)).pane.width - expectedWidth))
      .toBeLessThanOrEqual(1);
    await setMapZoomPercent(page, 3);
    await page.evaluate(() => {
      const w = window as unknown as {
        __webglState: Record<string, unknown>;
        __webglRenderer: { setViewCenterBp(bp: number, state: Record<string, unknown>): void };
        __webglFireCameraChange(reason: string): void;
        __webglRequestRender(): void;
        __webglRenderNowForTests(): void;
      };
      w.__webglRenderer.setViewCenterBp(36800, w.__webglState);
      w.__webglFireCameraChange('zoom');
      w.__webglRequestRender();
      w.__webglRenderNowForTests();
    });
    await assertClippedIstA(page);
    const sample = await readMapViewport(page);
    expect(Math.abs(sample.state.width / sample.canvas.width - ratio)).toBeLessThan(0.02);
    resized ||= Math.abs(sample.pane.width - previous.pane.width) > 1;
    results.push({ offset, requestedWidth, expectedWidth, ...sample });
  }
  expect(resized).toBe(true);
  return results;
}

export async function setMapZoomPercent(page: Page, target: number): Promise<void> {
  const slider = page.getByTestId('map-pane-zoom-slider');
  const bounds = await slider.boundingBox();
  if (!bounds) throw new Error('Map zoom slider is unavailable');
  let lower = 0;
  let upper = 1;
  let displayedPercent = 0;
  for (let attempt = 0; attempt < 12; attempt++) {
    const value = (lower + upper) / 2;
    await slider.click({ position: { x: bounds.width / 2, y: (1 - value) * bounds.height } });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    displayedPercent = Number.parseFloat(
      await page.getByTestId('map-pane-zoom-display').innerText()
    );
    if (Math.abs(displayedPercent - target) <= Math.min(0.05, target / 10)) break;
    if (displayedPercent < target) lower = value;
    else upper = value;
  }
  expect(Math.abs(displayedPercent - target)).toBeLessThanOrEqual(Math.min(0.05, target / 10));
}

export async function assertClippedIstA(page: Page): Promise<void> {
  const clipping = await page.evaluate(() => {
    const w = window as unknown as {
      __webglGenome: {
        features: Array<{
          id: number;
          type: string;
          displayName: string;
          start: number;
          end: number;
        }>;
      };
      __webglState: Record<string, unknown>;
      __webglRenderer: {
        render(state: Record<string, unknown>): void;
        annotationOverlay: {
          getFeatureRenderOffset(feature: unknown): number;
          getDebugSnapshot(): {
            interactionContours: Array<{ featureId: number; points: number[] }>;
          };
        };
        getCurrentPathMapper(): {
          featurePolygonAt(
            start: number,
            end: number,
            offset: number,
            halfHeight: number
          ): number[];
        };
      };
    };
    const feature = w.__webglGenome.features.find(
      (feature) => feature.type === 'gene' && feature.displayName === 'istA'
    );
    if (!feature) throw new Error('The actual clipped istA gene is missing');
    const offset = w.__webglRenderer.annotationOverlay.getFeatureRenderOffset(feature);
    const ribbon = w.__webglRenderer
      .getCurrentPathMapper()
      .featurePolygonAt(feature.start, feature.end, offset, 7);
    w.__webglState.hoveredId = feature.id;
    w.__webglRenderer.render(w.__webglState);
    const contours = w.__webglRenderer.annotationOverlay
      .getDebugSnapshot()
      .interactionContours.filter((contour) => contour.featureId === feature.id);
    return { ribbon, contours };
  });
  expect(clipping.contours.length).toBeGreaterThan(0);
  const ribbonXs = clipping.ribbon.filter((_, index) => index % 2 === 0);
  const ribbonYs = clipping.ribbon.filter((_, index) => index % 2 === 1);
  for (const contour of clipping.contours) {
    for (let index = 0; index < contour.points.length; index += 2) {
      expect(contour.points[index]).toBeGreaterThanOrEqual(Math.min(...ribbonXs) - 1);
      expect(contour.points[index]).toBeLessThanOrEqual(Math.max(...ribbonXs) + 1);
      expect(contour.points[index + 1]).toBeGreaterThanOrEqual(Math.min(...ribbonYs) - 1);
      expect(contour.points[index + 1]).toBeLessThanOrEqual(Math.max(...ribbonYs) + 1);
    }
  }
}

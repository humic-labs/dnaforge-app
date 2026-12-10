// @electron-lane linux
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { injectReadyAssembly } from './helpers/ready-assembly';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

interface RenderedShape {
  width: number;
  geometryHeight: number;
  morph: number;
  frameMorph: number;
  frameCount: number;
  dims: { width: number; height: number; radius: number; straightLength: number };
}

async function renderedShape(page: Page, designName: string): Promise<RenderedShape | null> {
  return page.evaluate((name) => {
    const instance = (window as unknown as DesktopTestWindow)
      .__webglStateSnapshot?.()
      ?.instances?.filter(
        (candidate: any) =>
          candidate.visible && candidate.container?.connected && candidate.genome?.name === name
      )
      ?.sort((a: any, b: any) => b.frameCount - a.frameCount)[0];
    const topology = instance?.renderer?.rendererDebug?.frameContract?.topology;
    if (!instance || !topology?.dims) return null;
    return {
      width: instance.state.width,
      geometryHeight: instance.state.geometryHeight,
      morph: instance.state.morph,
      frameMorph: topology.morph,
      frameCount: instance.frameCount,
      dims: topology.dims,
    };
  }, designName);
}

async function dragCircularity(
  panel: Locator,
  page: Page,
  designName: string,
  value: number
): Promise<RenderedShape> {
  const slider = panel.getByTestId('sequence-map-topology-slider');
  const rail = await slider.boundingBox();
  const thumb = await panel.getByTestId('sequence-map-topology-thumb').boundingBox();
  expect(rail).not.toBeNull();
  expect(thumb).not.toBeNull();
  await page.mouse.move(thumb!.x + thumb!.width / 2, thumb!.y + thumb!.height / 2);
  await page.mouse.down();
  await page.mouse.move(rail!.x + rail!.width / 2, rail!.y + (rail!.height * value) / 100, {
    steps: 3,
  });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
    .toBeCloseTo(value, 1);
  const expectedMorph = value < 25 ? 1 - value / 25 : 0;
  await expect
    .poll(async () => {
      const shape = await renderedShape(page, designName);
      return shape ? Math.abs(shape.frameMorph - expectedMorph) : 1;
    })
    .toBeLessThan(0.001);
  return (await renderedShape(page, designName))!;
}

test('assembly map stays continuous across circularity with side-by-side sequence and open drawer', async ({
  page,
  workspace,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.evaluate(() => window.__test!.closeAllTabs());
  await expect(page.getByTestId('sequence-minimap')).toHaveCount(0);
  const design = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcr', workspace.dir);
  const panel = page.locator(`[data-panel-content="${design.panelId}"]`);
  const drawerToggle = panel.getByTestId('assembly-drawer-toggle');
  if ((await drawerToggle.getAttribute('aria-pressed')) !== 'true') await drawerToggle.click();
  await expect(panel.getByTestId('design-drawer')).toBeVisible();
  await panel.getByTestId('sequence-map-placement-horizontal').click();
  await expect(panel.getByTestId('sequence-map-placement-horizontal')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(panel.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect(panel.getByTestId('sequence-minimap')).toBeVisible();
  const samples: RenderedShape[] = [];
  for (const value of [24.8, 25.2, 24.8, 25.2]) {
    samples.push(await dragCircularity(panel, page, design.name, value));
  }
  await testInfo.attach('circularity-boundary-frames', {
    body: JSON.stringify(samples, null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach('assembly-map-after-boundary-crossing', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  for (const shape of samples) {
    expect(shape.width).toBeLessThan(shape.geometryHeight);
    expect(shape.dims.radius).toBeGreaterThan(0);
    expect(shape.dims.width).toBeCloseTo(2 * shape.dims.radius + shape.dims.straightLength, 3);
    expect(shape.dims.width).toBeLessThanOrEqual(shape.width + 1);
  }
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1].dims;
    const current = samples[index].dims;
    expect(Math.abs(current.width - previous.width)).toBeLessThan(8);
    expect(Math.abs(current.height - previous.height)).toBeLessThan(8);
    expect(Math.abs(current.radius - previous.radius)).toBeLessThan(4);
  }
  await assertCanvasHasContent(page, 'sequence-minimap', {
    canvasSelector: '[data-testid="webgl-render-host"] canvas',
    minNonBackground: 100,
  });
  expect(errors).toEqual([]);
});

// @electron-lane linux
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName, type Page } from './electron-fixtures';
import { sampleCanvasBand } from '../helpers/canvas-pixel-assertions';
import { webglMapZoomToSliderValue } from '../../apps/desktop/src/features/sequence/components/SequenceMapPaneControls';

async function readRuler(page: Page) {
  return page.evaluate(() => {
    type Instruction = {
      action: string;
      data: {
        style: { width: number };
        path: { instructions: Array<{ action: string; data: number[] }> };
      };
    };
    const w = window as unknown as {
      __webglState: { viewOffset: number; zoom: number; morph: number };
      __webglGenome: { length: number };
      __webglRenderer: {
        rulerLabelsMeta?: Array<{ text: string }>;
        rulerGraphics: { context: { instructions: Instruction[] } };
        getRendererDebugSnapshot(): {
          ruler?: { window: { step: number; windowBp: number } };
        };
      };
    };
    const renderer = w.__webglRenderer;
    const instructions = renderer.rulerGraphics.context.instructions;
    const ticks = instructions
      .filter((item) => item.action === 'stroke' && item.data.style.width === 1)
      .flatMap((item) => item.data.path.instructions)
      .filter((item) => item.action === 'moveTo');
    const baseline = instructions.find((item) => item.action === 'stroke');
    const rect = instructions
      .filter((item) => item.action === 'fill')
      .flatMap((item) => item.data.path.instructions)
      .find((item) => item.action === 'rect');
    return {
      offset: w.__webglState.viewOffset,
      zoom: w.__webglState.zoom,
      morph: w.__webglState.morph,
      length: w.__webglGenome.length,
      labels: renderer.rulerLabelsMeta?.map((label) => label.text).sort() ?? [],
      tickCount: ticks.length,
      baselineWidth: baseline?.data.style.width ?? rect?.data[3] ?? null,
      window: renderer.getRendererDebugSnapshot().ruler?.window ?? null,
    };
  });
}

const ROTATION_STEP = 1 / 64;

async function rotateMap(page: Page, viewOffset: number) {
  await page.evaluate((offset) => {
    const w = window as unknown as {
      __webglSetViewOffset(viewOffset: number): void;
      __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
      __webglRequestRender(): void;
      __webglRenderNowForTests(): void;
    };
    w.__webglSetViewOffset(offset);
    w.__webglFireCameraChange?.('scroll');
    w.__webglRequestRender();
    w.__webglRenderNowForTests();
  }, viewOffset);
}

test('circular ruler ticks and labels stay fixed as the circular map rotates', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 700, height: 400 });
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests: boolean }).__webglExposeForTests = true;
  });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('sequence-renderer-visibility-map').click();
  await page.locator('.sequence-map-topology-marker[data-marker="circular"]').click();
  await expect(page.getByTestId('sequence-minimap-shape-control')).toHaveAttribute(
    'data-topology-stop',
    'circular'
  );
  const zoom = page.getByTestId('map-pane-zoom-slider');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __webglReady?: boolean }).__webglReady))
    .toBe(true);
  await expect.poll(async () => (await readRuler(page)).morph).toBeGreaterThan(0.99);
  const bounds = await page.evaluate(() =>
    (
      window as unknown as {
        __test: {
          workspaceViewer: { getWebglCameraZoomBounds(): { min: number; max: number } };
        };
      }
    ).__test.workspaceViewer.getWebglCameraZoomBounds()
  );
  const slider = await zoom.boundingBox();
  expect(slider).not.toBeNull();
  const value = webglMapZoomToSliderValue(1, bounds);
  await page.mouse.click(slider!.x + slider!.width / 2, slider!.y + (1 - value) * slider!.height);
  await expect.poll(async () => (await readRuler(page)).zoom).toBeGreaterThan(0.8);
  await expect.poll(async () => (await readRuler(page)).zoom).toBeLessThan(1.2);
  const initial = await readRuler(page);
  expect(initial.window?.windowBp).toBeGreaterThanOrEqual(initial.length * 0.999);
  expect(initial.labels.length).toBeGreaterThan(3);
  expect(initial.tickCount).toBe(initial.labels.length);
  expect(initial.baselineWidth).toBe(2);
  await test.info().attach('before-rotation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  const frames = [initial];
  let travel = 0;
  for (let phase = 0; phase < 80; phase += 1) {
    const previous = frames.at(-1)!;
    await rotateMap(page, previous.offset + ROTATION_STEP);
    await expect.poll(async () => (await readRuler(page)).offset).not.toBe(previous.offset);
    const frame = await readRuler(page);
    travel += (((frame.offset - previous.offset) % 1) + 1) % 1;
    frames.push(frame);
    expect(frame.zoom).toBe(initial.zoom);
    expect(frame.window?.step).toBe(initial.window?.step);
    expect(frame.labels, `rotation phase ${phase}`).toEqual(initial.labels);
    expect(frame.tickCount, `tick count at phase ${phase}`).toBe(initial.tickCount);
  }
  expect(travel).toBeGreaterThan(1);
  const pixels = await sampleCanvasBand(page, 'sequence-minimap');
  expect(pixels.nonBackground).toBeGreaterThan(100);
  await test.info().attach('rotation-frames', {
    body: Buffer.from(JSON.stringify(frames, null, 2)),
    contentType: 'application/json',
  });
  await test.info().attach('after-rotation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await page.locator('.sequence-map-topology-marker[data-marker="linear"]').click();
  await expect(page.getByTestId('sequence-minimap')).toHaveAttribute('data-map-shape', 'linear');
  await expect.poll(async () => (await readRuler(page)).baselineWidth).toBe(1.5);
  await expect(page.getByTestId('sequence-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

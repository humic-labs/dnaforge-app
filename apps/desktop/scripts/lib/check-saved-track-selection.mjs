import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import sharp from 'sharp';
import { SANGER_FIXTURE_GAP_COLUMN } from './sanger-alignment-fixture.mjs';

export async function checkSavedTrackSwitch(page, name, readCount) {
  const drawer = page.getByTestId('sequence-saved-track-views').filter({ visible: true });
  const viewer = page.getByTestId('shared-sequence-read-viewer').filter({ visible: true });
  const canvas = viewer.locator('canvas[data-sequence-wheel-zoom-target]');
  await expect(canvas).toBeVisible();
  const frames = await canvas.evaluateHandle((original) => {
    const panel = [...document.querySelectorAll('[data-testid="sequence-saved-track-views"]')].find(
      (node) => node.getBoundingClientRect().width > 0
    );
    let interrupted = false;
    const host = original.closest('[data-testid="shared-sequence-read-viewer"]');
    const readHeights = () =>
      [...host.querySelectorAll('[data-testid^="track-gutter-row-alignment-query-"]')].map(
        (row) => row.getBoundingClientRect().height
      );
    const expectedHeight = readHeights()[0];
    const incompleteTraceFrames = [];
    const cameras = [];
    const recordCamera = () => {
      const map = window.__webglRendererByProduct?.indexed?.getCurrentPathMapper();
      if (!map) return;
      const camera = [map.bpCenterX(0), map.pixelsPerBp];
      if (!cameras.length || camera.some((value, i) => value !== cameras.at(-1)[i]))
        cameras.push(camera);
    };
    let frame;
    const observe = () => {
      interrupted ||=
        !original.getBoundingClientRect().width || !panel?.getBoundingClientRect().width;
      recordCamera();
      const heights = readHeights();
      if (!heights.length || heights.some((height) => height !== expectedHeight))
        incompleteTraceFrames.push(heights);
      frame = requestAnimationFrame(observe);
    };
    observe();
    return {
      stop() {
        cancelAnimationFrame(frame);
        recordCamera();
        return { interrupted, incompleteTraceFrames, cameras };
      },
    };
  });
  let observation;
  try {
    await drawer.getByText(name, { exact: true }).click();
    await expect(drawer.locator('[aria-current=true]')).toContainText(name);
    await expect(viewer.locator('[data-testid^="track-gutter-row-alignment-query-"]')).toHaveCount(
      readCount
    );
    await expect(drawer.locator('[aria-current=true]')).not.toContainText('Opening…');
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
  } finally {
    observation = await frames.evaluate((capture) => capture.stop());
    await frames.dispose();
  }
  assert.equal(
    observation.interrupted,
    false,
    'Switching layouts for one reference must keep its canvas and sidebar visible.'
  );
  const { cameras } = observation;
  assert.ok(cameras.length, 'Expected a camera for the visible reference.');
  const endpoints = [cameras[0], cameras.at(-1)];
  for (const [x, scale] of cameras) {
    assert.ok(
      endpoints.some(([endX, endScale]) => Math.abs(x - endX) < 1 && Math.abs(scale - endScale) < 0.01),
      'Intermediate position or zoom while switching saved layouts: ' + JSON.stringify(cameras)
    );
  }
  assert.deepEqual(
    observation.incompleteTraceFrames,
    [],
    'Switching these Sanger layouts must keep full-height chromatograms in every painted frame.'
  );
}

export async function checkSavedTrackSelection(page, out) {
  await mkdir(out, { recursive: true });
  const viewer = page.getByTestId('shared-sequence-read-viewer').filter({ visible: true });
  await expect(
    page.getByTestId('sequence-renderer-visibility-sequence').filter({ visible: true })
  ).toHaveAttribute('data-active', 'true');
  for (const id of [
    'sequence-renderer-visibility-map',
    'sequence-map-placement-horizontal',
    'sequence-map-placement-vertical',
  ]) {
    await expect(page.getByTestId(id).filter({ visible: true })).toBeDisabled();
  }
  const canvas = viewer.locator('canvas[data-sequence-wheel-zoom-target]');
  const box = await canvas.boundingBox();
  const gap = SANGER_FIXTURE_GAP_COLUMN;
  const camera = () =>
    page.evaluate((column) => {
      const renderer = window.__webglRendererByProduct.indexed;
      const map = renderer.getCurrentPathMapper();
      const layout = renderer.getRendererDebugSnapshot().laneContract.overlayLayout;
      return {
        x: map.bpCenterX(column),
        scale: map.pixelsPerBp,
        reference: layout.fwdStrandCenter,
        ruler: layout.rulerY,
      };
    }, gap);
  let projection = await camera();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (
    let attempt = 0;
    Math.abs(projection.x - box.width / 2) > box.width / 4 && attempt < 5;
    attempt++
  ) {
    const previous = projection.x;
    await page.mouse.wheel(projection.x - box.width / 2, 0);
    await expect.poll(async () => Math.abs((await camera()).x - previous)).toBeGreaterThan(1);
    projection = await camera();
  }
  assert.ok(projection.x > 6 * projection.scale && projection.x < box.width - 6 * projection.scale);
  const x = (column) => box.x + projection.x + (column - gap) * projection.scale;
  const read = async (label) => {
    const row = viewer.locator('[data-track-gutter-row]').filter({ hasText: label });
    const band = await row.boundingBox();
    return {
      id: (await row.getAttribute('data-testid')).replace('track-gutter-row-', ''),
      top: band.y,
      height: band.height,
      y: band.y + band.height / 2,
    };
  };
  const forward = await read('Forward read');
  const reverse = await read('Reverse read');
  const consensus = await read('Sample consensus');
  assert.equal(consensus.height, 24, 'The default sample consensus fits one line of bases.');
  assert.equal(forward.height, 138);
  assert.equal(reverse.height, 138);
  assert.ok(
    Math.abs(consensus.top - box.y - projection.ruler - 18) <= 1,
    'The consensus must begin at the bottom of the reference ruler.'
  );
  const referenceY = box.y + projection.reference;
  const check = async (target, start, end) => {
    await expect(viewer).toHaveAttribute('data-selection-target', target);
    await expect(viewer).toHaveAttribute('data-column-start', String(start));
    await expect(viewer).toHaveAttribute('data-column-end', String(end));
    await expect(viewer.getByRole('button', { name: 'Copy read bases' })).toHaveCount(0);
  };
  const drag = async (from, to, y) => {
    const direction = Math.sign(to - from);
    const halfCell = (direction * projection.scale) / 2;
    await page.mouse.move(x(from) - halfCell, y);
    await page.mouse.down();
    await page.mouse.move(x(to) + halfCell, y, { steps: 8 });
    await page.mouse.up();
  };
  const capture = async (name) => {
    await page.mouse.move(box.x - 3, box.y + 3);
    const shot = await page.screenshot({ scale: 'css', path: join(out, name + '.png') });
    return sharp(shot)
      .resize({ width: await page.evaluate(() => window.innerWidth) })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  };
  const difference = (a, b, column, y) => {
    const i = (Math.floor(y) * a.info.width + Math.floor(x(column))) * a.info.channels;
    return Math.max(...[0, 1, 2].map((k) => Math.abs(a.data[i + k] - b.data[i + k])));
  };
  await page.mouse.click(x(gap - 6), referenceY);
  const baseline = await capture('clear');
  await drag(gap - 4, gap, forward.y);
  await check(forward.id, gap - 4, gap);
  const selected = await capture('forward');
  for (let y = Math.ceil(referenceY); y <= box.y + projection.ruler + 1; y++) {
    await page.mouse.move(x(gap - 2), y);
    const target = await page.evaluate(
      () => window.__webglRendererByProduct.indexed.getState().selectionPreviewRow
    );
    assert.equal(target, 'forward', 'Reference hover disappeared at pixel ' + y);
  }
  await check(forward.id, gap - 4, gap);
  await page.mouse.click(x(gap - 2), reverse.y);
  await check(reverse.id, gap - 4, gap);
  const switched = await capture('reverse');
  assert.ok(
    difference(baseline, selected, gap, forward.y) > 4,
    'Forward highlight must include the gap column.'
  );
  assert.ok(
    difference(baseline, switched, gap, forward.y) < 4,
    'Leaving the forward row must remove its fill.'
  );
  assert.ok(
    difference(baseline, switched, gap, reverse.y) > 4,
    'Reverse highlight must include the same gap column.'
  );
  assert.ok(
    difference(baseline, switched, gap + 1, reverse.y) < 4,
    'The next column must remain outside the highlight.'
  );
  await page.mouse.click(x(gap - 1), consensus.y);
  await check('alignment-consensus-clone', gap - 4, gap);
  await page.mouse.click(x(gap - 2), box.y + projection.ruler);
  await check('forward', gap - 4, gap);
  await page.mouse.click(x(gap + 5), reverse.y);
  await expect(viewer).not.toHaveAttribute('data-selection-target', /.+/);
  await drag(gap + 4, gap, referenceY);
  await check('forward', gap, gap + 4);
  await page.mouse.click(x(gap + 2), forward.y);
  await check(forward.id, gap, gap + 4);
}

// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { basename } from 'node:path';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import { FIXTURE_FILES } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('Files resizing preserves unchanged canvas dimensions', async ({ page, workspace }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const original = workspace.readFile();
  await fileTreeItemByName(page, basename(FIXTURE_FILES.smallCircular)).dblclick();
  const main = page.getByTestId('sequence-canvas-main');
  await expect(main).toBeVisible();
  await expect(page.getByTestId('sequence-minimap').locator('canvas')).toBeVisible();
  const sidebar = page.getByTestId('files-sidebar');
  const handle = sidebar.locator('xpath=following-sibling::*[1]');
  await expect(handle).toHaveClass(/cursor-col-resize/);
  const box = await handle.boundingBox();
  const initialWidth = await sidebar.evaluate((node) => node.getBoundingClientRect().width);
  if (!box) throw new Error('Files resize handle has no geometry');
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(200, box.height / 2);
  expect(
    await handle.evaluate((node, point) => node === document.elementFromPoint(point.x, point.y), {
      x,
      y,
    })
  ).toBe(true);
  const before = await page.evaluate(() => {
    const state = window.__test!.getCanvasStore();
    return state.panels[state.focusedPanelId!].activeTabId;
  });
  await page.evaluate(() => {
    const canvases = Array.from(
      document.querySelectorAll<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-main"], [data-testid="sequence-canvas-interactive"], [data-testid="sequence-minimap"] canvas'
      )
    ).filter((canvas) => canvas.getBoundingClientRect().width > 0);
    const descriptors = ['width', 'height'].map(
      (key) => [key, Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, key)!] as const
    );
    const writes = { width: 0, unchangedHeight: 0, canvasCount: canvases.length };
    for (const [key, descriptor] of descriptors) {
      Object.defineProperty(HTMLCanvasElement.prototype, key, {
        ...descriptor,
        set(value: number) {
          if (canvases.includes(this)) {
            if (key === 'width') writes.width++;
            else if (descriptor.get!.call(this) === value) writes.unchangedHeight++;
          }
          descriptor.set!.call(this, value);
        },
      });
    }
    (window as unknown as DesktopTestWindow).__canvasResizeObservation = {
      writes,
      restore: () => {
        for (const [key, descriptor] of descriptors)
          Object.defineProperty(HTMLCanvasElement.prototype, key, descriptor);
      },
    };
  });
  const wrappedLines = () =>
    page.evaluate(
      () =>
        (window as unknown as { __canvasContentReport?: { totalLines: number } })
          .__canvasContentReport?.totalLines ?? 0
    );
  await expect.poll(wrappedLines).toBeGreaterThan(0);
  const linesBefore = await wrappedLines();
  try {
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + 100, y, { steps: 24 });
      await expect
        .poll(() => sidebar.evaluate((node) => node.getBoundingClientRect().width))
        .toBeCloseTo(initialWidth + 100, 0);
    } finally {
      await page.mouse.up();
    }
    await expect.poll(wrappedLines).toBeGreaterThan(linesBefore);
    const writes = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__canvasResizeObservation.writes
    );
    await info.attach('native-canvas-dimension-writes', {
      body: Buffer.from(JSON.stringify(writes)),
      contentType: 'application/json',
    });
    await info.attach('resized-sequence', pngAttachment(await page.screenshot()));
    expect(writes.canvasCount).toBe(3);
    expect(writes.unchangedHeight).toBe(0);
    expect(workspace.readFile()).toBe(original);
    expect(
      await page.evaluate(() => {
        const state = window.__test!.getCanvasStore();
        return state.panels[state.focusedPanelId!].activeTabId;
      })
    ).toBe(before);
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__canvasResizeObservation.restore();
      delete (window as unknown as DesktopTestWindow).__canvasResizeObservation;
    });
  }
});

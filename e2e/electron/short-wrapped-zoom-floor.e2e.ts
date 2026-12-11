// @electron-lane macos-gpu
import { createHash } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import sharp from 'sharp';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  assertNativeWheelPackets,
  startWheelSubmissionLedger,
  stopWheelSubmissionLedger,
} from '../helpers/sequence-wheel-submissions';
import { expect, test as base } from './electron-fixtures';
import {
  createNativeWheelInput,
  readNativeWheelDiagnostics,
  type NativeWheelPacket,
} from './fixtures/native-wheel-input';
import { fixtureSequenceProjectPath } from './helpers/fixture-sequence-project';

const sequence = resolve('test-fixtures/alignments/short-circular-zoom.gb');
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    copyFileSync(sequence, join(workspace.dir, basename(sequence)));
    await use(workspace);
  },
});

test('wrapped canvas and toolbar keep the same minimum zoom after native Command scrolling', async ({
  electronApp,
  page,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare();
  await page.evaluate(
    (path) => (window as unknown as DesktopTestWindow).__test.openSequenceTab(path),
    fixtureSequenceProjectPath(workspace.dir, sequence)
  );
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  const viewport = page.getByTestId('sequence-scroll-container');
  const canvas = viewport.getByTestId('sequence-canvas-main');
  await expect(canvas).toBeVisible();
  await expect.poll(async () => Number(await slider.getAttribute('min'))).toBeGreaterThan(0.2);
  const floor = (await slider.getAttribute('min'))!;
  const readViewport = () => viewport.evaluate((element) => element.scrollTop);
  const capture = async () => {
    const clip = await canvas.evaluate(
      (element) =>
        new Promise<DOMRectJSON>((done) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            const rect = entry.intersectionRect;
            const x = Math.ceil(rect.left);
            const y = Math.ceil(rect.top);
            done({ x, y, width: Math.floor(rect.right) - x, height: Math.floor(rect.bottom) - y });
          });
          observer.observe(element);
        })
    );
    expect(clip.width).toBeGreaterThan(0);
    expect(clip.height).toBeGreaterThan(0);
    const scrollTop = await readViewport();
    const image = await page.screenshot({ clip, caret: 'initial' });
    expect(await readViewport()).toBe(scrollTop);
    const { data, info: pixels } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
    expect(data.some((value, i) => value !== data[i % pixels.channels])).toBe(true);
    return { clip, scrollTop, image: createHash('sha256').update(data).digest('hex') };
  };
  const settled = async () => {
    let previous: Awaited<ReturnType<typeof capture>> | undefined;
    await expect
      .poll(
        async () => {
          const state = await capture();
          const stable = JSON.stringify(previous) === JSON.stringify(state);
          previous = state;
          return stable;
        },
        { timeout: 15_000, intervals: [250] }
      )
      .toBe(true);
    return previous!;
  };

  await slider.press('Home');
  await expect(slider).toHaveValue(floor);
  await expect(page.getByTestId('toolbar-zoom-out')).toBeDisabled();
  const keyboard = await settled();
  await slider.press('ArrowLeft');
  await expect(slider).toHaveValue(floor);
  expect(await settled()).toEqual(keyboard);
  await slider.press('End');
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(Number(floor));

  const box = keyboard.clip;
  const point = { x: box.x + box.width / 2, y: box.y + Math.min(80, box.height / 2) };
  const forwarded = async () => {
    const rows: Array<{ preciseForwarded: number }> = await readNativeWheelDiagnostics(electronApp);
    return rows.reduce((count, row) => count + row.preciseForwarded, 0);
  };
  const zoomOut = async () => {
    const before = await forwarded();
    const packets: NativeWheelPacket[] = Array.from({ length: 32 }, (_, i) => ({
      deltaY: 80,
      phase: i === 0 ? 1 : 4,
      command: true,
    }));
    packets.push({ deltaY: 0, phase: 8, command: true });
    await startWheelSubmissionLedger(page, {
      surface: 'wrap',
      canvasSelector: '[data-testid="sequence-canvas-main"]',
    });
    await native.burst(point, packets, 12);
    await expect(slider).toHaveValue(floor);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            !(window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
              .zooming
        )
      )
      .toBe(true);
    const ledger = await stopWheelSubmissionLedger(page);
    assertNativeWheelPackets(ledger.inputs, packets);
    const nativeCount = (await forwarded()) - before;
    expect(nativeCount).toBe(packets.length);
    return { browserEvents: ledger.inputs.length, nativePackets: nativeCount };
  };
  const first = await zoomOut();
  const boundary = await settled();
  const second = await zoomOut();
  expect(await settled()).toEqual(boundary);
  await expect(page.getByTestId('toolbar-zoom-out')).toBeDisabled();
  await info.attach('wrapped-zoom-floor', {
    contentType: 'application/json',
    body: JSON.stringify({ floor, keyboard, boundary, trustedEvents: [first, second] }),
  });
});

type DOMRectJSON = { x: number; y: number; width: number; height: number };

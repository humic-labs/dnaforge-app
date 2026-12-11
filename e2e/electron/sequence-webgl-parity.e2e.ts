// @electron-lane macos-gpu
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { SEQUENCE_VERTEX_FLOATS } from '../../packages/core/workspace-editor/src/rendering/webgl-vertex-layout';

import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import {
  assertCanvasHasContent,
  assertCanvasHasContentEventually,
  sampleCanvasBand,
} from '../helpers/canvas-pixel-assertions';

import {
  createFractionalSequenceWheel,
  type WithFractionalWheel,
} from './helpers/fractional-sequence-wheel';

import { fixturePath } from './fixtures/git-workspace';

import {
  assertSettledTrackAccommodation,
  assertStableZoomMotion,
  recordZoomMotion,
} from '../helpers/sequence-zoom-motion';

import { measureTrackAccommodation } from '../helpers/sequence-track-timing';

import { scrollWrapToPosition } from '../helpers/wrap-viewer';

import {
  recordSequenceFrameTrace,
  summarizeSequenceFrameTrace,
} from '../helpers/sequence-frame-trace';

import { writeFileSync } from 'node:fs';

import { gzipSync } from 'node:zlib';

import { recordScientificFrames } from '../helpers/sequence-scientific-frame-diagnostics';

import {
  assertNativeWheelPackets,
  observeAnimationFrames,
  startWheelSubmissionLedger,
  stopWheelSubmissionLedger,
  summarizeWheelSubmissionPerformance,
  type NativeWheelReceiptInput,
  type WheelSubmissionLedger,
} from '../helpers/sequence-wheel-submissions';

import sharp from 'sharp';

import {
  createNativeWheelInput,
  readNativeWheelDiagnostics,
  type NativeWheelPacket,
} from './fixtures/native-wheel-input';

import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  prepareWebGLElectron,
  printWebGLElectronDiagnostics,
} from './fixtures/webgl-electron';

import { FRAME_BUDGETS_ENFORCED, frameBudget } from '../helpers/frame-budget';

const hardwareBudget = () => frameBudget(test.info());

const test = base.extend<{
  electronApp: ElectronApplication;
  fractionalWheel: WithFractionalWheel;
  nativeWheel: Awaited<ReturnType<typeof createNativeWheelInput>>;
  page: Page;
  sequenceTestViewport: string | undefined;
}>({
  fractionalWheel: async ({ electronApp, page }, use, info) => {
    await use(await createFractionalSequenceWheel(electronApp, page, info));
  },
  nativeWheel: async ({ electronApp }, use, info) => {
    await use(await createNativeWheelInput(electronApp, info));
  },
  sequenceTestViewport: [undefined, { option: true }],

  electronApp: async ({ deviceScaleFactor }, use, info) => {
    const userData = createWebGLUserData(`sequence-webgl-${process.pid}-${info.workerIndex}`, {
      sidecarMode: 'isolated',
    });
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(deviceScaleFactor === undefined
            ? []
            : [`--force-device-scale-factor=${deviceScaleFactor}`]),
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await prepareWebGLElectron(app, userData);

      await app.firstWindow();
      await app.evaluate(({ BrowserWindow }) => {
        const nativeWindow = BrowserWindow.getAllWindows()[0];
        if (!nativeWindow) throw Error('Missing native graphics window');
        if (!nativeWindow.isVisible()) nativeWindow.showInactive();
        if (!nativeWindow.isVisible()) throw Error('Native graphics window is hidden');
      });
      await use(app);
    } finally {
      if (app && info.status !== info.expectedStatus) printWebGLElectronDiagnostics(app);
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp, sequenceTestViewport }, use) => {
    const page = await electronApp.firstWindow();

    const dimensions =
      sequenceTestViewport ?? process.env.DNAFORGE_SEQUENCE_TEST_VIEWPORT ?? '1200x800';
    if (dimensions) {
      if (!/^\d+x\d+$/.test(dimensions))
        throw Error('Expected sequence test viewport WIDTHxHEIGHT');
      const [width, height] = dimensions.split('x').map(Number);
      if (width < 800 || height < 600 || width > 7680 || height > 4320)
        throw Error('Sequence test viewport is outside supported desktop dimensions');

      await electronApp.evaluate(
        ({ BrowserWindow }, size) => {
          const nativeWindow = BrowserWindow.getAllWindows()[0];
          const outer = nativeWindow.getBounds();
          const content = nativeWindow.getContentBounds();

          nativeWindow.setMinimumSize(
            size.width + outer.width - content.width,
            size.height + outer.height - content.height
          );
          nativeWindow.setContentSize(size.width, size.height);
        },
        { width, height }
      );
      await expect
        .poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
        .toEqual({ width, height });
    }
    await prepareWebGLPage(page);
    await use(page);
  },
});

const dpr2 = test.extend({ deviceScaleFactor: 2 });

const tallDpr2 = dpr2.extend({ sequenceTestViewport: '1200x1400' });

const scientificInk = test.extend({ sequenceTestViewport: '1100x1100' });

test.use({ trace: 'off' });

async function driveScheduledInputs(
  count: number,
  intervalMs: number,
  drive: (index: number) => Promise<void>
) {
  const started = performance.now();
  const packets: Array<{ scheduledAt: number; startedAt: number; completedAt: number }> = [];
  for (let index = 0; index < count; index++) {
    const scheduledAt = started + index * intervalMs;
    const remaining = scheduledAt - performance.now();
    if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
    const startedAt = performance.now();
    await drive(index);
    packets.push({ scheduledAt, startedAt, completedAt: performance.now() });
  }
  return { intervalMs, packets };
}

async function measurePresentationIntervalMs(page: Page) {
  const intervals = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const times: number[] = [];
        const tick = (time: number) => {
          times.push(time);
          if (times.length > 60) resolve(times.slice(1).map((t, i) => t - times[i]));
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })
  );
  return intervals.sort((a, b) => a - b)[intervals.length >> 1];
}

async function observeWheelSubmissionFrames(page: Page, observationMs: number) {
  const sample = await page.evaluateHandle(() => () => {
    const ledger = (window as unknown as DesktopTestWindow).__wheelSubmissions as
      | WheelSubmissionLedger
      | undefined;
    if (!ledger) throw Error('Wheel observation requires an active submission ledger');
    return {
      inputs: ledger.inputs.length,
      submissions: ledger.frames.length,
      lastSubmission: ledger.frames.at(-1) ?? null,
    };
  });
  return observeAnimationFrames(page, sample, observationMs);
}

async function waitForMapCameraRestore(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__test.workspaceViewer.getWebglCameraRestoreStatus().phase
      )
    )
    .not.toBe('running');
}

async function waitForScreenTrackStillness(page: Page): Promise<void> {
  const wait = expect
    .poll(() =>
      page.evaluate(async () => {
        const stableGeometry = () => {
          const { summary, rows } = (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.layoutGeometry();
          return JSON.stringify([
            Array.from(summary.rowHeights),
            summary.rowGapPx,
            rows.map((row: any) => [
              row.paintedTracks.sequenceY,
              row.paintedSequenceHeight,
              row.xOffset ?? 0,
            ]),
          ]);
        };
        const before = stableGeometry();
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        return (
          before === stableGeometry() &&
          !(window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
            .zooming
        );
      })
    )
    .toBe(true);
  try {
    await wait;
  } catch (error) {
    const frames = await page.evaluate(async () => {
      const w = window as unknown as DesktopTestWindow;
      const samples = [];
      for (let frame = 0; frame < 6; frame++) {
        const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
        samples.push({
          t: performance.now(),
          anchor: w.__sequenceViewerDiagnostics.viewportAnchor(),
          rows: geometry.rows,
          summary: {
            ...geometry.summary,
            rowHeights: Array.from(geometry.summary.rowHeights),
            rowYOffsets: Array.from(geometry.summary.rowYOffsets),
          },
          painted: w.__canvasLastDrawnFrame,
          morphs: w.__zoomPerf?.trackMorphs?.slice(-3),
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
      }
      return samples;
    });
    await test.info().attach('screen-track-settling-failure', {
      body: JSON.stringify(frames),
      contentType: 'application/json',
    });
    throw error;
  }
}

test('MG1655 native zoom-out keeps the whole WebGL surface painted', async ({
  page,
  nativeWheel,
}, info) => {
  test.setTimeout(180_000);
  await nativeWheel.prepare({ width: 1200, height: 900 });
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 26; i++) {
    await page.keyboard.press('ArrowRight');
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
  }
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBeGreaterThan(5);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      4_550_000
    )
  );
  await waitForScreenTrackStillness(page);
  const viewport = await page.getByTestId('sequence-scroll-container').boundingBox();
  if (!viewport) throw Error('Missing MG1655 sequence viewport');
  const clip = {
    x: Math.ceil(viewport.x + 24),
    y: Math.ceil(viewport.y + 70),
    width: Math.floor(viewport.width - 48),
    height: Math.floor(Math.min(viewport.height - 110, 600)),
  };
  const samples: Array<{ zoom: number; blackFraction: number }> = [];
  const sampleFrame = async () => {
    const screenshot = await page.screenshot({ clip });
    const { data } = await sharp(screenshot)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let black = 0;
    for (let i = 0; i < data.length; i += 3) {
      if (data[i] < 20 && data[i + 1] < 20 && data[i + 2] < 20) black++;
    }
    samples.push({
      zoom: await page.evaluate(
        () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
      ),
      blackFraction: black / (data.length / 3),
    });
  };
  const point = { x: viewport.x + viewport.width / 2, y: viewport.y + viewport.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.keyboard.down('ControlOrMeta');
  for (let i = 0; i < 6; i++) {
    const previous = await page.evaluate(() => ({
      draw: (window as unknown as DesktopTestWindow).__canvasLastDrawnFrame.t,
      zoom: (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel,
    }));
    await nativeWheel(point, { deltaY: 30, phase: i === 0 ? 1 : 4, command: true });
    await page.waitForFunction(
      (previous) =>
        (window as unknown as DesktopTestWindow).__canvasLastDrawnFrame.t > previous.draw &&
        (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel < previous.zoom,
      previous
    );
    await sampleFrame();
  }
  await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
  await page.keyboard.up('ControlOrMeta');
  await sampleFrame();
  await info.attach('native-mg1655-zoom-out-black-pixels', {
    body: JSON.stringify(samples),
    contentType: 'application/json',
  });
  expect(Math.min(...samples.map((sample) => sample.zoom))).toBeLessThan(3);
  expect(Math.max(...samples.map((sample) => sample.blackFraction))).toBeLessThan(0.01);
});

test('sustained circular zoom preserves every presented screen anchor and stripe, including origin copies', async ({
  page,
  fractionalWheel,
}, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  for (const lowZoom of [false, true]) {
    if (lowZoom) {
      for (let i = 0; i < 24; i++) {
        const zoom = Number.parseFloat(await page.getByTestId('toolbar-zoom-display').innerText());
        if (zoom <= 20) break;
        await page.getByTestId('toolbar-zoom-out').click();
      }
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
                .zooming
          )
        )
        .toBe(false);
    }
    for (const anchorBp of [2_000_000, 50, 4_641_600]) {
      await page.evaluate(
        (bp) =>
          (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(bp + 1),
        anchorBp
      );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const receipt = await fractionalWheel(2, (gesture) =>
        recordZoomMotion(
          page,
          (point) =>
            gesture(
              point,
              Array.from({ length: 60 }, (_, i) => (i < 30 ? 0.5 : -0.5))
            ),
          { anchorBp }
        )
      );
      await info.attach(`live-anchor-${lowZoom ? 'low' : 'detail'}-${anchorBp}`, {
        body: JSON.stringify(receipt),
        contentType: 'application/json',
      });
      console.log(
        'circular motion',
        JSON.stringify({ ...receipt, samples: receipt.samples.length })
      );
      assertStableZoomMotion(receipt);
    }
  }
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  expect(errors).toEqual([]);
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
});

test('held zoom slider previews every change through the same viewport anchor', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('smallCircular'), 2686);
  const slider = await page.getByTestId('sequence-pane-zoom-slider').boundingBox();
  if (!slider) throw Error('Missing zoom slider');
  const receipt = await recordZoomMotion(
    page,
    async () => {
      const x = slider.x + slider.width - 8,
        y = slider.y + slider.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 40; i++) {
        await page.mouse.move(x - (i <= 20 ? i : 40 - i) * 0.4, y);
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        );
      }
      await page.mouse.up();
    },
    { centerControl: true }
  );
  await info.attach('held-slider-anchor', {
    body: JSON.stringify(receipt),
    contentType: 'application/json',
  });
  assertStableZoomMotion(receipt);
  expect(errors).toEqual([]);
});

test('complete MG1655 maximum zoom prepares scientific content at the displayed viewport', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__zoomPerf = { samples: [], logThresholdMs: Infinity };
  });
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const beforeZoom = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow,
      g = w.__sequenceViewerDiagnostics.layoutGeometry();
    const { rowYOffsets: _rowYOffsets, rowHeights: _rowHeights, ...summary } = g.summary;
    return {
      anchor: w.__sequenceViewerDiagnostics.viewportAnchor(),
      content: w.__canvasContentReport,
      summary,
      rows: g.rows
        .slice(0, 2)
        .map((row: any) => ({ index: row.lineIndex, y: row.y, start: row.startPos })),
      config: g.config,
    };
  });
  await page.getByTestId('sequence-pane-zoom-slider').focus();
  await page.keyboard.press('End');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBeCloseTo(120, 10);
  await waitForScreenTrackStillness(page);
  const receipt = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
    const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
    const rows = geometry.rows.map((row: any) => ({
      index: row.lineIndex,
      start: row.startPos,
      end: row.endPos,
      y: row.paintedTracks.sequenceY - sc.scrollTop,
      height: row.paintedSequenceHeight,
    }));
    return {
      viewport: w.__sequenceViewerDiagnostics.viewportAnchor(),
      content: w.__canvasContentReport,
      domScrollTop: sc.scrollTop,
      domHeight: sc.clientHeight,
      charWidth: geometry.config.charWidth,
      visibleCdsHeights: geometry.rows.flatMap((row: any) =>
        row.cds.flatMap((cds: any) => {
          const pose = cds.presentation;
          if (!pose || pose.colorAlpha <= 0) return [];
          const y = pose.aaY - sc.scrollTop;
          return y >= 0 && y + pose.aaHeight <= sc.clientHeight ? [pose.aaHeight] : [];
        })
      ),
      rows,
      visibleNucleotideRows: rows.filter(
        (row: any) => row.height > 0 && row.y >= 0 && row.y + row.height <= sc.clientHeight
      ),
    };
  });
  const zoomDiagnostic = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow,
      g = w.__sequenceViewerDiagnostics.layoutGeometry();
    const { rowYOffsets: _rowYOffsets, rowHeights: _rowHeights, ...summary } = g.summary;
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
    return {
      summary,
      totalHeight: g.rows.at(-1)?.y,
      scrollHeight: sc.scrollHeight,
      config: g.config,
      captures: w.__zoomPerf?.anchorCaptures,
      settles: w.__zoomPerf?.anchorSettles,
      commits: w.__zoomPerf?.commitFlushes?.slice(-3),
      diag: w.__diag
        ?.events()
        .filter((e: any) => e.type === 'marker' && /layout|scroll/.test(e.label))
        .slice(-10),
    };
  });
  const path = info.outputPath('maximum-zoom-viewport-coverage.json');
  writeFileSync(path, JSON.stringify({ beforeZoom, zoomDiagnostic, ...receipt }, null, 2));
  await info.attach('maximum-zoom-viewport-coverage', { path, contentType: 'application/json' });
  console.log(
    'maximum zoom coverage',
    JSON.stringify({
      preparedRows: receipt.rows.length,
      visibleNucleotideRows: receipt.visibleNucleotideRows.length,
      domScrollTop: receipt.domScrollTop,
      domHeight: receipt.domHeight,
      ackMatchesDisplayedLayout: receipt.viewport.ackMatchesDisplayedLayout,
    })
  );
  expect(receipt.content.sequenceLength).toBe(4_641_652);
  expect(receipt.content.zoomLevel).toBeCloseTo(120, 10);
  expect(receipt.charWidth).toBeCloseTo(9.6, 10);
  expect(receipt.visibleCdsHeights.length).toBeGreaterThan(0);
  for (const height of receipt.visibleCdsHeights) expect(height).toBeCloseTo(21.6, 8);
  expect(receipt.content.lodLevel).toBe('detail');
  expect(receipt.domHeight).toBeGreaterThan(100);
  expect(
    receipt.visibleNucleotideRows.length,
    'a complete detail genome must have actual scientific content inside its displayed viewport'
  ).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('complete MG1655 incremental keyboard zoom reaches maximum with visible scientific content', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const initial = await page.evaluate(() => ({
    zoom: (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel,
    drawnRows: (window as unknown as DesktopTestWindow).__canvasLastDrawnFrame?.rows?.length,
  }));
  await page.getByTestId('sequence-pane-zoom-slider').focus();
  await page.keyboard.press('Home');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel)
    )
    .toBeLessThan(100);
  await waitForScreenTrackStillness(page);
  const button = page.getByTestId('toolbar-zoom-in');
  await button.focus();
  let steps = 0;
  while (!(await button.isDisabled()) && steps < 128) {
    const before = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
    );
    await page.keyboard.press('Enter');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
        )
      )
      .toBeGreaterThan(before);
    steps++;
  }
  await expect(button).toBeDisabled();
  await waitForScreenTrackStillness(page);
  const receipt = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
    return {
      viewport: w.__sequenceViewerDiagnostics.viewportAnchor(),
      content: w.__canvasContentReport,
      drawn: w.__canvasLastDrawnFrame,
      charWidth: geometry.config.charWidth,
      visibleCdsHeights: geometry.rows.flatMap((row: any) =>
        row.cds.flatMap((cds: any) => {
          const pose = cds.presentation;
          if (!pose || pose.colorAlpha <= 0) return [];
          const y = pose.aaY - sc.scrollTop;
          return y >= 0 && y + pose.aaHeight <= sc.clientHeight ? [pose.aaHeight] : [];
        })
      ),
    };
  });
  await info.attach('maximum-zoom-incremental-keyboard', {
    body: JSON.stringify({ initial, steps, ...receipt }),
    contentType: 'application/json',
  });
  expect(receipt.content.zoomLevel).toBeCloseTo(120, 10);
  expect(receipt.charWidth).toBeCloseTo(9.6, 10);
  expect(receipt.visibleCdsHeights.length).toBeGreaterThan(0);
  for (const height of receipt.visibleCdsHeights) expect(height).toBeCloseTo(21.6, 8);
  expect(steps).toBeGreaterThan(0);
  expect(receipt.content.sequenceLength).toBe(4_641_652);
  expect(receipt.content.lodLevel).toBe('detail');
  expect(
    receipt.drawn.rows.filter(
      (row: any) =>
        row.sequenceY >= 0 && row.sequenceY + row.sequenceHeight <= receipt.viewport.height
    ).length
  ).toBeGreaterThan(0);
  await assertCanvasHasContent(page, 'sequence-canvas-main');
});

for (const [fixture, length] of [
  ['smallCircular', 2686],
  ['mg1655Complete', 4_641_652],
] as const) {
  test(`stationary nucleotide drag reuses scientific glyph geometry on ${fixture}`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openDocument(page, fixturePath(fixture), length);
    await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      w.__diag.enable();
      w.__diag.clear();
    });

    await page.getByTestId('sequence-pane-zoom-slider').focus();
    await page.keyboard.press('End');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
        )
      )
      .toBeCloseTo(120, 10);
    await waitForScreenTrackStillness(page);
    const readPoint = () =>
      page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        const sc = document.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        )!;
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[data-testid="sequence-canvas-interactive"]'
        )!;
        const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
        const rect = canvas.getBoundingClientRect();
        const row = geometry.rows.find((row: any) => {
          const y = row.paintedTracks.sequenceY - sc.scrollTop;
          return y > 30 && y + row.paintedSequenceHeight < sc.clientHeight - 30;
        });
        if (!row)
          throw Error(
            `No fully visible nucleotide row for a real pointer drag: ${JSON.stringify({
              scrollTop: sc.scrollTop,
              height: sc.clientHeight,
              viewport: w.__sequenceViewerDiagnostics.viewportAnchor(),
              content: w.__canvasContentReport,
              charWidth: geometry.config.charWidth,
              minSequenceY: Math.min(
                ...geometry.rows.map((row: any) => row.paintedTracks.sequenceY)
              ),
              maxSequenceY: Math.max(
                ...geometry.rows.map((row: any) => row.paintedTracks.sequenceY)
              ),
              fullyVisibleNucleotideRows: geometry.rows.filter((row: any) => {
                const y = row.paintedTracks.sequenceY - sc.scrollTop;
                return y >= 0 && y + row.paintedSequenceHeight <= sc.clientHeight;
              }).length,
              rows: geometry.rows.slice(0, 12).map((row: any) => ({
                index: row.lineIndex,
                start: row.startPos,
                y: row.y,
                sequenceY: row.paintedTracks.sequenceY,
                sequenceHeight: row.paintedSequenceHeight,
              })),
            })}`
          );
        const y = Math.round(
          rect.top + row.paintedTracks.sequenceY - sc.scrollTop + row.paintedSequenceHeight / 2
        );
        const x = Math.floor(
          rect.left +
            geometry.config.marginLeft +
            (row.xOffset ?? 0) +
            8.25 * geometry.config.charWidth
        );

        const endX = Math.ceil(x + 24 * geometry.config.charWidth);
        const start = w.__sequenceViewerDiagnostics.hitTargetAt(x, y);
        const end = w.__sequenceViewerDiagnostics.hitTargetAt(endX, y);
        if (start?.type !== 'nucleotide' || end?.type !== 'nucleotide')
          throw Error('Drag endpoints must hit actual nucleotide cells');
        return {
          x,
          y,
          endX,
          start: start.position,
          end: end.position,
          charWidth: geometry.config.charWidth,
        };
      });
    let point = await readPoint();

    const selection = () =>
      page.evaluate(() => {
        const bridge = Object.values(
          (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
        )[0] as any;
        return bridge?.getSelection?.();
      });
    await page.mouse.click(point.x, point.y);
    await expect.poll(selection).toMatchObject({ kind: 'cursor', position: point.start });
    const rightHalf = await page.evaluate((position) => {
      const w = window as unknown as DesktopTestWindow;
      const g = w.__sequenceViewerDiagnostics.layoutGeometry();
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = document
        .querySelector('[data-testid="sequence-canvas-interactive"]')!
        .getBoundingClientRect();
      const distance = (start: number) =>
        (((position - start) % g.summary.seqLength) + g.summary.seqLength) % g.summary.seqLength;
      const row = g.rows.find((row: any) => distance(row.startPos) < row.endPos - row.startPos);
      if (!row) throw Error('The clicked nucleotide must remain materialized');
      return {
        x: Math.ceil(
          rect.left +
            g.config.marginLeft +
            (row.xOffset ?? 0) +
            (distance(row.startPos) + 0.75) * g.config.charWidth
        ),
        y: Math.round(
          rect.top + row.paintedTracks.sequenceY - sc.scrollTop + row.paintedSequenceHeight / 2
        ),
      };
    }, point.start);
    await page.mouse.click(rightHalf.x, rightHalf.y);
    await expect
      .poll(selection)
      .toMatchObject({ kind: 'cursor', position: (point.start + 1) % length });

    await waitForScreenTrackStillness(page);
    point = await readPoint();
    await page.mouse.move(point.x, point.y);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    await page.evaluate((stride) => {
      const w = window as unknown as DesktopTestWindow;
      if (w.__scientificFrameTrace?.active)
        throw Error('Synchronous forensic recording cannot qualify an interaction budget');
      const gl = document
        .querySelector<HTMLCanvasElement>('[data-testid="sequence-canvas-main"]')!
        .getContext('webgl2')!;
      const original = gl.bufferSubData;
      const originalData = gl.bufferData;
      const originalDraw = gl.drawArrays;
      const geometryFingerprint = () => {
        const g = w.__sequenceViewerDiagnostics.layoutGeometry();
        return JSON.stringify([
          g.config.charWidth,
          g.config.rowHeight,
          g.summary.cpr,
          g.rows.map((row: any) => [
            row.lineIndex,
            row.startPos,
            row.endPos,
            row.y,
            row.height,
            row.xOffset,
          ]),
        ]);
      };
      const trace = {
        geometryBefore: geometryFingerprint(),
        pointerDowns: [] as Array<{ t: number; layoutVersion: number; geometry: string }>,
        inputs: [] as Array<{
          t: number;
          trusted: boolean;
          x: number;
          y: number;
          buttons: number;
          expectedEnd: number | null;
        }>,
        draws: [] as number[],
        frames: [] as Array<{ t: number }>,
        selectionFrames: [] as Array<{ t: number; selection: unknown }>,
        mainSelectionFrames: [] as Array<{ t: number; selection: any }>,
        mainQueued: false,
        queued: false,
        glyphUploads: [] as Array<{ t: number; floats: number; pointerX: number | null }>,
        uploadCalls: 0,
        uploadedFloats: 0,
        started: performance.now(),
        scrollTop: document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!
          .scrollTop,
        layoutVersion: w.__canvasContentReport.layoutVersion,
        stop: () => {},
      };
      const input = (event: MouseEvent) => {
        if (event.buttons === 1)
          trace.inputs.push({
            t: performance.now(),
            trusted: event.isTrusted,
            x: event.clientX,
            y: event.clientY,
            buttons: event.buttons,
            expectedEnd: (() => {
              const hit = w.__sequenceViewerDiagnostics.hitTargetAt(event.clientX, event.clientY);
              return hit?.type === 'nucleotide' ? hit.position : null;
            })(),
          });
      };
      window.addEventListener('mousemove', input, { capture: true, passive: true });
      const previousMainSelectionObserver = w.__mainSelectionPaintObserver;
      let pendingMainFrame: any = null;
      w.__mainSelectionPaintObserver = (frame: any) => {
        pendingMainFrame = frame;
        previousMainSelectionObserver?.(frame);
        if (!trace.mainQueued) {
          trace.mainQueued = true;
          queueMicrotask(() => {
            trace.mainQueued = false;
            trace.mainSelectionFrames.push(pendingMainFrame);
          });
        }
      };
      const previousSelectionObserver = w.__selectionPaintObserver;
      w.__selectionPaintObserver = (frame: any) => {
        trace.selectionFrames.push(frame);
        previousSelectionObserver?.(frame);
      };
      gl.drawArrays = function (...args) {
        originalDraw.apply(gl, args);
        trace.draws.push(performance.now());

        if (!trace.queued) {
          trace.queued = true;
          queueMicrotask(() => {
            trace.queued = false;
            trace.frames.push({ t: trace.draws.at(-1)! });
          });
        }
      };

      const recordUpload = (data: Float32Array, first: number, count: number) => {
        trace.uploadCalls++;
        trace.uploadedFloats += count;

        for (let i = first; i + stride * 3 <= first + count; i += stride * 3) {
          if (
            data[i + 2] !== data[i + stride + 2] ||
            data[i + 3] !== data[i + stride + 3] ||
            data[i + 2] !== data[i + stride * 2 + 2] ||
            data[i + 3] !== data[i + stride * 2 + 3]
          ) {
            trace.glyphUploads.push({
              t: performance.now(),
              floats: count,
              pointerX: trace.inputs.at(-1)?.x ?? null,
            });
            break;
          }
        }
      };
      gl.bufferSubData = function (...args) {
        Reflect.apply(original, gl, args);
        if (args[0] === gl.ARRAY_BUFFER && args[2] instanceof Float32Array) {
          const first = args[3] ?? 0;
          recordUpload(args[2], first, args[4] ?? args[2].length - first);
        }
      };
      gl.bufferData = function (...args) {
        Reflect.apply(originalData, gl, args);
        if (args[0] === gl.ARRAY_BUFFER && args[1] instanceof Float32Array) {
          const first = args[3] ?? 0;
          recordUpload(args[1], first, args[4] ?? args[1].length - first);
        }
      };
      const pointerDown = () => {
        trace.pointerDowns.push({
          t: performance.now(),
          layoutVersion: w.__canvasContentReport.layoutVersion,
          geometry: geometryFingerprint(),
        });
      };
      window.addEventListener('mousedown', pointerDown, { capture: true });
      trace.stop = () => {
        window.removeEventListener('mousedown', pointerDown, { capture: true });
        gl.bufferSubData = original;
        gl.bufferData = originalData;
        gl.drawArrays = originalDraw;
        window.removeEventListener('mousemove', input, { capture: true });
        w.__selectionPaintObserver = previousSelectionObserver;
        w.__mainSelectionPaintObserver = previousMainSelectionObserver;
      };
      w.__stationaryDragGeometryTrace = trace;
    }, SEQUENCE_VERTEX_FLOATS);
    let receipt: any;
    let inputSchedule: Awaited<ReturnType<typeof driveScheduledInputs>> | undefined;
    try {
      await page.mouse.down();
      inputSchedule = await driveScheduledInputs(24, 8, async (index) => {
        await page.mouse.move(point.x + ((point.endX - point.x) * (index + 1)) / 24, point.y);
      });
      await page.mouse.up();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    } finally {
      receipt = await page.evaluate((point) => {
        const w = window as unknown as DesktopTestWindow;
        const trace = w.__stationaryDragGeometryTrace;
        trace.stop();
        const { stop: _stop, ...data } = trace;
        const inputToDraw = data.inputs
          .map((input) => data.draws.find((t: number) => t >= input.t)! - input.t)
          .sort((a: number, b: number) => a - b);
        const latestAt = (t: number) => data.inputs.findLast((input: any) => input.t <= t);
        const matchesLatest = (frame: any) => {
          const latest = latestAt(frame.t);
          return (
            !latest ||
            (latest.expectedEnd !== null &&
              frame.selection?.start === point.start &&
              frame.selection?.end === latest.expectedEnd)
          );
        };
        const staleSelectionFrames = data.mainSelectionFrames.filter(
          (frame: any) => !matchesLatest(frame)
        );
        const inputToLastDraw = data.inputs
          .map((input: any) => {
            const frame = data.mainSelectionFrames.find((frame: any) => frame.t >= input.t);
            return !frame || !matchesLatest(frame) ? Infinity : frame.t - input.t;
          })
          .sort((a: number, b: number) => a - b);
        const bridge = Object.values(w.__test.sequenceSelection ?? {})[0] as any;
        return {
          ...data,
          inputToDrawP95: inputToDraw[Math.ceil(inputToDraw.length * 0.95) - 1],
          inputToLastDrawP95: inputToLastDraw[Math.ceil(inputToLastDraw.length * 0.95) - 1],
          staleSelectionFrames,
          unpaintedInputs: inputToLastDraw.filter((duration) => !Number.isFinite(duration)).length,
          finalSelection: bridge?.getSelection?.(),
          finalScrollTop: document.querySelector<HTMLElement>(
            '[data-testid="sequence-scroll-container"]'
          )!.scrollTop,
          finalLayoutVersion: w.__canvasContentReport.layoutVersion,
          geometryAfter: JSON.stringify(
            (() => {
              const g = w.__sequenceViewerDiagnostics.layoutGeometry();
              return [
                g.config.charWidth,
                g.config.rowHeight,
                g.summary.cpr,
                g.rows.map((row: any) => [
                  row.lineIndex,
                  row.startPos,
                  row.endPos,
                  row.y,
                  row.height,
                  row.xOffset,
                ]),
              ];
            })()
          ),
          layoutReasons: w.__diag
            .eventsOfType('marker')
            .filter((event: any) => event.label === 'sequence-layout-recompute-deps'),
        };
      }, point);
      const path = info.outputPath('stationary-drag-geometry.json');
      writeFileSync(
        path,
        JSON.stringify({ fixture, length, point, inputSchedule, ...receipt }, null, 2)
      );
      await info.attach('stationary-drag-geometry', { path, contentType: 'application/json' });
    }
    console.log(
      'stationary drag geometry',
      JSON.stringify({
        fixture,
        inputs: receipt.inputs.length,
        glyphUploads: receipt.glyphUploads.length,
        uploadedFloats: receipt.uploadedFloats,
        finalSelection: receipt.finalSelection,
      })
    );
    await info.attach('stationary-nucleotide-selection-review', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    expect(receipt.inputs.length, 'the observation must contain a held pointer drag').toBe(24);
    expect(
      receipt.inputs.every((input: any) => input.trusted),
      'use real Chromium pointer input'
    ).toBe(true);
    expect(receipt.finalSelection).toMatchObject({
      kind: 'range',
      start: Math.min(point.start, point.end),
      end: Math.max(point.start, point.end),
    });
    expect(receipt.finalScrollTop).toBe(receipt.scrollTop);
    expect(receipt.inputs.every((input: any) => input.expectedEnd !== null)).toBe(true);
    expect(receipt.staleSelectionFrames).toEqual([]);
    expect(receipt.unpaintedInputs).toBe(0);
    hardwareBudget().atMost(
      'selection submits all main-canvas batches within two 60 Hz refreshes',
      receipt.inputToLastDrawP95,
      33.4
    );
    expect(receipt.finalLayoutVersion, 'stationary selection must not rebuild layout').toBe(
      receipt.layoutVersion
    );
    expect(
      receipt.glyphUploads,
      'stationary nucleotide dragging must reuse unchanged scientific glyph geometry'
    ).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('native coarse mouse pan and Command zoom animate the nonwrapped plasmid map', async ({
  page,
  electronApp,
}, info) => {
  test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  const initialZoom = 0.5;
  await openDocument(page, fixturePath('smallCircular'), 2686);
  await page.waitForFunction(() => (window as unknown as DesktopTestWindow).__webglReady === true);
  await waitForMapCameraRestore(page);

  await page.evaluate((initialZoom) => {
    const w = window as unknown as DesktopTestWindow;
    w.__test.workspaceViewer.setWebglCameraZoom(initialZoom);
    w.__webglSetViewOffset(0.5);
    w.__webglRequestRender?.();
  }, initialZoom);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.zoom))
    .toBeCloseTo(initialZoom, 8);
  const viewport = page.getByTestId('webgl-render-host').first();
  const rect = await viewport.boundingBox();
  if (!rect || rect.width < 100 || rect.height < 30) throw Error('Missing real plasmid map');
  const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare();
  const before = await readNativeWheelDiagnostics(electronApp);
  const capture = async (packet: Parameters<typeof native>[1]) => {
    await startWheelSubmissionLedger(page, {
      canvasSelector: '[data-testid="webgl-render-host"] canvas',
      surface: 'webgl',
    });
    let result: Awaited<ReturnType<typeof stopWheelSubmissionLedger>>;
    let observation: Awaited<ReturnType<typeof observeWheelSubmissionFrames>> | undefined;
    try {
      await native(point, packet);
      observation = await observeWheelSubmissionFrames(page, 240);
    } finally {
      result = await stopWheelSubmissionLedger(page);
    }
    const name = packet.command ? 'plasmid-mouse-zoom' : 'plasmid-mouse-pan';
    const path = info.outputPath(`${name}.json`);
    writeFileSync(path, JSON.stringify({ observation, ...result }));
    await info.attach(name, { path, contentType: 'application/json' });
    assertNativeWheelPackets(result.inputs, [packet]);
    return result;
  };
  const pan = await capture({ deltaY: 3, phase: 0, precise: false });
  expect(pan.frames.every((frame) => frame.zoom === initialZoom)).toBe(true);
  expect(pan.end - pan.start).toBeCloseTo(0.06, 8);
  const panSteps = pan.frames.filter(
    (f) => f.position > pan.start + 0.0001 && f.position < pan.end - 0.0001
  );
  hardwareBudget().atLeast(
    'distinct pan positions per tick',
    new Set(panSteps.map((f) => f.position)).size,
    3
  );
  expect(panSteps.length, 'a coarse mouse tick must present animated pan steps').toBeGreaterThan(0);
  hardwareBudget().atMost('pan input to first frame', panSteps[0].t - pan.inputs[0].t, 33.4);
  const startZoom = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__webglState.zoom
  );
  const zoom = await capture({ deltaY: -3, phase: 0, precise: false, command: true });
  await info.attach('native-builtin-layout-cache', {
    body: JSON.stringify(
      await page.evaluate(() => {
        const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
        return {
          minimumZoomCache: renderer.minimumZoomCache ?? null,
          overlays: renderer
            .getOverlayRegistry()
            .getAll()
            .map((overlay: { id: string }) => overlay.id),
        };
      })
    ),
    contentType: 'application/json',
  });
  expect(zoom.inputs).toHaveLength(1);
  expect(zoom.inputs[0].metaKey).toBe(true);
  const zoomSteps = zoom.frames.filter(
    (f) => f.zoom !== null && f.zoom > startZoom + 0.0001 && f.zoom < startZoom * 1.3 - 0.0001
  );
  hardwareBudget().atLeast(
    'distinct zoom steps per tick',
    new Set(zoomSteps.map((f) => f.zoom)).size,
    3
  );
  expect(
    zoomSteps.length,
    'a coarse Command tick must present animated zoom steps'
  ).toBeGreaterThan(0);
  hardwareBudget().atMost('zoom input to first frame', zoomSteps[0].t - zoom.inputs[0].t, 33.4);
  expect(
    await page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.zoom)
  ).toBeCloseTo(startZoom * 1.3, 8);
  const after = await readNativeWheelDiagnostics(electronApp);
  expect(
    after.reduce((sum, row) => sum + row.mouseForwarded, 0) -
      before.reduce((sum, row) => sum + row.mouseForwarded, 0)
  ).toBe(2);
  await info.attach('plasmid-map-after-pan-and-zoom', {
    body: await viewport.screenshot(),
    contentType: 'image/png',
  });
});

test('native precision fixture delivers finger and momentum to an ordinary DOM scroller', async ({
  page,
  electronApp,
}, info) => {
  test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');
  await page.evaluate(() => {
    const scroller = document.createElement('div');
    scroller.id = 'native-precision-control';
    scroller.style.cssText =
      'position:fixed;left:40px;top:100px;width:500px;height:300px;overflow:auto;z-index:100000;background:white';
    const content = document.createElement('div');
    content.style.height = '2500px';
    content.textContent = 'Native input fixture control';
    scroller.append(content);
    document.body.append(scroller);
    scroller.scrollTop = 300;
    (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs = [];
    scroller.addEventListener('wheel', (event) => {
      (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs.push({
        deltaY: event.deltaY,
        trusted: event.isTrusted,
        clientX: event.clientX,
        clientY: event.clientY,
        timeStamp: event.timeStamp,
        clientX: event.clientX,
        clientY: event.clientY,
      });
    });
  });
  const rect = await page.locator('#native-precision-control').boundingBox();
  if (!rect) throw Error('Missing ordinary DOM control');
  const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare();
  await readNativeWheelDiagnostics(electronApp);
  await native.burst(
    point,
    [
      { deltaY: 0, phase: 1 },
      { deltaY: 6, phase: 4 },
      { deltaY: 4, phase: 4 },
      { deltaY: 2, phase: 4 },
      { deltaY: 0, phase: 8 },
      { deltaY: 0, phase: 0, momentum: 1 },
      { deltaY: 2, phase: 0, momentum: 2 },
      { deltaY: 1, phase: 0, momentum: 2 },
      { deltaY: 0, phase: 0, momentum: 3 },
    ],
    8
  );
  await page.waitForFunction(
    () =>
      document.querySelector('#native-precision-control')!.scrollTop === 315 &&
      (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs.reduce(
        (sum: number, input: { deltaY: number }) => sum + input.deltaY,
        0
      ) === 15,
    undefined,
    { timeout: 150 }
  );
  const receipt = await page.evaluate(() => ({
    scrollTop: document.querySelector('#native-precision-control')!.scrollTop,
    inputs: (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs,
  }));
  const initialNative = await readNativeWheelDiagnostics(electronApp);
  await info.attach('native-precision-fixture-control', {
    body: JSON.stringify({
      point,
      ...receipt,
      native: initialNative,
    }),
    contentType: 'application/json',
  });
  expect(receipt.inputs.every((input: { trusted: boolean }) => input.trusted)).toBe(true);
  expect(
    receipt.inputs.reduce((sum: number, input: { deltaY: number }) => sum + input.deltaY, 0)
  ).toBe(15);
  expect(receipt.scrollTop).toBe(315);

  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs = [];
    document
      .querySelector('#native-precision-control')!
      .addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
  });
  const switches: NativeWheelPacket[] = [];
  for (let cycle = 0; cycle < 12; cycle++) {
    switches.push(
      { deltaY: 1, phase: 1 },
      { deltaY: -1, phase: 4 },
      { deltaY: 0, phase: 8 },
      { deltaY: 1, phase: 0, precise: false },
      { deltaY: -1, phase: 0, precise: false }
    );
  }
  type ControlInput = { deltaY: number; trusted: boolean; clientX: number; clientY: number };
  const expectedSwitchInputs: ControlInput[] = [];
  let switched: ControlInput[] = [];
  let switchedNative: Array<{ seen: number; suppressed: number }> = [];
  let switchSourceTimes: number[] = [];
  const switchDeadline = performance.now() + 15_000;
  const switchTimeRemaining = () => {
    const remaining = switchDeadline - performance.now();
    if (remaining <= 0) throw Error('Native device-unit calibration exceeded 15000 ms');
    return remaining;
  };
  try {
    for (const packet of switches) {
      if (packet.deltaY === 0) continue;
      expectedSwitchInputs.push({
        deltaY: packet.deltaY * (packet.precise === false ? 40 : 1),
        trusted: true,
        clientX: point.x,
        clientY: point.y,
      });
    }
    switchTimeRemaining();
    switchSourceTimes = await native.pacedBurst(point, switches, 20);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs
              .filter((input: { deltaY: number }) => input.deltaY !== 0)
              .map(
                ({ timeStamp: _timeStamp, ...input }: ControlInput & { timeStamp: number }) => input
              )
          ),
        { timeout: switchTimeRemaining() }
      )
      .toEqual(expectedSwitchInputs);
  } finally {
    switched = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__nativePrecisionControlInputs
    );
    switchedNative = await readNativeWheelDiagnostics(electronApp);
    await info.attach('native-precision-device-switch-control', {
      body: JSON.stringify({
        point,
        requested: switches,
        sourceTimes: switchSourceTimes,
        inputs: switched,
        native: switchedNative,
      }),
      contentType: 'application/json',
    });
  }
  expect(switched.filter((e) => Math.abs(e.deltaY) === 40)).toHaveLength(24);
  expect(switched.filter((e: { deltaY: number }) => Math.abs(e.deltaY) === 1)).toHaveLength(24);
  expect(
    switchedNative.reduce((count, row) => count + row.seen, 0) -
      initialNative.reduce((count: number, row: { seen: number }) => count + row.seen, 0)
  ).toBe(switches.length);
  expect(switchedNative.reduce((count, row) => count + row.suppressed, 0)).toBe(0);
  expect(switched.every((e: { trusted: boolean }) => e.trusted)).toBe(true);
  expect(switched.reduce((sum: number, e: { deltaY: number }) => sum + e.deltaY, 0)).toBe(0);

  for (const input of [...receipt.inputs, ...switched]) {
    expect(input).toMatchObject({ clientX: point.x, clientY: point.y });
  }
});

test('native coarse Command zoom animates the wrapped complete genome', async ({
  page,
  electronApp,
}, info) => {
  test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  for (let step = 0; step < 26; step++) await page.keyboard.press('ArrowRight');
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await waitForScreenTrackStillness(page);
  const viewport = page.getByTestId('sequence-scroll-container');
  const rect = await viewport.boundingBox();
  if (!rect || rect.width < 100 || rect.height < 30) throw Error('Missing wrapped genome');
  const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare();
  const startZoom = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
  );
  expect(startZoom).toBeGreaterThan(1);
  expect(startZoom).toBeLessThan(80);
  await startWheelSubmissionLedger(page, {
    canvasSelector: '[data-testid="sequence-canvas-main"]',
    surface: 'wrap',
  });
  let trace: Awaited<ReturnType<typeof stopWheelSubmissionLedger>>;
  let observation: Awaited<ReturnType<typeof observeWheelSubmissionFrames>> | undefined;
  try {
    await native(point, { deltaY: -1, phase: 0, precise: false, command: true });
    observation = await observeWheelSubmissionFrames(page, 300);
  } finally {
    trace = await stopWheelSubmissionLedger(page);
  }
  const endZoom = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
  );
  await info.attach('wrapped-native-mouse-zoom', {
    body: JSON.stringify({ startZoom, endZoom, observation, ...trace }),
    contentType: 'application/json',
  });
  assertNativeWheelPackets(trace.inputs, [{ deltaY: -1, phase: 0, precise: false, command: true }]);
  expect(trace.inputs).toHaveLength(1);
  expect(trace.inputs[0].metaKey).toBe(true);

  expect(trace.inputs[0].deltaY).toBe(-40);
  expect(endZoom).toBeCloseTo(startZoom * 2 ** (40 / 160), 6);
  const steps = trace.frames.filter(
    (frame) => frame.zoom !== null && frame.zoom > startZoom + 1e-5 && frame.zoom < endZoom - 1e-5
  );
  hardwareBudget().atLeast(
    'distinct zoom steps per tick',
    new Set(steps.map((frame) => frame.zoom)).size,
    3
  );
  expect(steps.length, 'a coarse Command tick must present animated zoom steps').toBeGreaterThan(0);
  hardwareBudget().atMost('zoom input to first frame', steps[0].t - trace.inputs[0].t, 33.4);
  for (const frame of trace.frames) expect(frame.wrapPaintPosition).toBe(frame.position);
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  await info.attach('wrapped-after-native-mouse-zoom', {
    body: await viewport.screenshot(),
    contentType: 'image/png',
  });
});

for (const surface of ['wrap', 'nonwrapped-webgl'] as const) {
  test(`native Command and Control wheel zoom both ways on ${surface}`, async ({
    page,
    electronApp,
  }, info) => {
    test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');

    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare();
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    });
    await openDocument(
      page,
      fixturePath(surface === 'wrap' ? 'mg1655Complete' : 'smallCircular'),
      surface === 'wrap' ? 4_641_652 : 2686
    );
    if (surface === 'wrap') {
      const slider = page.getByTestId('sequence-pane-zoom-slider');
      await slider.focus();
      await page.keyboard.press('Home');
      for (let step = 0; step < 26; step++) await page.keyboard.press('ArrowRight');
      await page.evaluate(() =>
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(2_000_001)
      );
      await waitForScreenTrackStillness(page);
    } else {
      await page.waitForFunction(
        () => (window as unknown as DesktopTestWindow).__webglReady === true
      );
      await waitForMapCameraRestore(page);
      await page.evaluate(() => {
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(0.5);
        (window as unknown as DesktopTestWindow).__webglSetViewOffset(0.5);
        (window as unknown as DesktopTestWindow).__webglRequestRender?.();
      });
      await expect
        .poll(() => page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.zoom))
        .toBeCloseTo(0.5, 8);
    }
    const viewport = page
      .getByTestId(surface === 'wrap' ? 'sequence-scroll-container' : 'webgl-render-host')
      .first();
    const rect = await viewport.boundingBox();
    if (!rect) throw Error('Missing zoom viewport');
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const zoom = () =>
      page.evaluate(
        (surface) =>
          surface === 'wrap'
            ? (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
            : (window as unknown as DesktopTestWindow).__webglState.zoom,
        surface
      );
    const receipts = [];
    const zoomBar = await page
      .getByTestId(surface === 'wrap' ? 'sequence-pane-zoom-slider' : 'map-pane-zoom-slider')
      .boundingBox();
    if (!zoomBar) throw Error(`Missing ${surface} zoom bar`);
    const mapZoomBounds =
      surface === 'nonwrapped-webgl'
        ? ((await page.evaluate(() =>
            (
              window as unknown as DesktopTestWindow
            ).__test.workspaceViewer.getWebglCameraZoomBounds()
          )) as { min: number; max: number })
        : null;
    if (
      surface === 'nonwrapped-webgl' &&
      (!mapZoomBounds || mapZoomBounds.max <= mapZoomBounds.min)
    )
      throw Error('Missing live map zoom bounds');
    const routes = ['command', 'control', 'bar'] as const;
    for (const precise of [false, true]) {
      for (const modifier of routes) {
        for (const deltaY of [-1, 1]) {
          if (modifier === 'bar' && surface === 'wrap') await waitForScreenTrackStillness(page);
          const startZoom = await zoom();
          const packet = {
            deltaY,
            phase: precise ? 1 : 0,
            precise,
            command: modifier === 'command',
            control: modifier === 'control',
          };
          const inputPoint =
            modifier === 'bar'
              ? { x: zoomBar!.x + zoomBar!.width / 2, y: zoomBar!.y + zoomBar!.height / 2 }
              : point;
          const centerAnchor =
            modifier === 'bar' && surface === 'wrap'
              ? await page.evaluate(() => {
                  const w = window as unknown as DesktopTestWindow;
                  const sc = document.querySelector<HTMLElement>(
                    '[data-testid="sequence-scroll-container"]'
                  )!;
                  const rect = sc.getBoundingClientRect();

                  const point = {
                    x: Math.trunc(rect.left + rect.width / 2),
                    y: Math.trunc(rect.top + rect.height / 2),
                  };
                  return { ...point, bp: w.__harnessAnchor.zoomBpAt(point.x, point.y) };
                })
              : null;
          await startWheelSubmissionLedger(page, {
            canvasSelector:
              surface === 'wrap'
                ? '[data-testid="sequence-canvas-main"]'
                : '[data-testid="webgl-render-host"] canvas',
            surface: surface === 'wrap' ? 'wrap' : 'webgl',
            mapZoomSliderSelector:
              surface === 'nonwrapped-webgl' ? '[data-testid="map-pane-zoom-slider"]' : undefined,
          });
          let trace: Awaited<ReturnType<typeof stopWheelSubmissionLedger>>;
          let observation: Awaited<ReturnType<typeof observeWheelSubmissionFrames>> | undefined;
          try {
            await native(inputPoint, packet);
            if (precise) await native(inputPoint, { ...packet, deltaY: 0, phase: 8 });
            observation = await observeWheelSubmissionFrames(page, 240);
          } finally {
            trace = await stopWheelSubmissionLedger(page);
          }
          const endZoom = await zoom();
          receipts.push({
            precise,
            modifier,
            deltaY,
            startZoom,
            endZoom,
            centerAnchor,
            observation,
            ...trace,
          });

          writeFileSync(
            info.outputPath('native-zoom-route-receipts.json'),
            JSON.stringify(receipts)
          );
          await info.attach(`${surface}-${precise ? 'precise' : 'coarse'}-${modifier}-${deltaY}`, {
            body: JSON.stringify(receipts.at(-1)),
            contentType: 'application/json',
          });
          assertNativeWheelPackets(
            trace.inputs,
            precise ? [packet, { ...packet, deltaY: 0, phase: 8 }] : [packet]
          );
          const inputs = trace.inputs.filter((input) => input.deltaY !== 0);
          expect(inputs, 'one native packet must reach the viewer exactly once').toHaveLength(1);
          if (modifier === 'bar') {
            expect(inputs[0].metaKey || inputs[0].ctrlKey).toBe(false);
            if (surface === 'wrap') {
              expect(
                centerAnchor!.bp,
                'the zoom bar has a scientific center anchor'
              ).not.toBeNull();
              expect(
                await page.evaluate(
                  ({ x, y }) =>
                    (window as unknown as DesktopTestWindow).__harnessAnchor.zoomBpAt(x, y),
                  centerAnchor!
                ),
                'ordinary zoom-bar input preserves the same center base'
              ).toBe(centerAnchor!.bp);
            }
          } else expect(inputs[0][modifier === 'command' ? 'metaKey' : 'ctrlKey']).toBe(true);
          const pixels = deltaY * (precise ? 1 : 40);
          expect(inputs[0].deltaY).toBe(pixels);
          const factor =
            surface === 'wrap'
              ? 2 ** (-pixels / 160)
              : Math.exp(Math.max(-Math.log(1.3), Math.min(Math.log(1.3), -pixels * 0.008)));
          expect(endZoom).toBeCloseTo(startZoom * factor, 6);
          if (mapZoomBounds && modifier === 'bar') {
            const changedFrames = trace.frames.filter(
              (frame) => frame.zoom !== null && Math.abs(frame.zoom - startZoom) > 1e-5
            );
            expect(changedFrames.length).toBeGreaterThan(0);
            for (const frame of changedFrames) {
              const expectedThumb =
                1 -
                Math.log10(mapZoomBounds.max / frame.zoom!) /
                  Math.log10(mapZoomBounds.max / mapZoomBounds.min);
              expect(
                frame.mapZoomSliderValue,
                'the thumb follows the submitted camera pose before wheel settling'
              ).toBeCloseTo(expectedThumb, 6);
            }
          }
          if (!precise) {
            const lo = Math.min(startZoom, endZoom),
              hi = Math.max(startZoom, endZoom);
            const steps = trace.frames.filter(
              (frame) => frame.zoom !== null && frame.zoom > lo + 1e-5 && frame.zoom < hi - 1e-5
            );
            hardwareBudget().atLeast(
              'distinct zoom steps per tick',
              new Set(steps.map((frame) => frame.zoom)).size,
              3
            );
            expect(
              steps.length,
              'a coarse wheel tick must present animated zoom steps'
            ).toBeGreaterThan(0);
            hardwareBudget().atMost('zoom input to first frame', steps[0].t - inputs[0].t, 33.4);
          }
          if (surface === 'wrap')
            for (const frame of trace.frames) expect(frame.wrapPaintPosition).toBe(frame.position);
        }
      }
    }
  });
}

for (const surface of ['wrap', 'nonwrapped-webgl'] as const) {
  test(`native mouse ticks animate and precise scrolling has no easing debt on ${surface}`, async ({
    page,
    electronApp,
  }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare();
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    });
    await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
    if (surface === 'wrap') {
      await page.evaluate(() =>
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(2_000_001)
      );
      await waitForScreenTrackStillness(page);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const w = window as unknown as DesktopTestWindow;
            const sc = document.querySelector<HTMLElement>(
              '[data-testid="sequence-scroll-container"]'
            )!;
            const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
            const anchor = w.__sequenceViewerDiagnostics.viewportAnchor();
            const requestedRowVisible = geometry.rows.some((row: any) => {
              const distance =
                (((2_000_000 - row.startPos) % geometry.summary.seqLength) +
                  geometry.summary.seqLength) %
                geometry.summary.seqLength;
              const y = row.paintedTracks.sequenceY + row.paintedSequenceHeight / 2 - sc.scrollTop;
              return distance < geometry.summary.cpr && y >= 0 && y < sc.clientHeight;
            });
            return (
              requestedRowVisible &&
              !anchor.zooming &&
              !anchor.presentationPending &&
              anchor.scrollTop === sc.scrollTop &&
              w.__canvasLastDrawnFrame?.scrollTop === sc.scrollTop
            );
          })
        )
        .toBe(true);
    } else {
      await page.waitForFunction(
        () => (window as unknown as DesktopTestWindow).__webglReady === true
      );

      await waitForMapCameraRestore(page);
      await page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        w.__test.workspaceViewer.setWebglCameraZoom(4);
        w.__webglSetViewOffset(0.5);
        w.__webglRequestRender?.();
      });
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      await expect
        .poll(() => page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.zoom))
        .toBeCloseTo(4, 8);
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.viewOffset)
        )
        .toBe(0.5);
    }
    const viewport =
      surface === 'wrap'
        ? page.getByTestId('sequence-scroll-container')
        : page.getByTestId('webgl-render-host').first();
    const rect = await viewport.boundingBox();
    if (!rect || rect.width <= 100 || rect.height <= 30)
      throw Error('Missing live native viewport');
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const initialNative = await readNativeWheelDiagnostics(electronApp);
    const ledgerOptions = {
      canvasSelector:
        surface === 'wrap'
          ? '[data-testid="sequence-canvas-main"]'
          : '[data-testid="webgl-render-host"] canvas',
      surface: surface === 'wrap' ? ('wrap' as const) : ('webgl' as const),
    };
    await startWheelSubmissionLedger(page, ledgerOptions);
    let mouse: any;
    let mouseObservation: Awaited<ReturnType<typeof observeWheelSubmissionFrames>> | undefined;
    try {
      await native(point, { deltaY: 3, phase: 0, precise: false });
      mouseObservation = await observeWheelSubmissionFrames(page, 240);
    } finally {
      mouse = await stopWheelSubmissionLedger(page);
    }
    const delta = surface === 'wrap' ? 120 : 0.03;
    const positions = mouse.frames.map((frame: any) => frame.position - mouse.start);
    const afterMouse = await readNativeWheelDiagnostics(electronApp);
    await info.attach('native-mouse-animation', {
      body: JSON.stringify({
        surface,
        ...mouse,
        observation: mouseObservation,
        nativeBefore: initialNative,
        nativeAfter: afterMouse,
      }),
      contentType: 'application/json',
    });
    assertNativeWheelPackets(mouse.inputs, [{ deltaY: 3, phase: 0, precise: false }]);
    expect(
      mouse.end - mouse.start,
      'native mouse distance must match Chromium pixel conversion'
    ).toBeCloseTo(delta, surface === 'wrap' ? 0 : 6);
    hardwareBudget().atLeast(
      'a mouse tick must contain intermediate submitted GPU frames',
      positions.filter((offset: number) => offset > delta * 0.02 && offset < delta * 0.95).length,
      2
    );
    const firstMotion = mouse.frames.find(
      (frame: any) => Math.abs(frame.position - mouse.start) > delta * 0.001
    );
    expect(firstMotion, 'native mouse input must reach the real scientific canvas').toBeDefined();
    hardwareBudget().atMost(
      'first mouse motion reaches a GPU frame within two refreshes',
      firstMotion.t - mouse.inputs[0].t,
      33.4
    );
    if (surface === 'wrap') {
      for (const frame of mouse.frames)
        expect(
          frame.wrapPaintPosition,
          'Wrap GPU submission must paint the live DOM scroll position'
        ).toBe(frame.position);
    }
    expect(
      afterMouse.reduce((sum: number, row: any) => sum + (row.mouseForwarded ?? 0), 0) -
        initialNative.reduce((sum: number, row: any) => sum + (row.mouseForwarded ?? 0), 0)
    ).toBe(1);
    await info.attach(`native-${surface}-after-mouse`, {
      body: await viewport.screenshot(),
      contentType: 'image/png',
    });

    const beforePrecision = await page.evaluate(
      (surface) =>
        surface === 'wrap'
          ? document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!
              .scrollTop
          : (window as unknown as DesktopTestWindow).__webglState.viewOffset,
      surface
    );
    await startWheelSubmissionLedger(page, ledgerOptions);
    const precisionPackets = [
      { deltaY: 0, phase: 1 },
      { deltaY: 6, phase: 4 },
      { deltaY: 4, phase: 4 },
      { deltaY: 2, phase: 4 },
      { deltaY: 0, phase: 8 },
      { deltaY: 0, phase: 0, momentum: 1 },
      { deltaY: 2, phase: 0, momentum: 2 },
      { deltaY: 1, phase: 0, momentum: 2 },
      { deltaY: 0, phase: 0, momentum: 3 },
    ];
    await native.burst(point, precisionPackets, 8);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    const afterPrecision = await page.evaluate(
      (surface) =>
        surface === 'wrap'
          ? document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!
              .scrollTop
          : (window as unknown as DesktopTestWindow).__webglState.viewOffset,
      surface
    );
    const idleSample = await page.evaluateHandle(
      (surface) => () =>
        surface === 'wrap'
          ? document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!
              .scrollTop
          : (window as unknown as DesktopTestWindow).__webglState.viewOffset,
      surface
    );
    const idleObservation = await observeAnimationFrames(page, idleSample, 100);
    const afterIdle = await page.evaluate(
      (surface) =>
        surface === 'wrap'
          ? document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!
              .scrollTop
          : (window as unknown as DesktopTestWindow).__webglState.viewOffset,
      surface
    );
    const precisionTrace = await stopWheelSubmissionLedger(page);
    await info.attach('native-finger-and-momentum', {
      body: JSON.stringify({
        ...precisionTrace,
        idleObservation,
        nativeAfter: await readNativeWheelDiagnostics(electronApp),
      }),
      contentType: 'application/json',
    });
    assertNativeWheelPackets(precisionTrace.inputs, precisionPackets);
    expect(afterPrecision - beforePrecision).toBeCloseTo(
      surface === 'wrap' ? 15 : 0.00375,
      surface === 'wrap' ? 0 : 6
    );
    expect(afterIdle).toBe(afterPrecision);
    expect(
      idleObservation.frames.every(({ state }) => state === afterPrecision),
      'precision must leave no easing debt anywhere in the full observation window'
    ).toBe(true);

    const capture = async (
      label: string,
      packets: Parameters<typeof native.burst>[1],
      interval: number
    ) => {
      await startWheelSubmissionLedger(page, ledgerOptions);
      let trace;
      let observation: Awaited<ReturnType<typeof observeWheelSubmissionFrames>> | undefined;
      try {
        await native.burst(point, packets, interval);
        observation = await observeWheelSubmissionFrames(page, 240);
      } finally {
        trace = await stopWheelSubmissionLedger(page);
      }
      await info.attach(label, {
        body: JSON.stringify({ observation, ...trace }),
        contentType: 'application/json',
      });
      assertNativeWheelPackets(trace.inputs, packets, { preserveDirectionChanges: true });
      return trace;
    };
    const interruption = await capture(
      'native-mouse-to-precision',
      [
        { deltaY: 3, phase: 0, precise: false },
        { deltaY: 6, phase: 1 },
        { deltaY: 0, phase: 8 },
      ],
      8
    );
    const takeover = interruption.inputs.find((event) => event.deltaY === 6 && event.trusted);
    expect(
      takeover,
      'the trusted browser takeover packet retains the validated native delta'
    ).toBeDefined();
    expect(
      interruption.end - takeover!.position,
      'fresh precision cancels all unfinished mouse motion'
    ).toBeCloseTo(surface === 'wrap' ? 6 : 0.0015, surface === 'wrap' ? 0 : 6);

    const precisionThenMouse = await capture(
      'native-precision-to-mouse',
      [
        { deltaY: 6, phase: 1 },
        { deltaY: 0, phase: 8 },
        { deltaY: 3, phase: 0, precise: false },
      ],
      1
    );
    expect(
      precisionThenMouse.end - precisionThenMouse.start,
      'queued precise distance survives a fresh mouse tick'
    ).toBeCloseTo(surface === 'wrap' ? 126 : 0.0315, surface === 'wrap' ? 0 : 6);

    const reversals = await capture(
      'native-mouse-reversals',
      [
        ...Array.from({ length: 4 }, () => ({ deltaY: 1, phase: 0, precise: false })),
        ...Array.from({ length: 6 }, () => ({ deltaY: -1, phase: 0, precise: false })),
        ...Array.from({ length: 2 }, () => ({ deltaY: 1, phase: 0, precise: false })),
      ],
      8
    );
    const verticalInputs = reversals.inputs.filter((input) => input.deltaY !== 0);
    const directionChanges = verticalInputs.filter(
      (input, index) =>
        index > 0 && Math.sign(input.deltaY) !== Math.sign(verticalInputs[index - 1].deltaY)
    );
    expect(directionChanges).toHaveLength(2);
    for (const input of directionChanges) {
      const firstFrame = reversals.frames.find(
        (frame) => frame.t > input.t && Math.abs(frame.position - input.position) > 1e-10
      );
      expect(firstFrame, 'a direction change must reach a submitted frame').toBeDefined();
      hardwareBudget().atMost(
        'fresh intent moves the camera within one frame budget',
        firstFrame!.t - input.t,
        33.4
      );
      expect(
        Math.sign(firstFrame!.position - input.position),
        'the first eligible frame follows fresh intent instead of repaying the old target'
      ).toBe(Math.sign(input.deltaY));
    }
    expect(
      reversals.end - directionChanges[1].position,
      'the final uninterrupted direction keeps both mouse ticks'
    ).toBeCloseTo(surface === 'wrap' ? 80 : 0.02, surface === 'wrap' ? 0 : 6);
    await info.attach(`native-${surface}-settled`, {
      body: await viewport.screenshot(),
      contentType: 'image/png',
    });
    expect(errors).toEqual([]);
  });
}

test('large wheel packets and reversals preserve smooth viewport bands', async ({
  page,
  nativeWheel,
}, info) => {
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  const receipt = await recordZoomMotion(page, async (point) => {
    await page.mouse.move(point.x, point.y);
    await page.keyboard.down('ControlOrMeta');
    for (let i = 0; i < 8; i++) {
      await nativeWheel(point, { deltaY: i < 4 ? 24 : -24, phase: i === 0 ? 1 : 4, command: true });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
    }
    await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
    await page.keyboard.up('ControlOrMeta');
  });
  await info.attach('large-wheel-anchor', {
    body: JSON.stringify(receipt),
    contentType: 'application/json',
  });
  console.log(
    'large wheel motion',
    JSON.stringify({ ...receipt, samples: receipt.samples.length })
  );
  assertStableZoomMotion(receipt);
});

test('fractional trackpad packets change the live zoom without visible scale quantization', async ({
  page,
  fractionalWheel,
}, info) => {
  await openDocument(page, fixturePath('smallCircular'), 2686);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      1300
    )
  );
  const receipt = await fractionalWheel(4, (gesture) =>
    recordZoomMotion(page, (point) => gesture(point, Array<number>(20).fill(0.25)))
  );
  await info.attach('fractional-wheel-zoom', {
    body: JSON.stringify(receipt),
    contentType: 'application/json',
  });
  const live = receipt.samples.filter((sample) => sample.t < receipt.inputEnd);
  const changes = live
    .slice(1)
    .map((sample, index) => Math.abs(sample.charWidth - live[index].charWidth));
  const expected = receipt.samples[0].charWidth * 2 ** (-(20 * 0.25) / 160);
  expect(receipt.liveZooms).toBeGreaterThanOrEqual(10);
  expect(Math.max(...changes), 'small packets should retain subpixel visual steps').toBeLessThan(
    0.12
  );
  expect(receipt.samples.at(-1)!.charWidth).toBeCloseTo(expected, 2);
  expect(receipt.maxDrift).toBe(0);
  expect(receipt.maxAnchorYDrift).toBeLessThanOrEqual(1);
  expect(receipt.stalePaints).toBe(0);
  expect(receipt.emptyPaints).toBe(0);
});

tallDpr2(
  'inward wrap morph keeps distant CDS rows moving continuously on the GPU',
  async ({ page, fractionalWheel }, info) => {
    await expect
      .poll(() => page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]))
      .toEqual([1200, 1400, 2]);
    await openDocument(page, fixturePath('smallCircular'), 2686);

    const startZoom = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
      const zoom = (w.__canvasContentReport.zoomLevel * geometry.config.wrapCapacity) / 61.5;
      return Number((Math.round(zoom / 0.2) * 0.2).toFixed(1));
    });
    await page.getByTestId('sequence-pane-zoom-slider').fill(String(startZoom));
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
        )
      )
      .toBeCloseTo(startZoom, 6);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.layoutGeometry()
              .summary.cpr
        )
      )
      .toBe(61);
    await page.evaluate(() =>
      (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(505)
    );
    await waitForScreenTrackStillness(page);
    const receipt = await fractionalWheel(5, (gesture) =>
      recordZoomMotion(page, (point) => gesture(point, Array<number>(16).fill(-0.4)), {
        anchorBp: 700,
        settleMs: 600,
      })
    );
    const steps = receipt.samples.slice(1).flatMap((sample, index) => {
      const previous = receipt.samples[index];
      if (!sample.paintMatchesState || !previous.paintMatchesState) return [];
      const prior = new Map(previous.distalBands.map((row) => [row.slot, row]));
      return sample.distalBands.flatMap((row) => {
        const before = prior.get(row.slot);
        return before && before.stripe === row.stripe
          ? [
              {
                slot: row.slot,
                dy: row.y - before.y,
                stripeHeightChange: row.stripeHeight - before.stripeHeight,
                gapBefore: before.gap,
                gapAfter: row.gap,
                stripeInsetAfter: row.stripeInset,
                dt: sample.t - previous.t,
                cprBefore: previous.cpr,
                cprAfter: sample.cpr,
                naturalChange: row.naturalHeight - before.naturalHeight,
                lanesBefore: before.lanes,
                lanesAfter: row.lanes,
              },
            ]
          : [];
      });
    });
    const motionPath = info.outputPath('native-inward-distal-row-frames.json');
    writeFileSync(motionPath, JSON.stringify({ startZoom, receipt, steps }));
    await info.attach('native-inward-distal-row-frames', {
      path: motionPath,
      contentType: 'application/json',
    });
    const presented = steps.filter((step) => step.dt <= 20);
    console.log(
      'native inward distal motion',
      JSON.stringify({
        wheelEvents: receipt.wheelEvents,
        liveZooms: receipt.liveZooms,
        cprs: [...new Set(receipt.samples.map((sample) => sample.cpr))],
        maxPresentedStep: Math.max(0, ...presented.map((step) => Math.abs(step.dy))),
        maxAllStep: Math.max(0, ...steps.map((step) => Math.abs(step.dy))),
        maxStripeStep: Math.max(0, ...steps.map((step) => Math.abs(step.stripeHeightChange))),
        maxGapMs: Math.max(0, ...steps.map((step) => step.dt)),
        maxDrift: receipt.maxDrift,
        worst: steps.slice().sort((a, b) => Math.abs(b.dy) - Math.abs(a.dy))[0],
        worstPresented: presented
          .slice()
          .sort((a, b) => Math.abs(b.dy) - Math.abs(a.dy))
          .slice(0, 5),
      })
    );
    expect(receipt.wheelEvents).toBe(16);
    expect(receipt.liveZooms).toBeGreaterThan(10);
    expect(steps.some((step) => step.cprBefore !== step.cprAfter)).toBe(true);
    expect(presented.length).toBeGreaterThan(20);
    assertSettledTrackAccommodation(receipt, 65);
    const labelGrowth = steps.filter(
      (step) =>
        step.cprBefore > step.cprAfter &&
        step.lanesAfter > step.lanesBefore &&
        step.naturalChange > 15
    );
    expect(labelGrowth, 'the gesture must reveal the extra annotation lane').not.toEqual([]);
    expect(
      labelGrowth.every((step) => step.gapAfter <= step.gapBefore + 0.5),
      'revealing an annotation must not add an empty gap'
    ).toBe(true);
    expect(receipt.maxDrift).toBe(0);
    expect(receipt.stalePaints).toBe(0);
    expect(receipt.emptyPaints).toBe(0);

    const scientific = await fractionalWheel(5, (gesture) =>
      recordScientificFrames(page, () =>
        gesture(
          receipt.point,
          Array.from({ length: 32 }, (_, i) => (i < 16 ? 0.2 : -0.2))
        )
      )
    );
    const scientificPath = info.outputPath('inward-lane-scientific-frame-receipt.json.gz');
    writeFileSync(scientificPath, gzipSync(JSON.stringify(scientific)));
    await info.attach('inward-lane-scientific-frame-receipt', {
      path: scientificPath,
      contentType: 'application/gzip',
    });
    expect(scientific.frames.length).toBeGreaterThan(20);
    expect(
      scientific.frames.flatMap((frame: any) =>
        frame.rows.filter((row: any) => row.expectsScientificPixels)
      ).length
    ).toBeGreaterThan(20);
    expect(scientific.errors).toEqual([]);
    expect(scientific.staleFrames).toEqual([]);
    expect(scientific.missingRows).toEqual([]);
    expect(scientific.emptyRows).toEqual([]);
  }
);

async function observeNativeWheelDelivery(page: Page) {
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__nativeWheelSeen = [];
    window.addEventListener(
      'wheel',
      (event) => {
        (window as unknown as DesktopTestWindow).__nativeWheelSeen.push({
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          trusted: event.isTrusted,
          momentum: (event as WheelEvent & { momentum?: boolean }).momentum === true,
          prevented: event.defaultPrevented,
          nativeSequenceWheel: (event as any).nativeSequenceWheel ?? null,
          x: event.clientX,
          y: event.clientY,
        });
      },
      { capture: true }
    );
  });
}

test('releasing Command consumes the remaining zoom-wheel momentum without scrolling the sequence', async ({
  page,
  electronApp,
}, info) => {
  const nativeWheel = await createNativeWheelInput(electronApp, info);
  await nativeWheel.prepare();
  await openDocument(page, fixturePath('smallCircular'), 2686);
  for (let i = 0; i < 3; i++) await page.getByTestId('toolbar-zoom-out').click();
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      1300
    )
  );

  await waitForScreenTrackStillness(page);
  await readNativeWheelDiagnostics(electronApp);
  await observeNativeWheelDelivery(page);
  const tail = Array.from(
    { length: 10 },
    (_, i): NativeWheelPacket => ({
      deltaY: -8,
      phase: 0,
      momentum: i === 0 ? 1 : 2,
    })
  );
  const receipt = await recordZoomMotion(page, async (point) => {
    await page.mouse.move(point.x, point.y);
    await page.keyboard.down('ControlOrMeta');
    for (let i = 0; i < 6; i++) {
      await nativeWheel(point, { deltaY: -8, phase: i === 0 ? 1 : 4, command: true });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
    }
    await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
    await page.keyboard.up('ControlOrMeta');
    for (const [i, packet] of tail.entries()) {
      if (i === 6) {
        const observationEnd = await page.evaluate(
          () =>
            performance.now() -
            (window as unknown as DesktopTestWindow).__wrappedZoomMotion.started +
            400
        );
        await page.waitForFunction(
          (end) =>
            (window as unknown as DesktopTestWindow).__wrappedZoomMotion.samples.at(-1)?.t >= end,
          observationEnd
        );
      }
      await nativeWheel(point, packet);
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
    }
    await nativeWheel(point, { deltaY: 0, phase: 0, momentum: 3 });
  });
  await info.attach('command-release-wheel-tail', {
    body: JSON.stringify(receipt),
    contentType: 'application/json',
  });
  expect(receipt.liveZooms, 'native phased events must actually zoom the product').toBeGreaterThan(
    1
  );
  const packets = await readNativeWheelDiagnostics(electronApp);
  const delivered: (NativeWheelReceiptInput & { prevented: boolean })[] = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__nativeWheelSeen
  );
  await info.attach('command-release-native-wheel', {
    body: JSON.stringify({ packets, delivered }),
    contentType: 'application/json',
  });
  expect(packets.reduce((count: number, row: { seen: number }) => count + row.seen, 0)).toBe(18);
  expect(
    packets.reduce(
      (count: number, row: { preciseForwarded: number }) => count + row.preciseForwarded,
      0
    )
  ).toBe(18);
  expect(
    packets.some(
      (row: { seen: number; momentum: number }) => row.seen === 18 && row.momentum === 8
    ),
    'AppKit observed the terminal momentum phase after all ten moving inputs'
  ).toBe(true);
  const momentum = delivered.filter((event) => event.momentum && event.deltaY !== 0);
  assertNativeWheelPackets(momentum, tail, { preserveDirectionChanges: true });
  expect(
    momentum.every((event) => event.prevented),
    'the viewer consumed the complete trusted zoom tail'
  ).toBe(true);
  expect(receipt.maxDrift).toBe(0);
  expect(receipt.maxAnchorYDrift).toBeLessThanOrEqual(1);
  expect(receipt.stalePaints).toBe(0);
  expect(receipt.emptyPaints).toBe(0);
  const sc = page.getByTestId('sequence-scroll-container');
  const before = await sc.evaluate((node) => node.scrollTop);

  const freshScroll = async (deltaY: number) => {
    const rect = await sc.boundingBox();
    if (!rect) throw Error('Missing sequence viewport for the fresh scroll gesture');
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    await nativeWheel(point, { deltaY, phase: 1 });
    await nativeWheel(point, { deltaY: 0, phase: 8 });
  };
  await freshScroll(-80);
  await expect.poll(() => sc.evaluate((node) => node.scrollTop)).toBeLessThan(before - 5);
  const afterNewScroll = await sc.evaluate((node) => node.scrollTop);
  await freshScroll(80);
  await expect
    .poll(() => sc.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(afterNewScroll + 5);
});

test('annotation rows reach full height during the live zoom preview', async ({
  page,
  nativeWheel,
}, info) => {
  await openDocument(page, fixturePath('zoomLaneMorphCircular'), 2000);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      81
    )
  );
  const receipt = await recordZoomMotion(
    page,
    async (point) => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');

      await nativeWheel(point, { deltaY: 160, phase: 1, command: true });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { anchorBp: 80, settleMs: 650 }
  );
  const receiptPath = info.outputPath('live-annotation-lane-morph.json');
  writeFileSync(receiptPath, JSON.stringify(receipt));
  await info.attach('live-annotation-lane-morph', {
    path: receiptPath,
    contentType: 'application/json',
  });
  const finalGeneNames = receipt.samples
    .at(-1)!
    .annotationSegments.filter((segment) => segment.slot === 0)
    .map((segment) => (segment as typeof segment & { name: string }).name);
  expect(finalGeneNames).toEqual(
    expect.arrayContaining(['laneA', 'laneB', 'laneC', 'laneD', 'laneE'])
  );
  const heights = receipt.samples
    .map((sample) => sample.annotationBandHeight)
    .filter((value): value is number => value !== null);
  const span = Math.max(...heights) - Math.min(...heights);
  const lastChange = receipt.samples.slice(1).reduce((last, sample, index) => {
    const previous = receipt.samples[index];
    return sample.annotationBandHeight !== null &&
      previous.annotationBandHeight !== null &&
      Math.abs(sample.annotationBandHeight - previous.annotationBandHeight) > 0.25
      ? sample.t
      : last;
  }, 0);
  console.log(
    'live lane morph',
    JSON.stringify({
      span,
      inputEnd: receipt.inputEnd,
      lastChange,
      samples: receipt.samples.length,
    })
  );
  expect(span, 'the test must exercise a real lane resize').toBeGreaterThanOrEqual(12);
  hardwareBudget().atMost(
    'lane resize must finish during the preview',
    lastChange - receipt.inputEnd,
    100
  );
  for (const sample of receipt.samples) {
    if (sample.annotationBandHeight !== null && sample.naturalAnnotationBandHeight !== null)
      expect(
        sample.annotationBandHeight + 0.01,
        'current annotations need their full height'
      ).toBeGreaterThanOrEqual(sample.naturalAnnotationBandHeight);
  }
  expect(receipt.stalePaints).toBe(0);
  expect(receipt.emptyPaints).toBe(0);
  expect(receipt.missingViewportRows).toBe(0);
  expect(receipt.outsideViewportRows).toBe(0);
});

test('desktop zoom control reaches its target during input and leaves no zoom tail', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await waitForScreenTrackStillness(page);
  const startingCharWidth = await page.evaluate(
    () =>
      (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.layoutGeometry().config
        .charWidth
  );
  await page.getByTestId('toolbar-zoom-out').click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.layoutGeometry()
            .config.charWidth
      )
    )
    .toBeCloseTo(startingCharWidth / 1.1, 2);
  await waitForScreenTrackStillness(page);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  const receipt = await recordZoomMotion(
    page,
    async () => {
      const box = await slider.boundingBox();
      if (!box) throw Error('Missing sequence zoom slider');
      await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    },
    { centerControl: true, settleMs: 550 }
  );
  const zoomAtRelease = receipt.samples.filter((sample) => sample.t <= receipt.inputEnd).at(-1);
  const zoomAtEnd = receipt.samples.at(-1);
  const lastChangeLag = receipt.samples
    .slice(1)
    .reduce(
      (last, sample, index) =>
        Math.abs(sample.charWidth - receipt.samples[index].charWidth) > 0.000001
          ? sample.t - receipt.inputEnd
          : last,
      Number.NEGATIVE_INFINITY
    );
  await info.attach('desktop-zoom-control-response', {
    body: JSON.stringify({ receipt, zoomAtRelease, zoomAtEnd, lastChangeLag }),
    contentType: 'application/json',
  });
  expect(zoomAtRelease).toBeDefined();
  expect(zoomAtEnd).toBeDefined();
  expect(zoomAtRelease!.charWidth).toBeGreaterThan(receipt.samples[0].charWidth * 1.25);
  expect(zoomAtEnd!.charWidth).toBeCloseTo(zoomAtRelease!.charWidth, 6);
  hardwareBudget().atMost('zoom control must stop when input stops', lastChangeLag, 50);
  expect(receipt.maxDrift).toBe(0);
  expect(receipt.stalePaints).toBe(0);
});

test('wrapped ruler and row repack finish together after live zoom', async ({
  page,
  nativeWheel,
}, info) => {
  await openDocument(page, fixturePath('smallCircular'), 2686);
  await page.getByTestId('toolbar-zoom-out').click();
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      1300
    )
  );
  const receipt = await recordZoomMotion(
    page,
    async (point) => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      await nativeWheel(point, { deltaY: 80, phase: 1, command: true });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { settleMs: 650 }
  );
  const lastChange = (field: 'rowHeight' | 'rulerOffset') =>
    receipt.samples.slice(1).reduce((last, sample, index) => {
      const before = receipt.samples[index][field];
      const after = sample[field];
      return before !== null && after !== null && Math.abs(after - before) > 0.25 ? sample.t : last;
    }, 0);
  const rowEnd = lastChange('rowHeight');
  const rulerEnd = lastChange('rulerOffset');
  const zoomEnd = receipt.samples
    .slice(1)
    .reduce(
      (last, sample, index) =>
        sample.charWidth !== receipt.samples[index].charWidth ? sample.t : last,
      0
    );
  await info.attach('native-ruler-row-motion', {
    body: JSON.stringify({ rowEnd, rulerEnd, inputEnd: receipt.inputEnd, receipt }),
    contentType: 'application/json',
  });
  console.log(
    'native ruler motion',
    JSON.stringify({
      rowEnd,
      rulerEnd,
      zoomEnd,
      inputEnd: receipt.inputEnd,
      lastZoomWheelAt: receipt.lastZoomWheelAt,
    })
  );
  expect(rowEnd).toBeGreaterThan(0);
  expect(rulerEnd).toBe(rowEnd);
  expect(rulerEnd - zoomEnd).toBeLessThanOrEqual(80);
  expect(receipt.maxDrift).toBe(0);
  expect(receipt.maxAnchorYDrift).toBeLessThanOrEqual(1);
  expect(receipt.stalePaints).toBe(0);
  expect(receipt.emptyPaints).toBe(0);
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
});

for (const input of ['wheel', 'keyboard'] as const)
  for (const detail of [true, false]) {
    test(`vertical track accommodation finishes promptly on complete MG1655 at ${detail ? 'detail' : 'feature'} zoom with ${input} input`, async ({
      page,
      nativeWheel,
    }, info) => {
      test.skip(true, 'Track accommodation takes 76–84 ms on shared runners with a 73 ms budget.');
      test.setTimeout(180_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
      const slider = page.getByTestId('sequence-pane-zoom-slider');
      if (detail) {
        await slider.fill('100');
        await expect
          .poll(() =>
            page.evaluate(
              () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
            )
          )
          .toBeCloseTo(100, 10);
      } else {
        await slider.focus();
        await page.keyboard.press('End');

        await slider.press('Home');
        await expect
          .poll(() =>
            page.evaluate(
              () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
            )
          )
          .toBeCloseTo(0.2, 10);
        for (let step = 0; step < 50; step++) {
          await slider.press('ArrowRight');
          const zoom = Number(await slider.inputValue());
          await expect
            .poll(() =>
              page.evaluate(
                () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
              )
            )
            .toBeCloseTo(zoom, 10);
          const lod = await page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.layoutGeometry()
                .config.lodLevel
          );
          if (lod === 'detail') {
            await slider.press('ArrowLeft');
            break;
          }
        }
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (
                  window as unknown as DesktopTestWindow
                ).__sequenceViewerDiagnostics.layoutGeometry().config.lodLevel
            )
          )
          .toBe('feature');
      }
      const anchorBp = detail ? 254 : 270254;
      await page.evaluate(
        (bp) =>
          (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(bp + 1),
        anchorBp
      );
      await waitForScreenTrackStillness(page);
      if (input === 'wheel' && !detail) {
        let lastNavigationObservation: unknown;
        try {
          await expect
            .poll(async () => {
              const observation = await page.evaluate((anchorBp) => {
                const w = window as unknown as DesktopTestWindow;
                const sc = document.querySelector<HTMLElement>(
                  '[data-testid="sequence-scroll-container"]'
                )!;
                const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
                const anchor = w.__sequenceViewerDiagnostics.viewportAnchor();
                const requestedRowVisible = geometry.rows.some((row: any) => {
                  const distance =
                    (((anchorBp - row.startPos) % geometry.summary.seqLength) +
                      geometry.summary.seqLength) %
                    geometry.summary.seqLength;
                  const y =
                    row.paintedTracks.sequenceY + row.paintedSequenceHeight / 2 - sc.scrollTop;
                  return distance < geometry.summary.cpr && y > 20 && y < sc.clientHeight - 20;
                });
                return {
                  requestedRowVisible,
                  zooming: anchor.zooming,
                  presentationPending: anchor.presentationPending,
                  viewportMatches: anchor.scrollTop === sc.scrollTop,
                  paintedMatches: w.__canvasLastDrawnFrame?.scrollTop === sc.scrollTop,
                  anchor,
                  domScrollTop: sc.scrollTop,
                  painted: w.__canvasLastDrawnFrame,
                  rows: geometry.rows,
                };
              }, anchorBp);
              lastNavigationObservation = observation;
              return observation;
            })
            .toMatchObject({
              requestedRowVisible: true,
              zooming: false,
              presentationPending: false,
              viewportMatches: true,
              paintedMatches: true,
            });
        } catch (error) {
          await info.attach('feature-navigation-settling-failure', {
            body: JSON.stringify(lastNavigationObservation),
            contentType: 'application/json',
          });
          throw error;
        }
      }

      const trials = [];
      for (const direction of [1, -1]) {
        const receipt = await recordZoomMotion(
          page,
          async (point) => {
            if (input === 'keyboard') {
              await page
                .getByTestId(direction > 0 ? 'toolbar-zoom-out' : 'toolbar-zoom-in')
                .focus();
              await page.keyboard.press('Enter');
              return;
            }
            await page.mouse.move(point.x, point.y);
            await page.keyboard.down('ControlOrMeta');
            for (let packet = 0; packet < 12; packet++) {
              await nativeWheel(point, {
                deltaY: direction * 4,
                phase: packet === 0 ? 1 : 4,
                command: true,
              });
              await page.evaluate(
                () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
              );
            }
            await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
            await page.keyboard.up('ControlOrMeta');
          },
          { ...(input === 'wheel' ? { anchorBp } : { centerControl: true }), settleMs: 650 }
        );
        const result = {
          input,
          detail,
          direction,
          ...measureTrackAccommodation(receipt.samples),
          frames: receipt.samples.length,
        };
        trials.push({ result, receipt });
        console.log('vertical accommodation', JSON.stringify(result));
      }
      const receiptPath = info.outputPath('vertical-track-accommodation.json');
      writeFileSync(receiptPath, JSON.stringify(trials));
      await info.attach('vertical-track-accommodation', {
        path: receiptPath,
        contentType: 'application/json',
      });
      for (const { result, receipt } of trials) {
        if (input === 'keyboard')
          expect(
            receipt.anchorCaptures.map((capture) => capture.bp),
            'the recorder must track the actual control anchor'
          ).toEqual([receipt.point.bp]);
        expect(result.trackCountChanges, 'real track packing must change').toBeGreaterThan(0);
        expect(
          result.tailMs,
          'vertical accommodation must finish within 56 ms plus one 60 Hz refresh'
        ).toBeLessThanOrEqual(73);
        expect(receipt.samples.at(-1)!.presentationPending).toBe(false);
        expect(receipt.maxAnchorYDrift).toBeLessThanOrEqual(1);
        expect(receipt.stalePaints).toBe(0);
        expect(receipt.emptyPaints).toBe(0);
        expect(receipt.missingViewportRows).toBe(0);
      }
      expect(errors).toEqual([]);
      await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    });
  }

test('MG1655 detail zoom keeps ruler and row repack on the same frame timeline', async ({
  page,
  nativeWheel,
}, info) => {
  test.setTimeout(180_000);
  await nativeWheel.prepare({ width: 1200, height: 1400 });
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('End');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBeCloseTo(120, 10);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await waitForScreenTrackStillness(page);
  const receipt = await recordZoomMotion(
    page,
    async (point) => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      for (let packet = 0; packet < 24; packet++) {
        await nativeWheel(point, { deltaY: 5, phase: packet === 0 ? 1 : 4, command: true });
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        );
      }
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { settleMs: 600 }
  );
  const lastChange = (field: 'rowHeight' | 'rulerOffset' | 'annotationBandHeight') =>
    receipt.samples.slice(1).reduce((last, sample, index) => {
      const before = receipt.samples[index][field];
      const after = sample[field];
      return before !== null && after !== null && Math.abs(after - before) > 0.25 ? sample.t : last;
    }, 0);
  const zoomEnd = receipt.samples
    .slice(1)
    .reduce(
      (last, sample, index) =>
        sample.charWidth !== receipt.samples[index].charWidth ? sample.t : last,
      0
    );
  const result = {
    zoomEnd,
    rowEnd: lastChange('rowHeight'),
    rulerEnd: lastChange('rulerOffset'),
    annotationEnd: lastChange('annotationBandHeight'),
    inputEnd: receipt.inputEnd,
    maxDrift: receipt.maxDrift,
    maxAnchorYDrift: receipt.maxAnchorYDrift,
    maxRowPitchStep: receipt.maxRowPitchStep,
    frames: receipt.samples.length,
  };
  const tracePath =
    process.env.DNA_MG_RULER_TRACE_PATH ?? info.outputPath('mg1655-detail-ruler-every-frame.json');
  writeFileSync(tracePath, JSON.stringify({ result, receipt }));
  await info.attach('mg1655-detail-ruler-every-frame', {
    path: tracePath,
    contentType: 'application/json',
  });
  console.log('MG1655 detail ruler', JSON.stringify(result));
  expect(receipt.samples.length).toBeGreaterThan(30);
  expect(result.rowEnd).toBeGreaterThan(0);
  expect(result.rulerEnd).toBeGreaterThan(0);
  hardwareBudget().atMost(
    'ruler and row repack must finish together',
    Math.abs(result.rulerEnd - result.rowEnd),
    17
  );
  expect(receipt.maxDrift).toBe(0);
  expect(receipt.emptyPaints).toBe(0);
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
});

test('MG1655 near-minimum zoom follows input without a post-release zoom tail', async ({
  page,
  nativeWheel,
}, info) => {
  test.setTimeout(180_000);
  await nativeWheel.prepare({ width: 1200, height: 1400 });
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBeLessThanOrEqual(0.201);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await waitForScreenTrackStillness(page);
  let reversalAt = 0;
  const receipt = await recordZoomMotion(
    page,
    async (point) => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      for (let packet = 0; packet < 96; packet++) {
        if (packet === 48)
          reversalAt = await page.evaluate(
            () =>
              performance.now() -
              (window as unknown as DesktopTestWindow).__wrappedZoomMotion.started
          );
        await nativeWheel(point, {
          deltaY: packet < 48 ? -2 : 2,
          phase: packet === 0 ? 1 : 4,
          command: true,
        });
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        );
      }
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { settleMs: 500 }
  );
  const steps = receipt.samples.slice(1).flatMap((sample, index) => {
    const previous = receipt.samples[index];
    const prior = new Map(previous.distalBands.map((row) => [row.slot, row]));
    return sample.distalBands.flatMap((row) => {
      const before = prior.get(row.slot);
      return before && before.stripe === row.stripe
        ? [
            {
              t: sample.t,
              dt: sample.t - previous.t,
              slot: row.slot,
              dy: row.y - before.y,
              heightChange: row.height - before.height,
              gapChange: row.gap - before.gap,
              cprBefore: previous.cpr,
              cprAfter: sample.cpr,
            },
          ]
        : [];
    });
  });
  const annotationSteps = receipt.samples.slice(1).flatMap((sample, index) => {
    const previous = receipt.samples[index];
    const prior = new Map<string, typeof sample.annotationSegments>();
    for (const segment of previous.annotationSegments) {
      const matches = prior.get(segment.key) ?? [];
      matches.push(segment);
      prior.set(segment.key, matches);
    }
    return sample.annotationSegments.flatMap((segment) => {
      const before = prior
        .get(segment.key)
        ?.sort((a, b) => Math.abs(a.slot - segment.slot) - Math.abs(b.slot - segment.slot))[0];
      return before
        ? [
            {
              t: sample.t,
              dt: sample.t - previous.t,
              key: segment.key,
              slotBefore: before.slot,
              slotAfter: segment.slot,
              xBefore: before.xCenter,
              xAfter: segment.xCenter,
              dx: segment.xCenter - before.xCenter,
              startDx: segment.xStart - before.xStart,
              endDx: segment.xEnd - before.xEnd,
              startBpSame: segment.visibleStart === before.visibleStart,
              endBpSame: segment.visibleEnd === before.visibleEnd,
              cprBefore: previous.cpr,
              cprAfter: sample.cpr,
            },
          ]
        : [];
    });
  });
  const distalStableEndpointSteps = annotationSteps.filter(
    (step) =>
      step.slotBefore === step.slotAfter && Math.abs(step.slotAfter) >= 3 && step.startBpSame
  );
  const horizontalPaints = await page.evaluate(
    () =>
      ((window as unknown as DesktopTestWindow).__zoomPerf?.horizontalPaints ?? []) as Array<{
        t: number;
        id: number;
        slot: number;
        progress: number;
      }>
  );
  const motionTracks = new Map<number, typeof horizontalPaints>();
  for (const paint of horizontalPaints.filter((paint) => Math.abs(paint.slot) >= 3)) {
    const track = motionTracks.get(paint.id) ?? [];
    track.push(paint);
    motionTracks.set(paint.id, track);
  }
  const completedMotionTracks = [...motionTracks.values()].filter(
    (track) => track.length >= 5 && track[0].progress <= 0.01 && track.at(-1)!.progress >= 0.99
  );
  const maxPresentedProgressStep = [...motionTracks.values()].reduce(
    (max, track) =>
      Math.max(
        max,
        ...track.slice(1).map((paint, index) => paint.progress - track[index].progress)
      ),
    0
  );
  const result = {
    frames: receipt.samples.length,
    zoomStart: receipt.samples[0]?.charWidth,
    zoomPeak: Math.max(...receipt.samples.map((sample) => sample.charWidth)),
    zoomEnd: receipt.samples.at(-1)?.charWidth,
    maxDistalStep: Math.max(...steps.map((step) => Math.abs(step.dy))),
    maxPitchStep: receipt.maxRowPitchStep,
    maxDrift: receipt.maxDrift,
    stalePaints: receipt.stalePaints,
    maxRows: receipt.maxRows,
    maxAnnotationStep: annotationSteps.reduce((max, step) => Math.max(max, Math.abs(step.dx)), 0),
    maxSameSlotAnnotationStep: annotationSteps.reduce(
      (max, step) => (step.slotBefore === step.slotAfter ? Math.max(max, Math.abs(step.dx)) : max),
      0
    ),
    maxStableEndpointStep: annotationSteps.reduce(
      (max, step) =>
        step.slotBefore === step.slotAfter && step.startBpSame
          ? Math.max(max, Math.abs(step.startDx))
          : max,
      0
    ),
    maxDistalStableEndpointStep: distalStableEndpointSteps.reduce(
      (max, step) => Math.max(max, Math.abs(step.startDx)),
      0
    ),
    completedDistalHorizontalMotions: completedMotionTracks.length,
    maxPresentedProgressStep,
    lastZoomChangeLag: receipt.samples
      .slice(1)
      .reduce(
        (last, sample, index) =>
          Math.abs(sample.charWidth - receipt.samples[index].charWidth) > 0.000001
            ? sample.t - receipt.inputEnd
            : last,
        Number.NEGATIVE_INFINITY
      ),
    lastStableAnnotationMotionLag: annotationSteps.reduce(
      (last, step) =>
        step.slotBefore === step.slotAfter && Math.abs(step.dx) > 0.1
          ? step.t - receipt.inputEnd
          : last,
      Number.NEGATIVE_INFINITY
    ),
  };
  const tracePath =
    process.env.DNA_MG_DISTAL_TRACE_PATH ?? info.outputPath('mg1655-distal-every-frame.json');
  writeFileSync(
    tracePath,
    JSON.stringify({ result, receipt, steps, annotationSteps, horizontalPaints })
  );
  await info.attach('mg1655-distal-every-frame', {
    path: tracePath,
    contentType: 'application/json',
  });
  console.log('MG1655 distal motion', JSON.stringify(result));
  expect(receipt.samples.length).toBeGreaterThan(80);
  expect(distalStableEndpointSteps.length, 'tracked distant annotation endpoints').toBeGreaterThan(
    0
  );

  expect(receipt.samples.at(-1)?.presentationPending).toBe(false);
  hardwareBudget().atMost(
    'a native GPU frame must never consume most of a distal row translation',
    result.maxPresentedProgressStep,
    0.26
  );
  hardwareBudget().atMost('zoom must stop when input stops', result.lastZoomChangeLag, 50);
  expect(
    result.lastStableAnnotationMotionLag,
    'annotations must finish their short presentation after input stops'
  ).toBeLessThanOrEqual(150);
  const zoomAtReversal = receipt.samples.filter((sample) => sample.t <= reversalAt).at(-1);
  expect(zoomAtReversal).toBeDefined();
  const firstReverseFrame = receipt.samples.find(
    (sample) => sample.t >= reversalAt && sample.charWidth < zoomAtReversal!.charWidth - 0.000001
  );
  expect(
    firstReverseFrame?.t ?? Infinity,
    'wheel reversal must not drain an old zoom queue'
  ).toBeLessThan(reversalAt + 150);

  assertStableZoomMotion(receipt, 1.5);
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
});

test('linear wrapped zoom keeps the screen base while retaining both sequence ends', async ({
  page,
  fractionalWheel,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('linearReference'), 78345);
  for (const anchorBp of [40000, 78200]) {
    await page.evaluate(
      (bp) =>
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(bp + 1),
      anchorBp
    );
    const receipt = await fractionalWheel(2, (gesture) =>
      recordZoomMotion(
        page,
        (point) =>
          gesture(
            point,
            Array.from({ length: 24 }, (_, i) => (i < 12 ? 0.5 : -0.5))
          ),
        { anchorBp }
      )
    );
    await info.attach(`linear-anchor-${anchorBp}`, {
      body: JSON.stringify(receipt),
      contentType: 'application/json',
    });
    console.log('linear motion', JSON.stringify({ ...receipt, samples: receipt.samples.length }));
    assertStableZoomMotion(receipt);
  }

  await page.getByTestId('toolbar-zoom-out').click();
  await expect
    .poll(async () => Number.parseFloat(await page.getByTestId('toolbar-zoom-display').innerText()))
    .toBeLessThan(99);
  for (const bp of [0, 78344]) {
    await page.evaluate(
      (bp) =>
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(bp + 1),
      bp
    );
    try {
      await expect
        .poll(() =>
          page.evaluate((bp) => {
            const rows = (window as unknown as DesktopTestWindow).__canvasLastDrawnRows.rows;
            return rows.some(
              (row: any) => row.startPos <= bp && row.endPos > bp && row.payloadReady
            );
          }, bp)
        )
        .toBe(true);
    } catch (error) {
      const destination = await page.evaluate((bp) => {
        const w = window as unknown as DesktopTestWindow;
        const sc = document.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        )!;
        return {
          bp,
          scrollTop: sc.scrollTop,
          scrollHeight: sc.scrollHeight,
          height: sc.clientHeight,
          geometry: w.__sequenceViewerDiagnostics.layoutGeometry(),
          anchor: w.__sequenceViewerDiagnostics.viewportAnchor(),
          drawn: w.__canvasLastDrawnRows,
          anchorCommits: w.__zoomPerf?.anchorCommits?.slice(-8),
        };
      }, bp);
      await info.attach(`linear-destination-${bp}`, {
        body: JSON.stringify(destination),
        contentType: 'application/json',
      });
      console.log('linear destination failure', JSON.stringify(destination));
      throw error;
    }
    await waitForScreenTrackStillness(page);
    const point = await page.evaluate((bp) => {
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const g = (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.layoutGeometry();
      const row = g.rows.find((row: any) => row.startPos <= bp && row.endPos > bp);
      if (!row) throw Error('Missing linear sequence end');
      const rect = sc.getBoundingClientRect();
      const point = {
        x:
          rect.left +
          g.config.marginLeft +
          (row.xOffset ?? 0) +
          (bp - row.startPos + 0.2) * g.config.charWidth,
        y: rect.top + row.paintedTracks.sequenceY + row.paintedSequenceHeight / 2 - sc.scrollTop,
      };
      return {
        ...point,
        bpAt: (window as unknown as DesktopTestWindow).__harnessAnchor.bpAt(point.x, point.y),
        row: {
          index: row.lineIndex,
          y: row.y,
          start: row.startPos,
          end: row.endPos,
          dnaY: row.paintedTracks.sequenceY,
        },
        scrollTop: sc.scrollTop,
        viewport: { top: rect.top, bottom: rect.bottom },
        zooming: (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.viewportAnchor().zooming,
      };
    }, bp);
    expect(point.y).toBeGreaterThan(point.viewport.top);
    expect(point.y).toBeLessThan(point.viewport.bottom);
    expect(point.bpAt).toBe(bp);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLElement>(
            '[data-testid="sequence-canvas-interactive"]'
          )!;
          const sc = document.querySelector<HTMLElement>(
            '[data-testid="sequence-scroll-container"]'
          )!;
          return Math.abs(canvas.getBoundingClientRect().top - sc.getBoundingClientRect().top);
        })
      )
      .toBeLessThanOrEqual(0.5);
    await page.mouse.move(point.x, point.y);
    await waitForScreenTrackStillness(page);
    expect(
      await page.evaluate(
        ({ x, y }) => (window as unknown as DesktopTestWindow).__harnessAnchor.bpAt(x, y),
        point
      )
    ).toBe(bp);
    await page.mouse.click(point.x, point.y);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const bridge = Object.values(
            (window as unknown as DesktopTestWindow).__test.sequenceSelection
          )[0] as any;
          return bridge.getSelection();
        })
      )
      .toEqual({ kind: 'cursor', position: bp });
  }
  expect(errors).toEqual([]);
});

test('linear first-row zoom keeps base one at the top-left at the top scroll boundary', async ({
  page,
  nativeWheel,
}, info) => {
  await openDocument(page, fixturePath('linearReference'), 78345);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      11
    )
  );
  const receipt = await recordZoomMotion(
    page,
    async (point) => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      for (let i = 0; i < 8; i++) {
        await nativeWheel(point, {
          deltaY: i < 4 ? 24 : -24,
          phase: i === 0 ? 1 : 4,
          command: true,
        });
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        );
      }
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { anchorBp: 10 }
  );
  await info.attach('linear-top-boundary', {
    body: JSON.stringify(receipt),
    contentType: 'application/json',
  });
  console.log(
    'linear top boundary',
    JSON.stringify({ ...receipt, samples: receipt.samples.length })
  );
  assertStableZoomMotion(receipt, 1.25, 'pinned-first-row-at-top');
});

test('vertical scrollbar drag immediately owns the viewport after zoom input', async ({
  page,
  nativeWheel,
}, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await recordZoomMotion(
    page,
    async (point) => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      for (let i = 0; i < 8; i++) {
        await nativeWheel(point, { deltaY: 1, phase: i === 0 ? 1 : 4, command: true });
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        );
      }
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { settleMs: 0 }
  );
  const thumb = page
    .getByTestId('sequence-scrollbar-annotation-canvas')
    .locator('..')
    .locator('svg rect[rx="4"][ry="4"]')
    .first();
  const box = await thumb.boundingBox();
  if (!box || box.height <= 0) throw Error('Scrollbar thumb is not rendered');
  const before = await page.evaluate(
    () =>
      (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor().centerBp
  );
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 90, { steps: 12 });
  await page.mouse.up();
  const samples = await page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow,
      sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
    const start = performance.now(),
      samples = [];
    await new Promise<void>((resolve) => {
      const tick = () => {
        samples.push({
          t: performance.now() - start,
          top: sc.scrollTop,
          bp: w.__sequenceViewerDiagnostics.viewportAnchor().centerBp,
          zooming: w.__sequenceViewerDiagnostics.viewportAnchor().zooming,
          rows: w.__canvasLastDrawnRows?.rows.length,
        });
        if (performance.now() - start > 550) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return samples;
  });
  await info.attach('scrollbar-takeover', {
    body: JSON.stringify({ before, samples }),
    contentType: 'application/json',
  });
  expect(Math.abs(samples.at(-1)!.bp - before)).toBeGreaterThan(100_000);
  expect(samples.every((s) => s.zooming === false && s.rows > 0)).toBe(true);
  expect(
    Math.max(...samples.map((s) => s.top)) - Math.min(...samples.map((s) => s.top))
  ).toBeLessThanOrEqual(1);
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  expect(errors).toEqual([]);
});

async function openDocument(page: Page, path: string, length: number) {
  const tabId = await page.evaluate(async (path) => {
    const w = window as unknown as DesktopTestWindow;
    w.__canvasDrawnRowDiagnostics = true;
    w.__enableDiag = true;
    w.__diag?.enable();
    return w.__test.openSequenceTab(path);
  }, path);
  expect(tabId, 'a real file must open successfully').toBeTruthy();
  await expect(page.getByTestId('sequence-scroll-container')).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.sequenceLength
        ),
      {
        timeout: 60_000,
      }
    )
    .toBe(length);
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
    'data-render-status',
    'ready'
  );
  await assertCanvasHasContent(page, 'sequence-canvas-main');
}

test('layout changes preserve the last-focused sequence pane with scroll sync off', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare();
  const receipts = [];
  for (const [fixture, length] of [
    ['smallCircular', 2686],
    ['linearReference', 78345],
  ] as const) {
    await openDocument(page, fixturePath(fixture), length);

    const associationNotice = page.locator(
      '[data-toast-definition="use-file-association-opportunities-make-dnaforge-the-default-app-for-example-files"]'
    );
    if (await associationNotice.isVisible()) {
      await associationNotice.getByRole('button', { name: 'Not now', exact: true }).click();
      await expect(associationNotice).not.toBeVisible();
    }
    for (const owner of ['sequence', 'map'] as const) {
      for (const destination of ['right', 'left', 'top', 'bottom', 'sequence', 'map'] as const) {
        const layout = page.getByTestId('sequence-map-surface-layout');
        await page.getByTestId('sequence-map-placement-horizontal').click();
        await expect(page.getByTestId('webgl-sync-lock-toggle')).toHaveAttribute(
          'data-sync-state',
          'off'
        );
        await page.waitForFunction(
          () => (window as unknown as DesktopTestWindow).__webglReady === true
        );
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (
                  window as unknown as DesktopTestWindow
                ).__test.workspaceViewer.getWebglCameraRestoreStatus().phase
            )
          )
          .not.toBe('running');
        await page.evaluate((length) => {
          const w = window as unknown as DesktopTestWindow;
          w.__test.workspaceViewer.setWebglCameraZoom(8);
          w.__webglSetViewOffset(0.7);
          w.__webglRequestRender();
          w.__sequenceViewerDiagnostics.scrollToBiologicalPosition(Math.round(length * 0.25), {
            animate: false,
          });
        }, length);
        await waitForScreenTrackStillness(page);
        const viewport = page
          .getByTestId(owner === 'sequence' ? 'sequence-scroll-container' : 'webgl-render-host')
          .first();
        const rect = await viewport.boundingBox();
        if (!rect) throw Error(`Missing ${owner} pane`);
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };

        await native(point, { deltaY: 3, phase: 1 });
        await native(point, { deltaY: 0, phase: 8 });
        await waitForScreenTrackStillness(page);
        const before = await page.evaluate((owner) => {
          const w = window as unknown as DesktopTestWindow;
          return {
            center:
              owner === 'sequence'
                ? w.__sequenceViewerDiagnostics.viewportAnchor().centerBp
                : w.__test.workspaceViewer.getWebglCameraCenter() + 1,
            mapZoom: w.__test.workspaceViewer.getWebglCameraZoom(),
            sequenceZoom: w.__canvasContentReport.zoomLevel,
          };
        }, owner);
        if (destination === 'sequence' || destination === 'map') {
          await page.getByTestId(`sequence-renderer-visibility-${destination}`).click();
        } else {
          const axis =
            destination === 'left' || destination === 'right' ? 'horizontal' : 'vertical';
          if ((await layout.getAttribute('data-map-placement')) === destination) {
            await page.getByTestId(`sequence-map-placement-${axis}`).click();
          }
          await page.getByTestId(`sequence-map-placement-${axis}`).click();
          if ((await layout.getAttribute('data-map-placement')) !== destination)
            await page.getByTestId(`sequence-map-placement-${axis}`).click();
          await expect(layout).toHaveAttribute('data-map-placement', destination);
        }
        if (destination !== 'map') {
          await expect
            .poll(() =>
              page.evaluate((target) => {
                const w = window as unknown as DesktopTestWindow;
                const center = w.__sequenceViewerDiagnostics.viewportAnchor().centerBp;
                const cpr = w.__canvasLastDrawnFrame?.cpr;
                return (
                  Number.isFinite(center) &&
                  Number.isFinite(cpr) &&
                  Math.abs(center - target) <= cpr
                );
              }, before.center)
            )
            .toBe(true);
          await assertCanvasHasContent(page, 'sequence-canvas-main');
          expect(
            await page.evaluate(
              () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
            )
          ).toBe(before.sequenceZoom);
        }
        if (destination !== 'sequence') {
          await expect
            .poll(() =>
              page.evaluate(
                (target) =>
                  Math.abs(
                    (
                      window as unknown as DesktopTestWindow
                    ).__test.workspaceViewer.getWebglCameraCenter() +
                      1 -
                      target
                  ),
                before.center
              )
            )

            .toBeLessThanOrEqual(1 + 1e-6);
          await assertCanvasHasContent(page, 'webgl-render-host');
          expect(
            await page.evaluate(() =>
              (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
            )
          ).toBeCloseTo(before.mapZoom, 6);
          await expect
            .poll(() =>
              page.evaluate(() => {
                const bridge = (window as unknown as DesktopTestWindow).__test.workspaceViewer;
                const bounds = bridge.getWebglCameraZoomBounds();
                const expected =
                  Math.log(bridge.getWebglCameraZoom() / bounds.min) /
                  Math.log(bounds.max / bounds.min);
                const slider = document.querySelector<HTMLElement>(
                  '[data-testid="map-pane-zoom-slider"]'
                )!;
                return Math.abs(
                  Number(slider.style.getPropertyValue('--map-pane-zoom-slider-value')) - expected
                );
              })
            )
            .toBeLessThan(1e-6);
        }
        receipts.push({ fixture, owner, destination, before });
      }
    }
  }
  await info.attach('layout-viewport-handoffs', {
    body: JSON.stringify(receipts),
    contentType: 'application/json',
  });
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('linear and circular files keep selection, resizing, zoom and GPU recovery', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const [fixture, length] of [
    ['smallCircular', 2686],
    ['linearReference', 78345],
  ] as const) {
    await openDocument(page, fixturePath(fixture), length);
    const expectWebglCanvas = async (id: string) => {
      await expect(page.getByTestId(id)).toHaveAttribute('data-renderer', 'webgl2');
      expect(
        await page
          .getByTestId(id)
          .evaluate((element) => (element as HTMLCanvasElement).getContext('2d') === null)
      ).toBe(true);
    };
    await expectWebglCanvas('sequence-canvas-main');
    await expectWebglCanvas('sequence-scrollbar-annotation-canvas');
    const point = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-interactive"]'
      )!;
      const rect = canvas.getBoundingClientRect();
      const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
      for (const row of geometry.rows) {
        const rowY = row.paintedTracks.sequenceY + row.paintedSequenceHeight / 2 - sc.scrollTop;
        if (rowY < 90 || rowY > sc.clientHeight - 30) continue;
        const x =
          rect.left +
          (row.xOffset ?? 0) +
          geometry.config.marginLeft +
          geometry.config.charWidth * 8.5;
        const y = rect.top + rowY;

        if (document.elementFromPoint(x, y) !== canvas) continue;
        const hit = w.__sequenceViewerDiagnostics.hitTargetAt(x, y);
        if (hit?.type !== 'nucleotide') continue;
        return { x, y, bp: hit.position, charWidth: geometry.config.charWidth };
      }
      throw Error('No unobstructed visible nucleotide band for native input');
    });
    const beforeSelection = await sampleCanvasBand(page, 'sequence-canvas-main');
    await page.mouse.move(point.x, point.y);
    await expect
      .poll(() =>
        page
          .getByTestId('sequence-canvas-interactive')
          .getAttribute('data-gpu-vertices')
          .then((value) => Number(value))
      )
      .toBeGreaterThan(0);
    await expectWebglCanvas('sequence-canvas-interactive');
    await assertCanvasHasContentEventually(page, 'sequence-canvas-interactive', {
      minNonBackground: 10,
    });
    await page.mouse.down();
    await page.mouse.move(point.x + point.charWidth * 6, point.y, { steps: 6 });
    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const bridge = Object.values(
            (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
          )[0] as any;
          const selection = bridge?.getSelection?.();
          return selection?.kind === 'range' ? Math.abs(selection.end - selection.start) : 0;
        })
      )
      .toBeGreaterThanOrEqual(5);
    const selected = await assertCanvasHasContent(page, 'sequence-canvas-main');
    expect(selected.hash).not.toBe(beforeSelection.hash);
    await page.getByTestId('toolbar-zoom-out').click();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          Number.parseFloat(
            document.querySelector('[data-testid="toolbar-zoom-display"]')?.textContent ?? ''
          )
        )
      )
      .toBeLessThan(100);
    await page.setViewportSize({ width: 1050, height: 760 });
    await assertCanvasHasContent(page, 'sequence-canvas-main');
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect
      .poll(() =>
        sampleCanvasBand(page, 'sequence-canvas-main').then((sample) => sample.avgLuminance)
      )
      .toBeLessThan(140);
    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    await expect
      .poll(() =>
        sampleCanvasBand(page, 'sequence-canvas-main').then((sample) => sample.avgLuminance)
      )
      .toBeGreaterThan(160);
    await page.getByTestId('sequence-canvas-main').evaluate((element) => {
      const canvas = element as HTMLCanvasElement & {
        __testContextLossExtension?: WEBGL_lose_context;
      };
      const extension = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context');
      if (!extension) throw Error('GPU context recovery unavailable');
      canvas.__testContextLossExtension = extension;
      extension.loseContext();
    });
    await expect(page.getByTestId('sequence-render-error')).toBeVisible();
    await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
      'data-render-status',
      'context-lost'
    );
    await page.getByTestId('sequence-canvas-main').evaluate((element) => {
      const extension = (
        element as HTMLCanvasElement & { __testContextLossExtension?: WEBGL_lose_context }
      ).__testContextLossExtension;
      if (!extension) throw Error('GPU context recovery unavailable');
      extension.restoreContext();
    });
    await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
      'data-render-status',
      'ready'
    );
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    await assertCanvasHasContent(page, 'sequence-canvas-main');
    await page.evaluate(() => (window as unknown as DesktopTestWindow).__test.closeAllTabs());
  }
  expect(errors).toEqual([]);
});

for (const [fixture, sequenceLength] of [
  ['smallCircular', 2686],
  ['linearReference', 78345],
  ['mg1655Complete', 4_641_652],
] as const) {
  test(`native sustained nonwrapped scrolling and full-range zoom on ${fixture}`, async ({
    page,
    electronApp,
  }, info) => {
    test.setTimeout(240_000);
    test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    });
    await openDocument(page, fixturePath(fixture), sequenceLength);
    await page.getByTestId('sequence-renderer-visibility-map').click();
    await page.waitForFunction(
      () => (window as unknown as DesktopTestWindow).__webglReady === true
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as DesktopTestWindow
            ).__test.workspaceViewer.getWebglCameraRestoreStatus().phase
        )
      )
      .not.toBe('running');
    const renderer = await page
      .getByTestId('webgl-render-host')
      .first()
      .locator('canvas')
      .evaluate((element) => {
        const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
        const extension = gl.getExtension('WEBGL_debug_renderer_info');
        return String(gl.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      });
    test.skip(/SwiftShader|llvmpipe|software/i.test(renderer), 'Frame timing needs a hardware GPU');
    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare();
    const viewport = page.getByTestId('webgl-render-host').first();
    const rect = await viewport.boundingBox();
    const bar = await page.getByTestId('map-pane-zoom-slider').boundingBox();
    if (!rect || !bar) throw Error('Missing nonwrapped viewport or zoom bar');
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const barPoint = { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 };
    const bounds = (await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoomBounds()
    )) as { min: number; max: number };
    expect(bounds.max).toBeGreaterThan(bounds.min);
    const readZoom = () =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.zoom as number);
    const setCamera = async (zoom: number) => {
      await page.evaluate((zoom) => {
        const w = window as unknown as DesktopTestWindow;
        w.__test.workspaceViewer.setWebglCameraZoom(zoom);
        w.__webglSetViewOffset(0.5);
        w.__webglRequestRender();
      }, zoom);
      await expect.poll(readZoom).toBeCloseTo(zoom, 6);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    };
    const summaries: Array<Record<string, unknown>> = [];
    const measure = async (
      name: string,
      drive: (packets: NativeWheelPacket[]) => Promise<number[] | void>
    ) => {
      const packets: NativeWheelPacket[] = [];
      const profile =
        process.env.DNA_PROFILE_ZOOM === '1' ? await page.context().newCDPSession(page) : null;
      if (profile) {
        await profile.send('Profiler.enable');
        await profile.send('Profiler.start');
      }
      await startWheelSubmissionLedger(page, {
        canvasSelector: '[data-testid="webgl-render-host"] canvas',
        surface: 'webgl',
        mapZoomSliderSelector: '[data-testid="map-pane-zoom-slider"]',
        measurePerformance: true,
      });
      let trace: Awaited<ReturnType<typeof stopWheelSubmissionLedger>>;
      let sourceTimes: number[] | void = undefined;
      let observation: Awaited<ReturnType<typeof observeWheelSubmissionFrames>> | undefined;
      try {
        sourceTimes = await drive(packets);
        observation = await observeWheelSubmissionFrames(page, 300);
      } finally {
        trace = await stopWheelSubmissionLedger(page);
        const path = info.outputPath(`${name}-native-submissions.json`);
        writeFileSync(
          path,
          JSON.stringify({
            fixture,
            sequenceLength,
            renderer,
            bounds,
            packets,
            sourceTimes,
            observation,
            trace,
          })
        );
        await info.attach(`${name}-native-submissions`, { path, contentType: 'application/json' });
        if (profile) {
          const { profile: cpu } = await profile.send('Profiler.stop');
          await info.attach(`${name}-cpu-profile`, {
            body: JSON.stringify(cpu),
            contentType: 'application/json',
          });
          await profile.detach();
        }
      }
      assertNativeWheelPackets(trace.inputs, packets);
      const summary = summarizeWheelSubmissionPerformance(trace);
      summaries.push({ name, ...summary });
      await info.attach(`${name}-performance`, {
        body: JSON.stringify({ renderer, ...summary }),
        contentType: 'application/json',
      });
      console.log(
        'native nonwrapped performance',
        JSON.stringify({ fixture, name, renderer, ...summary })
      );
      expect(summary.movingInputs).toBeGreaterThan(20);
      expect(summary.unpaintedInputs).toBe(0);
      expect(summary.canvasResizes, 'motion must keep its GPU backing surface').toBe(0);
      hardwareBudget().atMost('sustained native motion should retain 60 FPS', summary.rafP95, 17);
      hardwareBudget().atMost(
        'native input should submit within two refreshes',
        summary.inputToDrawP95,
        33.4
      );
      for (const frame of trace.frames) {
        if (frame.zoom === null) throw Error('Missing submitted zoom');
        const expectedThumb = Math.log(frame.zoom / bounds.min) / Math.log(bounds.max / bounds.min);
        expect(
          frame.mapZoomSliderValue,
          'the zoom thumb must follow every submitted camera pose'
        ).toBeCloseTo(expectedThumb, 6);
      }
      await assertCanvasHasContent(page, 'webgl-render-host');
      return trace;
    };

    const low = Math.min(bounds.max / 2, Math.max(bounds.min * 2, 8));
    const high = bounds.max * 0.95;
    for (const [level, zoom] of [
      ['low', low],
      ['middle', Math.sqrt(low * high)],
      ['high', high],
    ] as const) {
      await setCamera(zoom);
      for (const precise of [true, false]) {
        const trace = await measure(
          `${level}-${precise ? 'trackpad' : 'mouse'}-reversals`,
          async (packets) => {
            for (let i = 0; i < 256; i++)
              packets.push({
                deltaY: (Math.floor(i / 16) % 2 === 0 ? 1 : -1) * (precise ? 3 : 1),
                precise,
                phase: precise ? (i === 0 ? 1 : 4) : 0,
              });
            if (precise) packets.push({ deltaY: 0, phase: 8 });
            return native.burst(point, packets, precise ? 8 : 20);
          }
        );

        const directions = trace.frames.slice(1).flatMap((frame, i) => {
          const delta = frame.position - trace.frames[i].position;
          return Math.abs(delta) > 1e-10 ? [Math.sign(delta)] : [];
        });
        expect(directions.filter((direction) => direction > 0).length).toBeGreaterThan(20);
        expect(directions.filter((direction) => direction < 0).length).toBeGreaterThan(20);
        expect(
          directions.slice(1).filter((direction, i) => direction !== directions[i]).length,
          'the displayed camera must follow the repeated input reversals'
        ).toBeGreaterThanOrEqual(12);
      }
    }
    for (const route of ['command', 'control', 'bar'] as const) {
      await setCamera(bounds.min);
      for (const direction of ['in', 'out'] as const) {
        const target = direction === 'in' ? bounds.max : bounds.min;
        await measure(`${route}-zoom-${direction}`, async (packets) => {
          for (let i = 0; i < 400; i++) {
            const packet: NativeWheelPacket = {
              deltaY: direction === 'in' ? -8 : 8,
              phase: i === 0 ? 1 : 4,
              command: route === 'command',
              control: route === 'control',
            };
            packets.push(packet);
            await native(route === 'bar' ? barPoint : point, packet);
            const zoom = await page.evaluate(
              () =>
                new Promise<number>((resolve) =>
                  requestAnimationFrame(() =>
                    setTimeout(
                      () => resolve((window as unknown as DesktopTestWindow).__webglState.zoom),
                      0
                    )
                  )
                )
            );
            if (Math.abs(zoom - target) <= target * 1e-6) break;
          }
          const end = {
            deltaY: 0,
            phase: 8,
            command: route === 'command',
            control: route === 'control',
          };
          packets.push(end);
          await native(route === 'bar' ? barPoint : point, end);
        });
        expect(
          await readZoom(),
          'each native route traverses the entire supported zoom range'
        ).toBeCloseTo(target, 5);
      }
    }
    await info.attach('native-motion-performance-summary', {
      body: JSON.stringify({ fixture, sequenceLength, renderer, bounds, summaries }),
      contentType: 'application/json',
    });
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

for (const zoomMode of ['normal detail', 'CDS transition'] as const) {
  test(`complete MG1655 stays within the hardware GPU frame budget while scrolling and zooming${zoomMode === 'normal detail' ? '' : ' through the CDS transition'}`, async ({
    page,
    nativeWheel,
  }, info) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
    if (zoomMode === 'CDS transition') {
      await page.getByTestId('sequence-renderer-visibility-sequence').click();
      await page.getByTestId('toolbar-zoom-display').click();
      const slider = page.getByTestId('sequence-pane-zoom-slider');
      await slider.focus();
      const viewportWidth = (await page.getByTestId('sequence-scroll-container').boundingBox())!
        .width;

      const transitionZoom = ((Math.max(0.2, (viewportWidth + 256) / 3000) * 1.125) / 8) * 100;
      while (Number(await slider.inputValue()) > transitionZoom) {
        const before = await slider.inputValue();
        await slider.press(Number(before) > 80 ? 'PageDown' : 'ArrowLeft');
        await expect.poll(() => slider.inputValue()).not.toBe(before);
      }
      await page.evaluate(() =>
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(271000)
      );
      await waitForScreenTrackStillness(page);
      const viewport = await page.getByTestId('sequence-scroll-container').boundingBox();
      expect(viewport!.width).toBeGreaterThan(800);
    }
    const renderer = await page.getByTestId('sequence-canvas-main').evaluate((element) => {
      const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
      const extension = gl.getExtension('WEBGL_debug_renderer_info');
      return extension
        ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER));
    });
    test.skip(
      /SwiftShader|llvmpipe|software/i.test(renderer),
      'The frame-budget gate requires hardware GPU rendering; software rendering is covered by the parity suites.'
    );
    await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      w.__diag.enable();
      w.__diag.clear();
      w.__zoomPerf = { samples: [], logThresholdMs: Infinity };
    });
    const scroll = page.getByTestId('sequence-scroll-container');
    const box = await scroll.boundingBox();
    if (!box) throw Error('Missing full-genome viewport');
    const point = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.55 };
    await page.mouse.move(point.x, point.y);
    for (let i = 0; i < 24; i++) {
      await nativeWheel(point, { deltaY: 70, phase: i === 0 ? 1 : 4 });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
    }
    await nativeWheel(point, { deltaY: 0, phase: 8 });
    const profileZoom = process.env.DNA_PROFILE_ZOOM === '1';
    const cdp = profileZoom ? await page.context().newCDPSession(page) : null;
    if (cdp) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.start');
    }
    await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const timing = {
        active: true,
        started: performance.now(),
        raf: [] as number[],
        idleRaf: [] as number[],
        wheels: [] as number[],
        storeZoomWrites: [] as Array<{ t: number; zoom: number | undefined }>,
      };
      const store = w.__canvasStore;
      const tabZooms = (state: any) =>
        Object.values(state.panels as Record<string, any>).flatMap((panel: any) =>
          panel.tabs.map((tab: any) => [tab.id, tab.viewState?.sequenceViewportZoomLevel])
        );
      let previousTabZooms = JSON.stringify(tabZooms(store.getState()));
      const unsubscribe = store.subscribe((state: any) => {
        const next = JSON.stringify(tabZooms(state));
        if (next === previousTabZooms) return;
        previousTabZooms = next;
        timing.storeZoomWrites.push({
          t: performance.now(),
          zoom: tabZooms(state).at(-1)?.[1],
        });
      });
      const onWheel = (event: WheelEvent) => {
        if (event.ctrlKey || event.metaKey) timing.wheels.push(performance.now());
      };
      const tick = () => {
        if (!timing.active) return;
        timing.raf.push(performance.now());
        requestAnimationFrame(tick);
      };
      window.addEventListener('wheel', onWheel, { capture: true });
      requestAnimationFrame(tick);
      w.__fullGenomeZoomTiming = {
        ...timing,
        stop: () => {
          timing.active = false;
          window.removeEventListener('wheel', onWheel, { capture: true });
        },
        disposeStore: unsubscribe,
      };
    });
    await page.waitForFunction(() => {
      const timing = (window as unknown as DesktopTestWindow).__fullGenomeZoomTiming;
      return timing.raf.at(-1) >= timing.started + 350;
    });
    await page.evaluate(() => {
      const timing = (window as unknown as DesktopTestWindow).__fullGenomeZoomTiming;
      timing.idleRaf.push(...timing.raf);
      timing.raf.length = 0;
    });
    await page.keyboard.down('ControlOrMeta');
    await driveScheduledInputs(16, 12, async (i) => {
      await nativeWheel(point, { deltaY: i < 10 ? 5 : -5, phase: i === 0 ? 1 : 4, command: true });
    });
    await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
    await page.keyboard.up('ControlOrMeta');
    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__fullGenomeZoomTiming.stop()
    );
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop');
      await info.attach('zoom-cpu-profile', {
        body: JSON.stringify(profile),
        contentType: 'application/json',
      });
      const nodes = new Map(profile.nodes.map((node: any) => [node.id, node.callFrame]));
      const counts = new Map<string, number>();
      for (const id of profile.samples ?? []) {
        const frame = nodes.get(id) as any;
        const key = `${frame?.functionName || '(anonymous)'} ${frame?.url || ''}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      console.log(
        'zoom CPU profile',
        JSON.stringify([...counts].sort((a, b) => b[1] - a[1]).slice(0, 35))
      );
      await cdp.detach();
    }
    await expect
      .poll(() =>
        page.evaluate(
          () => ((window as unknown as DesktopTestWindow).__zoomPerf?.commitFlushes ?? []).length
        )
      )
      .toBeGreaterThanOrEqual(8);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__fullGenomeZoomTiming.storeZoomWrites.length
        )
      )
      .toBeGreaterThanOrEqual(1);
    const metrics = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const events = w.__diag.events();
      const frames = events.filter(
        (event: any) => event.type === 'render-frame' && event.durMs > 0
      );
      const percentile = (values: number[]) =>
        values.slice().sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * 0.95) - 1)];
      const layout = w.__zoomPerf.samples.map((sample: any) => sample.durMs);

      const morphs = w.__zoomPerf.trackMorphs ?? [];
      const geometry = morphs.map(
        (morph: any, i: number) =>
          morph.durMs +
          w.__zoomPerf.samples
            .filter(
              (sample: any) =>
                sample.t > (morphs[i - 1]?.start ?? -Infinity) && sample.t <= morph.start
            )
            .reduce((sum: number, sample: any) => sum + sample.durMs, 0)
      );
      const timing = w.__fullGenomeZoomTiming;
      const zoomFrames = frames.filter(
        (frame: any) => frame.t >= timing.wheels[0] && frame.t <= timing.raf.at(-1) + 50
      );
      const rafIntervals = timing.raf.slice(1).map((t: number, i: number) => t - timing.raf[i]);
      const idleRafIntervals = timing.idleRaf
        .slice(1)
        .map((t: number, i: number) => t - timing.idleRaf[i]);
      const inputToDraw = timing.wheels
        .map((t: number) => zoomFrames.find((frame: any) => frame.t >= t)?.t - t)
        .filter((duration: number | undefined): duration is number => duration !== undefined);
      const zoomCommits = (w.__zoomPerf.commitFlushes ?? []).filter(
        (commit: any) => commit.t >= timing.wheels[0] && commit.t <= timing.raf.at(-1) + 50
      );
      const inputToCommit = timing.wheels
        .map((t: number) => zoomCommits.find((commit: any) => commit.t >= t)?.t - t)
        .filter((duration: number | undefined): duration is number => duration !== undefined);
      const inputToStart = timing.wheels
        .map((t: number) => zoomCommits.find((commit: any) => commit.startedAt >= t)?.startedAt - t)
        .filter((duration: number | undefined): duration is number => duration !== undefined);
      const commitToDraw = zoomCommits
        .map((commit: any) => zoomFrames.find((frame: any) => frame.t >= commit.t)?.t - commit.t)
        .filter((duration: number | undefined): duration is number => duration !== undefined);
      const zoomLayouts = w.__zoomPerf.samples.filter(
        (sample: any) => sample.t >= timing.wheels[0] && sample.t <= timing.raf.at(-1) + 50
      );
      const viewerRenders = (w.__zoomPerf.viewerRenders ?? []).filter(
        (render: any) => render.t >= timing.wheels[0] && render.t <= timing.raf.at(-1) + 50
      );
      const workspaceRenders = (w.__zoomPerf.workspaceRenders ?? []).filter(
        (render: any) => render.t >= timing.wheels[0] && render.t <= timing.raf.at(-1) + 50
      );
      const changedDeps = events
        .filter(
          (event: any) =>
            event.type === 'marker' &&
            event.label === 'sequence-layout-recompute-deps' &&
            event.t >= timing.wheels[0] &&
            event.t <= timing.raf.at(-1) + 50
        )
        .flatMap((event: any) => event.data?.changed ?? []);
      return {
        frames: frames.length,
        drawP95: percentile(frames.map((frame: any) => frame.durMs)),
        layoutP95: percentile(layout),
        geometryP95: percentile(geometry),
        morphP95: percentile(morphs.map((morph: any) => morph.durMs)),
        morphMax: Math.max(...morphs.map((morph: any) => morph.durMs)),
        morphTotal: morphs.reduce((sum: number, morph: any) => sum + morph.durMs, 0),
        rafP95: percentile(rafIntervals),
        rafMax: Math.max(...rafIntervals),
        idleRafP95: percentile(idleRafIntervals),
        rafFrames: timing.raf.length,
        zoomDurationMs: timing.raf.at(-1) - timing.wheels[0],
        zoomDrawTotalMs: zoomFrames.reduce((sum: number, frame: any) => sum + frame.durMs, 0),
        inputToDrawP95: percentile(inputToDraw),
        inputToCommitP95: percentile(inputToCommit),
        inputToStartP95: percentile(inputToStart),
        commitWorkP95: percentile(zoomCommits.map((commit: any) => commit.workMs ?? 0)),
        viewerRenderP95: percentile(viewerRenders.map((render: any) => render.durMs)),
        viewerRenderMax: Math.max(...viewerRenders.map((render: any) => render.durMs)),
        viewerRenders: viewerRenders.length,
        workspaceRenderP95: percentile(workspaceRenders.map((render: any) => render.durMs)),
        workspaceRenders: workspaceRenders.length,
        commitToDrawP95: percentile(commitToDraw),
        zoomWheelEvents: timing.wheels.length,
        storeZoomWrites: timing.storeZoomWrites.length,
        zoomDraws: zoomFrames.length,
        zoomLayouts: zoomLayouts.length,
        layoutMax: Math.max(...zoomLayouts.map((sample: any) => sample.durMs)),
        layoutComponents: Object.fromEntries(
          ['annScanMs', 'cdsScanMs', 'primerScanMs', 'orfScanMs', 'complementMs', 'packingMs'].map(
            (key) => [key, percentile(zoomLayouts.map((sample: any) => sample[key] ?? 0))]
          )
        ),
        layoutPhases: Object.fromEntries(
          ['currentPlan', 'futurePlan', 'rowOffsets', 'finish'].map((key) => [
            key,
            percentile(zoomLayouts.map((sample: any) => sample.phases?.[key] ?? 0)),
          ])
        ),
        changedDeps: changedDeps.reduce((counts: Record<string, number>, key: string) => {
          counts[key] = (counts[key] ?? 0) + 1;
          return counts;
        }, {}),
        geometrySamples: geometry.length,
        layoutSamples: layout.length,
        maxVisibleRows: Math.max(...frames.map((frame: any) => frame.visibleLineCount ?? 0)),
        sequenceLength: w.__canvasContentReport.sequenceLength,
        source: w.__canvasLastDrawnRows.source,
        finalCdsProgress: w.__sequenceViewerDiagnostics.layoutGeometry().config.cdsDetailProgress,
        zoom: w.__zoomPerf.commitFlushes.length,
        components: Object.fromEntries(
          ['annotationsMs', 'sequenceMs', 'complementMs', 'otherMs'].map((key) => [
            key,
            percentile(frames.map((frame: any) => frame[key] ?? 0)),
          ])
        ),
      };
    });
    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__fullGenomeZoomTiming.disposeStore()
    );
    await info.attach('full-genome-hardware-frame-budget', {
      body: JSON.stringify({ renderer, ...metrics }, null, 2),
      contentType: 'application/json',
    });
    console.log('hardware frame budget', JSON.stringify({ renderer, ...metrics }));
    const timeline = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      return {
        raf: w.__fullGenomeZoomTiming.raf,
        wheels: w.__fullGenomeZoomTiming.wheels,
        draws: w.__diag.events().filter((event: any) => event.type === 'render-frame'),
        layouts: w.__zoomPerf.samples,
        morphs: w.__zoomPerf.trackMorphs,
        commits: w.__zoomPerf.commitFlushes,
        viewerRenders: w.__zoomPerf.viewerRenders,
      };
    });
    await info.attach('complete-genome-hardware-frame-timeline', {
      body: JSON.stringify(timeline),
      contentType: 'application/json',
    });
    expect(metrics.sequenceLength).toBe(4_641_652);
    if (zoomMode === 'CDS transition') {
      expect(metrics.finalCdsProgress).toBeGreaterThan(0);
      expect(metrics.finalCdsProgress).toBeLessThan(1);
    }
    expect(metrics.frames).toBeGreaterThanOrEqual(16);
    expect(metrics.layoutSamples).toBeGreaterThanOrEqual(8);
    hardwareBudget().atMost('dense zoom draw p95', metrics.drawP95, 16.7);
    hardwareBudget().atMost('the entire dense zoom frame must meet 60 FPS', metrics.rafP95, 17);
    hardwareBudget().atMost('dense zoom layout p95', metrics.layoutP95, 16.7);
    expect(metrics.geometrySamples).toBeGreaterThanOrEqual(8);
    hardwareBudget().atMost('dense zoom geometry p95', metrics.geometryP95, 16.7);
    expect(metrics.storeZoomWrites, 'wheel zoom persistence is coalesced').toBe(1);
    await assertCanvasHasContent(page, 'sequence-canvas-main');
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('minimum-zoom native momentum hands off immediately to a fresh gentle scroll', async ({
  page,
  electronApp,
}, info) => {
  test.skip(process.platform !== 'darwin', 'Physical AppKit phases require macOS');
  const wheel = await createNativeWheelInput(electronApp, info);
  await wheel.prepare();
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBeLessThanOrEqual(0.201);
  await waitForScreenTrackStillness(page);
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  const scroll = page.getByTestId('sequence-scroll-container');
  const box = await scroll.boundingBox();
  if (!box) throw Error('Missing minimum-zoom viewport');
  const point = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.5 };
  await page.mouse.move(point.x, point.y);
  await readNativeWheelDiagnostics(electronApp);
  await observeNativeWheelDelivery(page);
  const frame = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  const before = await scroll.evaluate((node) => node.scrollTop);
  await wheel(point, { deltaY: 8, phase: 1, command: true });
  for (let packet = 0; packet < 12; packet++)
    await wheel(point, { deltaY: 8, phase: 4, command: true });
  await wheel(point, { deltaY: 0, phase: 8, command: true });
  await wheel(point, { deltaY: 8, phase: 0, momentum: 1 });
  await frame();
  const pausedMomentumSample = await page.evaluateHandle(() => () => ({
    scrollTop: document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!
      .scrollTop,
    drawScrollTop: (window as unknown as DesktopTestWindow).__canvasLastDrawnFrame?.scrollTop,
    zoom: (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel,
  }));
  const pausedMomentum = await observeAnimationFrames(page, pausedMomentumSample, 400);
  await info.attach('minimum-zoom-paused-momentum', {
    body: JSON.stringify(pausedMomentum),
    contentType: 'application/json',
  });
  expect(
    pausedMomentum.frames.every(({ state }) => state.scrollTop === before),
    'the complete native momentum pause must leave the sequence position unchanged'
  ).toBe(true);
  await wheel(point, { deltaY: 4, phase: 0, momentum: 2 });
  await frame();
  expect(
    await scroll.evaluate((node) => node.scrollTop),
    'zoom overflow and its delayed momentum may not scroll'
  ).toBe(before);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
          .zooming
    )
  ).toBe(false);

  await wheel(point, { deltaY: 4, phase: 1 });
  await frame();
  console.log(
    'native first-scroll packet',
    JSON.stringify({
      native: await readNativeWheelDiagnostics(electronApp),
      dom: await page.evaluate(() => ({
        packets: (window as unknown as DesktopTestWindow).__nativeWheelSeen,
        capability: (window as unknown as DesktopTestWindow).electronAPI?.sequenceWheel
          ?.nativeGestureOwnership,
        scope: document.querySelector('[data-sequence-wheel-zoom-viewport]') !== null,
      })),
    })
  );
  expect(
    await scroll.evaluate((node) => node.scrollTop),
    'the new gesture must start within two refreshes'
  ).toBeGreaterThan(before);
  await expect
    .poll(() => scroll.evaluate((node) => node.scrollTop), { timeout: 300, intervals: [16] })
    .toBe(before + 4);
  await wheel(point, { deltaY: 4, phase: 4 });
  await frame();
  expect(await scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(before + 4);
  await expect
    .poll(() => scroll.evaluate((node) => node.scrollTop), { timeout: 300, intervals: [16] })
    .toBe(before + 8);
  await wheel(point, { deltaY: 0, phase: 8 });
  const mouseBefore = await scroll.evaluate((node) => node.scrollTop);

  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__mouseHandoffPaint = new Promise<{
      scrollTop: number;
      elapsedMs: number;
    }>((resolve) => {
      const onWheel = (event: WheelEvent) => {
        if (event.metaKey || event.ctrlKey || event.deltaY !== 1) return;
        window.removeEventListener('wheel', onWheel, true);
        const deliveredAt = performance.now();
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const viewport = document.querySelector<HTMLElement>(
              '[data-testid="sequence-scroll-container"]'
            );
            if (!viewport) throw Error('Missing native mouse scroll viewport');
            resolve({
              scrollTop: viewport.scrollTop,
              elapsedMs: performance.now() - deliveredAt,
            });
          })
        );
      };
      window.addEventListener('wheel', onWheel, true);
    });
  });
  await wheel(point, { deltaY: 1, phase: 0, command: true });
  await wheel(point, { deltaY: 1, phase: 0 });
  await frame();
  console.log(
    'native mouse handoff delivery',
    JSON.stringify({
      native: await readNativeWheelDiagnostics(electronApp),
      dom: await page.evaluate(() => (window as unknown as DesktopTestWindow).__nativeWheelSeen),
    })
  );
  const mousePaint = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__mouseHandoffPaint
  );
  console.log(
    'native mouse delivered-to-paint',
    JSON.stringify({
      ...mousePaint,
      mouseBefore,
      expectedScrollTop: mouseBefore + 1,
      currentScrollTop: await scroll.evaluate((node) => node.scrollTop),
    })
  );
  expect(
    mousePaint.scrollTop,
    'an unphased wheel packet also takes ownership immediately'
  ).toBeGreaterThan(mouseBefore);
  await expect
    .poll(() => scroll.evaluate((node) => node.scrollTop), { timeout: 300, intervals: [16] })
    .toBe(mouseBefore + 1);
  const nativePackets = await readNativeWheelDiagnostics(electronApp);
  expect(nativePackets.reduce((n: number, p: { seen: number }) => n + p.seen, 0)).toBe(21);
  expect(nativePackets.reduce((n: number, p: { suppressed: number }) => n + p.suppressed, 0)).toBe(
    0
  );
  expect(nativePackets.reduce((n: number, p: { consumed: number }) => n + p.consumed, 0)).toBe(0);
  const delivered = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__nativeWheelSeen
  );
  const rejectedMomentum = delivered.filter((input: { momentum: boolean }) => input.momentum);
  expect(
    rejectedMomentum.length,
    'the original momentum remains visible to browser capture'
  ).toBeGreaterThan(0);
  expect(
    rejectedMomentum.every((input: { prevented: boolean }) => input.prevented),
    'revoked zoom momentum is prevented before it reaches the viewer'
  ).toBe(true);
  assertNativeWheelPackets(delivered, [
    { deltaY: 8, phase: 1, command: true },
    ...Array.from({ length: 12 }, () => ({ deltaY: 8, phase: 4, command: true })),
    { deltaY: 0, phase: 8, command: true },
    { deltaY: 8, phase: 0, momentum: 1 },
    { deltaY: 4, phase: 0, momentum: 2 },
    { deltaY: 4, phase: 1 },
    { deltaY: 4, phase: 4 },
    { deltaY: 0, phase: 8 },
    { deltaY: 1, phase: 0, command: true },
    { deltaY: 1, phase: 0 },
  ]);
  const freshScroll = delivered.filter(
    (packet: { metaKey: boolean; ctrlKey: boolean; momentum: boolean; deltaY: number }) =>
      !packet.metaKey && !packet.ctrlKey && !packet.momentum && packet.deltaY !== 0
  );
  expect(
    freshScroll.reduce((sum: number, packet: { deltaY: number }) => sum + packet.deltaY, 0),
    'the complete fresh scroll distance survives browser coalescing'
  ).toBe(9);
  expect(
    freshScroll.every((packet: { prevented: boolean }) => !packet.prevented),
    'fresh scrolling remains eligible after the revoked momentum'
  ).toBe(true);
  expect(
    delivered.every(
      (p: { x: number; y: number }) => Math.abs(p.x - point.x) < 1 && Math.abs(p.y - point.y) < 1
    ),
    'native packets must reach the intended CSS pointer point'
  ).toBe(true);
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
});

test.describe('minimum-zoom scroll performance', () => {
  test('complete MG1655 minimum-zoom burst scrolling and immediate handoff', async ({
    page,
    electronApp,
  }, info) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
    await electronApp.evaluate(({ BrowserWindow }) => {
      const events: unknown[] = [];
      (globalThis as any).__minimumScrollNativeInputs = events;
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.on('input-event', (_event, input) => {
          if (events.length < 1000) events.push({ t: Date.now(), ...input });
        });
    });
    const slider = page.getByTestId('sequence-pane-zoom-slider');
    await slider.focus();
    await page.keyboard.press('Home');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
        )
      )
      .toBeLessThanOrEqual(0.201);
    await waitForScreenTrackStillness(page);
    await page.evaluate(() =>
      (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(2_000_001)
    );
    const scroll = page.getByTestId('sequence-scroll-container');
    const box = await scroll.boundingBox();
    if (!box) throw Error('Missing minimum-zoom sequence viewport');
    const point = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.5 };
    await page.mouse.move(point.x, point.y);
    const nativeWheel = await createNativeWheelInput(electronApp, info);
    await nativeWheel.prepare();
    await waitForScreenTrackStillness(page);
    await readNativeWheelDiagnostics(electronApp);
    const presentationMs = await measurePresentationIntervalMs(page);
    const mouseStart = await scroll.evaluate((node) => node.scrollTop);

    const mouseDelta = 120;
    const mouseTrace = await recordSequenceFrameTrace(page, async () => {
      await nativeWheel(point, { deltaY: 3, phase: 0, precise: false });
    });
    const positions = [...new Set(mouseTrace.frames.map((frame) => frame.scrollTop))];
    hardwareBudget().atLeast(
      'one mouse-wheel notch must present multiple intermediate positions',
      positions.filter((y) => y > mouseStart && y < mouseStart + mouseDelta).length,
      4
    );
    expect(await scroll.evaluate((node) => node.scrollTop)).toBe(mouseStart + mouseDelta);
    const mouseSummary = summarizeSequenceFrameTrace(mouseTrace, 4_641_652);
    expect(mouseSummary.blankSamples).toBe(0);
    expect(mouseSummary.staleScrollSamples).toBe(0);
    hardwareBudget().atMost('mouse wheel to draw p95', mouseSummary.wheelToDrawP95, 33.4);
    await info.attach('animated-mouse-wheel', {
      body: JSON.stringify({ summary: mouseSummary, ...mouseTrace }),
      contentType: 'application/json',
    });
    const burstStart = await scroll.evaluate((node) => node.scrollTop);
    const nativeSeenBeforeBurst = (await readNativeWheelDiagnostics(electronApp)).reduce(
      (n: number, p: { seen: number }) => n + p.seen,
      0
    );
    let inputTimes: number[] = [];

    const trace = await recordSequenceFrameTrace(page, async () => {
      const packets = [1, -1, 1].flatMap((direction) => [
        ...Array.from({ length: 90 }, (_, i) => ({
          deltaY: direction * 8,
          phase: i === 0 ? 1 : 4,
        })),
        { deltaY: 0, phase: 8 },
      ]);
      inputTimes = await nativeWheel.burst(point, packets, presentationMs / 2);
    });
    await info.attach('burst-scroll-destination', {
      body: JSON.stringify({
        burstStart,
        wanted: burstStart + 720,
        actual: await scroll.evaluate((node) => node.scrollTop),
        trace,
      }),
      contentType: 'application/json',
    });
    expect(await scroll.evaluate((node) => node.scrollTop)).toBe(burstStart + 720);
    expect(inputTimes).toHaveLength(273);
    const nativePackets = await readNativeWheelDiagnostics(electronApp);
    expect(
      nativePackets.reduce((n: number, p: { seen: number }) => n + p.seen, 0) -
        nativeSeenBeforeBurst
    ).toBe(273);
    expect(
      nativePackets.reduce((n: number, p: { suppressed: number }) => n + p.suppressed, 0)
    ).toBe(0);
    await info.attach('minimum-zoom-native-packet-times', {
      body: JSON.stringify({ presentationMs, inputTimes, nativePackets, nativeSeenBeforeBurst }),
      contentType: 'application/json',
    });
    const summary = summarizeSequenceFrameTrace(trace, 4_641_652);
    expect(summary.wheelEvents).toBeGreaterThan(20);
    await info.attach('minimum-zoom-burst-frames', {
      body: JSON.stringify({ summary, ...trace }),
      contentType: 'application/json',
    });
    writeFileSync(
      info.outputPath('minimum-zoom-burst-frames.json'),
      JSON.stringify({ summary, ...trace })
    );
    await info.attach('minimum-zoom-native-input-events', {
      body: JSON.stringify(
        await electronApp.evaluate(() => (globalThis as any).__minimumScrollNativeInputs)
      ),
      contentType: 'application/json',
    });
    console.log('minimum-zoom burst', JSON.stringify({ presentationMs, ...summary }));
    expect(
      (inputTimes.at(-1)! - inputTimes[0]) / 272,
      'native input must arrive at least once per measured presentation interval'
    ).toBeLessThanOrEqual(presentationMs * 1.0625);
    expect(summary.blankSamples).toBe(0);
    expect(summary.canvasResizes).toBe(0);
    expect(summary.unpaintedWheels).toBe(0);
    hardwareBudget().atMost('minimum-zoom wheel to draw p95', summary.wheelToDrawP95, 33.4);
    hardwareBudget().atMost('minimum-zoom frame p95', summary.rafP95, 17);
    hardwareBudget().atMost('minimum-zoom app-work frame stalls', summary.rafOver33_4AppBusy, 0);
    hardwareBudget().atMost(
      'steady minimum-zoom scroll must not create a long task',
      summary.longTasks,
      0
    );
    expect(
      summary.staleScrollSamples,
      'scroll geometry and GPU paint must advance in the same frame'
    ).toBe(0);

    const before = await scroll.evaluate((node) => node.scrollTop);
    await scroll.hover();
    const hoverBounds = await scroll.boundingBox();
    if (!hoverBounds) throw Error('Missing minimum-zoom sequence viewport');
    const hoverPoint = {
      x: hoverBounds.x + hoverBounds.width / 2,
      y: hoverBounds.y + hoverBounds.height / 2,
    };
    await page.keyboard.down('ControlOrMeta');
    await nativeWheel(hoverPoint, { deltaY: 8, phase: 1, command: true });
    await nativeWheel(hoverPoint, { deltaY: 0, phase: 8, command: true });
    await page.keyboard.up('ControlOrMeta');
    await nativeWheel(hoverPoint, { deltaY: 8, phase: 1 });
    await nativeWheel(hoverPoint, { deltaY: 0, phase: 8 });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    const after = await scroll.evaluate((node) => node.scrollTop);
    expect(after - before, 'a fresh small scroll must start within two refreshes').toBeGreaterThan(
      0
    );
    expect(after - before).toBeLessThanOrEqual(8);
    await expect
      .poll(() => scroll.evaluate((node) => node.scrollTop), { timeout: 300, intervals: [16] })
      .toBe(before + 8);
    await assertCanvasHasContent(page, 'sequence-canvas-main');
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test('complete MG1655 minimum-zoom gesture and repeated full scroll expose every frame', async ({
  page,
  nativeWheel,
}, info) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sequenceLength = 4_641_652;
  await openDocument(page, fixturePath('mg1655Complete'), sequenceLength);
  const renderer = await page.getByTestId('sequence-canvas-main').evaluate((element) => {
    const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return extension
      ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
  });
  test.skip(/SwiftShader|llvmpipe|software/i.test(renderer), 'Frame timing needs a hardware GPU');
  console.log('every-frame renderer', renderer);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
        ),
      {
        timeout: 60_000,
      }
    )
    .toBeLessThanOrEqual(0.201);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
            .zooming
      )
    )
    .toBe(false);
  const minZoom = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
  );
  const scroll = page.getByTestId('sequence-scroll-container');
  const box = await scroll.boundingBox();
  if (!box) throw Error('Missing complete-genome sequence viewport');
  const extent = await scroll.evaluate((node) => node.scrollHeight - node.clientHeight);
  const wheelStep = Math.max(180, Math.min(2000, Math.ceil(extent / 50)));
  const point = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.5 };
  await page.mouse.move(point.x, point.y);

  const save = async (
    name: string,
    trace: Awaited<ReturnType<typeof recordSequenceFrameTrace>>
  ) => {
    const summary = summarizeSequenceFrameTrace(trace, sequenceLength);
    const path = info.outputPath(`${name}-every-frame.json`);
    writeFileSync(path, JSON.stringify({ summary, ...trace }));
    await info.attach(`${name}-every-frame`, { path, contentType: 'application/json' });
    console.log('minimum-zoom frames', JSON.stringify({ name, minZoom, wheelStep, ...summary }));
    return summary;
  };
  const scrollSummaries = [];
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      1
    )
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

  for (let lap = 0; lap < 2; lap++) {
    let progressBp = 0;
    let previousBp = await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
          .centerBp as number
    );
    const trace = await recordSequenceFrameTrace(
      page,
      async () => {
        for (let packet = 0; packet < 100 && progressBp < sequenceLength; packet++) {
          await nativeWheel(point, { deltaY: wheelStep, phase: packet === 0 ? 1 : 4 });
          const nextBp = await page.evaluate(
            () =>
              new Promise<number>((resolve) =>
                requestAnimationFrame(() =>
                  resolve(
                    (
                      window as unknown as DesktopTestWindow
                    ).__sequenceViewerDiagnostics.viewportAnchor().centerBp
                  )
                )
              )
          );
          const advance =
            (((nextBp - previousBp) % sequenceLength) + sequenceLength) % sequenceLength;
          if (advance < sequenceLength / 4) progressBp += advance;
          previousBp = nextBp;
        }
        await nativeWheel(point, { deltaY: 0, phase: 8 });
      },
      { compositorTrace: process.env.DNA_COMPOSITOR_TRACE === '1' }
    );
    scrollSummaries.push(await save(`scroll-lap-${lap + 1}`, trace));
  }

  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  const zoomTrace = await recordSequenceFrameTrace(
    page,
    async () => {
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      for (let packet = 0; packet < 32; packet++) {
        await nativeWheel(point, { deltaY: -5, phase: packet === 0 ? 1 : 4, command: true });
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        );
      }
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    },
    { compositorTrace: process.env.DNA_COMPOSITOR_TRACE === '1' }
  );
  const zoomSummary = await save('zoom-minimum-to-double', zoomTrace);

  expect(minZoom).toBeCloseTo(0.2, 2);
  expect(scrollSummaries[0].scrollLaps).toBeGreaterThanOrEqual(0.95);
  expect(scrollSummaries[1].scrollLaps).toBeGreaterThanOrEqual(0.95);
  expect(zoomSummary.zoomEnd).toBeGreaterThanOrEqual(minZoom * 1.9);
  for (const summary of [...scrollSummaries, zoomSummary]) {
    expect(summary.blankSamples).toBe(0);
    expect(summary.canvasResizes, 'scroll and zoom must retain their GPU backing surfaces').toBe(0);
    expect(summary.maxDrawRows).toBeLessThan(32);
    expect(summary.unpaintedWheels).toBe(0);
    hardwareBudget().atMost('complete-genome wheel to draw p95', summary.wheelToDrawP95, 33.4);
    hardwareBudget().atMost(
      'the complete-genome gesture should present at 60 FPS',
      summary.rafP95,
      17
    );
    hardwareBudget().atMost(
      'scroll may not incur an app-work frame stall',
      summary.rafOver33_4AppBusy,
      0
    );
  }
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

dpr2(
  'complete MG1655 large-viewport scroll zoom hover selection and pane-change journey',
  async ({ page, electronApp }, info) => {
    test.setTimeout(600_000);
    expect(process.platform).toBe('darwin');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare({ width: 3290, height: 1890 });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([3290, 1890]);
    await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
    await page.getByTestId('sequence-renderer-visibility-sequence').click();
    const slider = page.getByTestId('sequence-pane-zoom-slider');
    await slider.fill('20');
    await waitForScreenTrackStillness(page);
    await scrollWrapToPosition(page, 4_183_000);
    await waitForScreenTrackStillness(page);
    const device = await page.getByTestId('sequence-canvas-main').evaluate((element) => {
      const canvas = element as HTMLCanvasElement,
        gl = canvas.getContext('webgl2')!;
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        width: canvas.width,
        height: canvas.height,
        dpr: devicePixelRatio,
        renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
      };
    });
    test.skip(
      !FRAME_BUDGETS_ENFORCED && (device.width < 3840 || device.height < 2160),
      'The 4K journey needs the reference display; this shared runner does not have one'
    );
    expect(device.dpr).toBe(2);
    expect(device.width).toBeGreaterThanOrEqual(3840);
    expect(device.height).toBeGreaterThanOrEqual(2160);
    expect(device.renderer).not.toMatch(/SwiftShader|llvmpipe|software/i);
    const initialTarget = await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = document
        .querySelector('[data-testid="sequence-canvas-interactive"]')!
        .getBoundingClientRect();
      for (const row of (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.layoutGeometry().rows)
        for (const cds of row.cds)
          for (const pill of cds.namePills ?? []) {
            const x = pill.x + pill.w / 2 + (row.xOffset ?? 0),
              y = pill.y + pill.h / 2 - sc.scrollTop;
            if (
              cds.name === 'rpoB' &&
              x > 20 &&
              x < rect.width - 20 &&
              y > 20 &&
              y < sc.clientHeight - 20
            )
              return {
                x: rect.x + x,
                y: rect.y + y,
                start: cds.start,
                end: cds.end,
                name: cds.name,
              };
          }
      throw Error('Missing visible rpoB name for the large-viewport journey');
    });
    await page.mouse.move(initialTarget.x, initialTarget.y);
    await expect(page.getByTestId('annotation-hover-tooltip').locator('div').first()).toHaveText(
      initialTarget.name
    );
    await page.mouse.click(initialTarget.x, initialTarget.y);
    const selectedName = () =>
      page.evaluate(() => {
        const bridge = Object.values(
          (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
        )[0] as any;
        return bridge?.getSelectedAnnotation?.()?.name;
      });
    await expect.poll(selectedName).toBe(initialTarget.name);
    const viewportWidth = (await page.getByTestId('sequence-scroll-container').boundingBox())!
      .width;
    const onset = Math.max(0.2, (viewportWidth + 256) / 3000);
    const sliderStep = (pitch: number) => Math.round(pitch / 0.08 / 0.2) * 0.2;
    const bands = [
      { name: 'minimum', zoom: 0.2 },
      { name: 'label-lift', zoom: sliderStep(onset * 0.8125) },
      { name: 'color-transition', zoom: sliderStep(onset * 1.125) },
      { name: 'height-crossover', zoom: 52.6 },
      { name: 'maximum-detail', zoom: 118.4 },
    ];
    const summaries: Record<string, unknown>[] = [];
    const handoffs: unknown[] = [];
    for (const band of bands) {
      await page.getByTestId('sequence-renderer-visibility-sequence').click();
      await page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        w.__zoomControlInputs = [];
        const input = document.querySelector<HTMLInputElement>(
          '[data-testid="sequence-pane-zoom-slider"]'
        )!;
        input.addEventListener(
          'input',
          () => {
            const value = input.value;
            setTimeout(() => {
              const state = w.__sequenceViewerDiagnostics.frameState();
              w.__zoomControlInputs.push({
                t: performance.now(),
                value,
                zoom: state.zoomLevel,
                pending: state.pendingZoomCommit,
                zooming: state.zooming,
                frame: state.requestedFrame,
              });
            }, 0);
          },
          { once: true }
        );
      });
      const controlTrace = await recordSequenceFrameTrace(page, async () => {
        await slider.fill(band.zoom.toFixed(1));
        await waitForScreenTrackStillness(page);
      });
      writeFileSync(
        info.outputPath(`${band.name}-control.json.gz`),
        gzipSync(
          JSON.stringify({
            ...controlTrace,
            control: await page.evaluate(() => ({
              inputs: (window as unknown as DesktopTestWindow).__zoomControlInputs,
              flushes: (window as unknown as DesktopTestWindow).__zoomPerf?.commitFlushes,
              commits: (window as unknown as DesktopTestWindow).__zoomPerf?.commits,
              anchors: (window as unknown as DesktopTestWindow).__zoomPerf?.anchorCaptures,
              state: (
                window as unknown as DesktopTestWindow
              ).__sequenceViewerDiagnostics.frameState(),
              sliderValue: document.querySelector<HTMLInputElement>(
                '[data-testid="sequence-pane-zoom-slider"]'
              )!.value,
            })),
          })
        )
      );
      await expect
        .poll(
          () =>
            page.evaluate(
              () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
            ),
          {
            message: `${band.name}: the requested slider zoom must reach the canvas`,
          }
        )
        .toBeCloseTo(band.zoom, 5);
      const rect = (await page.getByTestId('sequence-scroll-container').boundingBox())!;
      const bar = (await slider.boundingBox())!;
      const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const barPoint = { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 };
      for (const route of [
        'trackpad-scroll',
        'mouse-scroll',
        'command-zoom',
        'bar-zoom',
      ] as const) {
        const zooming = route.endsWith('zoom');
        const precise = route !== 'mouse-scroll';
        const firstDirection = zooming && band.zoom < 100 ? -1 : 1;
        const packets: NativeWheelPacket[] = Array.from({ length: 256 }, (_, i) => ({
          deltaY:
            firstDirection *
            (Math.floor(i / 16) % 2 === 0 ? 1 : -1) *
            (zooming ? 1 : precise ? 6 : 1),
          precise,
          command: route === 'command-zoom',
          phase: precise ? (i === 0 ? 1 : 4) : 0,
        }));
        if (precise) packets.push({ deltaY: 0, phase: 8, command: route === 'command-zoom' });
        const sourceTimes: number[][] = [];
        await page.mouse.move(
          zooming && route === 'bar-zoom' ? barPoint.x : point.x,
          zooming && route === 'bar-zoom' ? barPoint.y : point.y
        );
        const name = `${band.name}-${route}`;

        const cpu =
          process.env.DNA_PROFILE_SEQUENCE_STAGE === name
            ? await page.context().newCDPSession(page)
            : null;
        if (cpu) {
          await cpu.send('Profiler.enable');
          await cpu.send('Profiler.start');
        }
        const trace = await recordSequenceFrameTrace(page, async () => {
          sourceTimes.push(
            await native.burst(route === 'bar-zoom' ? barPoint : point, packets, precise ? 8 : 20)
          );
        });
        if (cpu) {
          const { profile } = await cpu.send('Profiler.stop');
          const profilePath = info.outputPath(`${name}.cpuprofile`);
          writeFileSync(profilePath, JSON.stringify(profile));
          await info.attach(`${name}-cpu`, { path: profilePath, contentType: 'application/json' });
          await cpu.detach();
        }
        const summary = summarizeSequenceFrameTrace(trace, 4_641_652);
        summaries.push({ name, ...summary });
        const path = info.outputPath(`${name}.json`);
        writeFileSync(
          path,
          JSON.stringify({ device, band, route, sourceTimes, packets, summary, ...trace })
        );
        await info.attach(name, { path, contentType: 'application/json' });
        console.log('large-viewport journey', JSON.stringify({ name, device, ...summary }));
        expect(summary.wheelEvents).toBeGreaterThan(100);
        expect(
          summary.movingWheelEvents,
          `${name}: native motion must actually arrive`
        ).toBeGreaterThan(100);
        if (zooming) {
          const zooms = trace.frames.map((frame) => frame.zoom!).filter(Number.isFinite);
          expect(
            Math.max(...zooms) - Math.min(...zooms),
            `${name}: visible zoom must change`
          ).toBeGreaterThan(0.0001);
        }
        expect(summary.rendererFrames).toBeGreaterThan(60);
        expect(summary.blankSamples).toBe(0);
        expect(summary.canvasResizes).toBe(0);

        expect.soft(summary.unpaintedWheels, name).toBe(0);
        const soft = { soft: true };
        hardwareBudget().atMost(
          `${name}: input to scientific draw`,
          summary.wheelToDrawP95,
          33.4,
          soft
        );
        hardwareBudget().atMost(`${name}: sustained 60 Hz cadence`, summary.rafMean, 17, soft);
        hardwareBudget().atMost(
          `${name}: 95% of frames within one refresh`,
          summary.rafP95BudgetMs,
          16.7,
          soft
        );
        hardwareBudget().atMost(`${name}: drawing budget`, summary.drawP95, 16.7, soft);
        hardwareBudget().atMost(
          `${name}: app-caused stalls`,
          summary.rafOver33_4AppBusy,
          zooming ? 1 : 0,
          soft
        );
        if (!zooming) expect(summary.staleScrollSamples).toBe(0);
        await expect.poll(selectedName).toBe(initialTarget.name);
      }

      const beforeHandoff = await page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        return {
          anchor: w.__sequenceViewerDiagnostics.viewportAnchor(),
          mirroredCenter: w.__test.workspaceViewer.getLastViewportCenterBp(),
          mapCenter: w.__test.workspaceViewer.getWebglCameraCenter(),
          cpr: w.__canvasLastDrawnFrame.cpr,
        };
      });
      const center = beforeHandoff.anchor.centerBp;
      for (const destination of ['horizontal', 'vertical', 'map', 'sequence']) {
        await page
          .getByTestId(
            destination === 'horizontal' || destination === 'vertical'
              ? `sequence-map-placement-${destination}`
              : `sequence-renderer-visibility-${destination}`
          )
          .click();
        if (destination !== 'map') {
          let observed: unknown;
          await expect
            .configure({ soft: true })
            .poll(
              async () => {
                const state = await page.evaluate((center) => {
                  const w = window as unknown as DesktopTestWindow,
                    anchor = w.__sequenceViewerDiagnostics.viewportAnchor();
                  return {
                    center,
                    anchor,
                    cpr: w.__canvasLastDrawnFrame.cpr,
                    mapCenter: w.__test.workspaceViewer.getWebglCameraCenter(),
                    withinRow: Math.abs(anchor.centerBp - center) <= w.__canvasLastDrawnFrame.cpr,
                  };
                }, center);
                observed = state;
                return state.withinRow;
              },
              { message: `${band.name}: ${destination} must preserve the focused viewport` }
            )
            .toBe(true);
          handoffs.push({ band, destination, before: beforeHandoff, observed });
          writeFileSync(info.outputPath('pane-handoffs.json'), JSON.stringify(handoffs));
        }
        await expect.poll(selectedName).toBe(initialTarget.name);
      }
    }
    await info.attach('large-viewport-journey-summary', {
      body: JSON.stringify({ device, summaries }),
      contentType: 'application/json',
    });
    await assertCanvasHasContent(page, 'sequence-canvas-main');
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

dpr2(
  'complete MG1655 rapid native zoom crosses every CDS morph stage in both directions',
  async ({ page, electronApp }, info) => {
    test.setTimeout(180_000);
    expect(process.platform).toBe('darwin');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare({ width: 3290, height: 1890 });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([3290, 1890]);
    await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
    await page.getByTestId('sequence-renderer-visibility-sequence').click();
    const slider = page.getByTestId('sequence-pane-zoom-slider');
    const viewport = (await page.getByTestId('sequence-scroll-container').boundingBox())!;
    const onset = Math.max(0.2, (viewport.width + 256) / 3000);
    const startingZoom = Math.round((onset * 0.7) / 0.08 / 0.2) * 0.2;
    await slider.fill(startingZoom.toFixed(1));
    await waitForScreenTrackStillness(page);
    await scrollWrapToPosition(page, 4_183_000);
    await waitForScreenTrackStillness(page);
    const device = await page.getByTestId('sequence-canvas-main').evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const gl = canvas.getContext('webgl2')!;
      const extension = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        width: canvas.width,
        height: canvas.height,
        dpr: devicePixelRatio,
        renderer: String(
          gl.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
        ),
      };
    });
    test.skip(
      !FRAME_BUDGETS_ENFORCED && (device.dpr !== 2 || device.width < 3840 || device.height < 2160),
      'The 4K journey needs the reference display; this shared runner does not have one'
    );
    expect(device.dpr).toBe(2);
    expect(device.width).toBeGreaterThanOrEqual(3840);
    expect(device.height).toBeGreaterThanOrEqual(2160);
    expect(device.renderer).not.toMatch(/SwiftShader|llvmpipe|software/i);
    const target = await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = document
        .querySelector('[data-testid="sequence-canvas-interactive"]')!
        .getBoundingClientRect();
      const geometry = (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.layoutGeometry();
      for (const row of geometry.rows)
        for (const cds of row.cds) {
          if (cds.name !== 'rpoB' || !cds.presentation) continue;
          const left = Math.max(cds.start - 1, row.startPos);
          const right = Math.min(cds.end, row.endPos);
          const x =
            geometry.config.marginLeft +
            ((left + right) / 2 - row.startPos) * geometry.config.charWidth +
            (row.xOffset ?? 0);
          const y = cds.presentation.barY + cds.presentation.barHeight / 2 - sc.scrollTop;
          if (x > 20 && x < rect.width - 20 && y > 20 && y < sc.clientHeight - 20)
            return { x: rect.x + x, y: rect.y + y, name: cds.name, start: cds.start, end: cds.end };
        }
      throw Error('Missing visible rpoB body at the fixed rapid-zoom anchor');
    });

    await page.mouse.click(target.x, target.y);
    const selectedName = () =>
      page.evaluate(() => {
        const bridge = Object.values(
          (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
        )[0] as any;
        return bridge?.getSelectedAnnotation?.()?.name;
      });
    await expect.poll(selectedName).toBe('rpoB');
    const packets: NativeWheelPacket[] = [
      ...Array.from({ length: 180 }, (_, i) => ({
        deltaY: i < 90 ? -5 : 5,
        command: true,
        phase: i === 0 ? 1 : 4,
      })),
      { deltaY: 0, phase: 8, command: true },
    ];
    await page.mouse.move(target.x, target.y);
    const pointerTarget = await page.evaluate(({ x, y }) => {
      const viewport = document.querySelector('[data-testid="sequence-scroll-container"]');
      const element = document.elementFromPoint(x, y);
      return {
        withinViewport: Boolean(element && viewport?.contains(element)),
        tag: element?.tagName,
        testId: element?.getAttribute('data-testid'),
        classes: element?.getAttribute('class'),
        element: element?.outerHTML.slice(0, 600),
        viewport: viewport?.getBoundingClientRect().toJSON(),
        window: { width: innerWidth, height: innerHeight },
        ancestors: element
          ? [element, element.parentElement, element.parentElement?.parentElement].map(
              (node) =>
                node && {
                  tag: node.tagName,
                  testId: node.getAttribute('data-testid'),
                  classes: node.getAttribute('class'),
                }
            )
          : [],
      };
    }, target);
    await info.attach('rapid-native-point-readiness', {
      body: JSON.stringify({ target, pointerTarget }, null, 2),
      contentType: 'application/json',
    });
    const pointerPath = info.outputPath('rapid-native-point-readiness.json');
    writeFileSync(pointerPath, JSON.stringify({ target, pointerTarget }, null, 2));
    console.log('native point readiness', JSON.stringify({ target, pointerTarget }));
    expect(pointerTarget.window).toEqual({ width: 3290, height: 1890 });
    expect(
      pointerTarget.withinViewport,
      'native input point must belong to the current viewport'
    ).toBe(true);
    const calibrateMainClock = () =>
      electronApp.evaluate(() => {
        const before = Number(process.hrtime.bigint()) / 1e6;
        const epoch = Date.now();
        const after = Number(process.hrtime.bigint()) / 1e6;
        return { before, epoch, after, epochOffset: epoch - (before + after) / 2 };
      });
    const calibrateRendererClock = () =>
      page.evaluate(() => ({
        epoch: Date.now(),
        timeOrigin: performance.timeOrigin,
        now: performance.now(),
      }));
    const clocksBefore = {
      main: await calibrateMainClock(),
      renderer: await calibrateRendererClock(),
    };
    await startWheelSubmissionLedger(page, {
      canvasSelector: '[data-testid="sequence-canvas-main"]',
      surface: 'wrap',
    });
    await page.evaluate(
      ({ onset, selected }) => {
        const w = window as unknown as DesktopTestWindow;
        const sc = document.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        )!;
        const observer = {
          active: true,
          raf: 0,
          direction: 'in',
          lastDraw: -1,
          lastZoom: w.__canvasContentReport.zoomLevel,
          samples: [] as any[],
          selections: [] as any[],
          seen: new Set<string>(),
        };
        const tick = () => {
          if (!observer.active) return;
          observer.raf = requestAnimationFrame(tick);
          setTimeout(() => {
            if (!observer.active) return;
            const draw = w.__canvasLastDrawnFrame;
            if (!draw || draw.t === observer.lastDraw) return;
            observer.lastDraw = draw.t;
            const zoom = w.__canvasContentReport.zoomLevel;

            if (zoom !== observer.lastZoom)
              observer.direction = zoom > observer.lastZoom ? 'in' : 'out';
            observer.lastZoom = zoom;
            const bridge = Object.values(w.__test.sequenceSelection ?? {})[0] as any;
            observer.selections.push({
              t: draw.t,
              zoom,
              name: bridge?.getSelectedAnnotation?.()?.name,
            });
            const pitch = zoom * 0.08;
            const stage =
              pitch < onset * 0.75
                ? 'overview'
                : pitch < onset * 0.875
                  ? 'label-lift'
                  : pitch <= onset
                    ? 'lifted-label'
                    : pitch < onset * 1.25
                      ? 'colors'
                      : pitch < onset * 1.375
                        ? 'line-rise'
                        : zoom < 52.8
                          ? 'compact-chevron'
                          : 'height-growth';
            const key = `${observer.direction}:${stage}`;
            if (observer.seen.has(key)) return;
            observer.seen.add(key);

            const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
            const candidates = geometry.rows.flatMap((row: any) =>
              row.cds.flatMap((cds: any) => {
                const pose = cds.presentation;
                if (
                  cds.name !== selected.name ||
                  cds.start !== selected.start ||
                  cds.end !== selected.end ||
                  !pose ||
                  pose.barY + pose.barHeight <= sc.scrollTop ||
                  pose.barY >= sc.scrollTop + sc.clientHeight
                )
                  return [];
                return [
                  {
                    row: row.lineIndex,
                    pose,
                    contours: cds.interactionContours,
                    topLines: cds.topLines,
                  },
                ];
              })
            );
            observer.samples.push({
              key,
              t: draw.t,
              zoom,
              scrollTop: sc.scrollTop,
              drawScrollTop: draw.scrollTop,
              vertices: Number(
                document.querySelector<HTMLCanvasElement>('[data-testid="sequence-canvas-main"]')!
                  .dataset.gpuVertices
              ),
              candidates,
            });
          }, 0);
        };
        observer.raf = requestAnimationFrame(tick);
        w.__rapidMorphObserver = observer;
      },
      { onset, selected: target }
    );
    let sourceTimes: number[] = [];
    const cpu =
      process.env.DNA_PROFILE_SEQUENCE_STAGE === 'rapid-native-morph'
        ? await page.context().newCDPSession(page)
        : null;
    if (cpu) {
      await page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        const gl = document
          .querySelector<HTMLCanvasElement>('[data-testid="sequence-canvas-main"]')!
          .getContext('webgl2')!;
        const bind = gl.bindTexture;
        const active = gl.activeTexture;
        const draw = gl.drawArrays;
        let unit = gl.getParameter(gl.ACTIVE_TEXTURE);
        let bound: WebGLTexture | null = null;
        const textures = new Map<WebGLTexture | null, number>();
        const draws: { t: number; texture: number; vertices: number }[] = [];
        gl.activeTexture = function (value) {
          unit = value;
          return active.call(this, value);
        };
        gl.bindTexture = function (target, texture) {
          if (unit === gl.TEXTURE0 && (target === gl.TEXTURE_2D || target === gl.TEXTURE_2D_ARRAY))
            bound = texture;
          return bind.call(this, target, texture);
        };
        gl.drawArrays = function (mode, first, count) {
          if (!textures.has(bound)) textures.set(bound, textures.size);
          draws.push({ t: performance.now(), texture: textures.get(bound)!, vertices: count });
          return draw.call(this, mode, first, count);
        };
        w.__stopRapidGpuProfile = () => {
          gl.bindTexture = bind;
          gl.activeTexture = active;
          gl.drawArrays = draw;
          delete w.__stopRapidGpuProfile;
          return { draws, textures: textures.size };
        };
      });
      await cpu.send('Profiler.enable');
      await cpu.send('Profiler.start');
    }
    const trace = await recordSequenceFrameTrace(page, async () => {
      let deltaY = 0;
      for (const packet of packets) {
        sourceTimes.push(...(await native.burst(target, [packet], 0)));
        if (packet.deltaY === 0) continue;
        deltaY += packet.deltaY;
        await page.waitForFunction(
          (deltaY) => {
            const w = window as unknown as DesktopTestWindow;
            const inputs = w.__wheelSubmissions.inputs;
            return (
              inputs.reduce((sum: number, input: { deltaY: number }) => sum + input.deltaY, 0) ===
                deltaY && w.__canvasLastDrawnFrame?.t > inputs.at(-1).t
            );
          },
          deltaY,
          { timeout: 10_000 }
        );
      }
    });
    if (cpu) {
      const gpu = await page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__stopRapidGpuProfile()
      );
      const gpuPath = info.outputPath('rapid-native-morph-textures.json');
      writeFileSync(gpuPath, JSON.stringify(gpu));
      await info.attach('rapid-native-morph-textures', {
        path: gpuPath,
        contentType: 'application/json',
      });
      const { profile } = await cpu.send('Profiler.stop');
      const path = info.outputPath('rapid-native-morph.cpuprofile');
      writeFileSync(path, JSON.stringify(profile));
      await info.attach('rapid-native-morph-cpu', { path, contentType: 'application/json' });
      await cpu.detach();
    }
    const submissions = await stopWheelSubmissionLedger(page);
    const stages = await page.evaluate(() => {
      const observer = (window as unknown as DesktopTestWindow).__rapidMorphObserver;
      observer.active = false;
      cancelAnimationFrame(observer.raf);
      delete (window as unknown as DesktopTestWindow).__rapidMorphObserver;
      return { samples: observer.samples, selections: observer.selections };
    });
    const clocksAfter = {
      main: await calibrateMainClock(),
      renderer: await calibrateRendererClock(),
    };
    const rawPath = info.outputPath('rapid-native-morph-raw.json');
    writeFileSync(
      rawPath,
      JSON.stringify({
        device,
        target,
        pointerTarget,
        onset,
        startingZoom,
        packets,
        sourceTimes,
        clocksBefore,
        clocksAfter,
        stages,
        submissions,
        ...trace,
        native: await readNativeWheelDiagnostics(electronApp),
      })
    );
    await info.attach('rapid-native-morph-raw', { path: rawPath, contentType: 'application/json' });
    const summary = summarizeSequenceFrameTrace(trace, 4_641_652);
    const percentile95 = (values: number[]) =>
      values.slice().sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
    const uncertaintyMs =
      1 +
      Math.max(
        clocksBefore.main.after - clocksBefore.main.before,
        clocksAfter.main.after - clocksAfter.main.before
      ) /
        2;
    const sourceInRendererClock = sourceTimes.map(
      (t) => t + clocksBefore.main.epochOffset - clocksBefore.renderer.timeOrigin
    );
    const clocksCoherent =
      Math.abs(clocksAfter.main.epochOffset - clocksBefore.main.epochOffset) <= uncertaintyMs &&
      [clocksBefore.renderer, clocksAfter.renderer].every(
        (clock) => Math.abs(clock.epoch - clock.timeOrigin - clock.now) <= uncertaintyMs
      ) &&
      clocksBefore.renderer.timeOrigin === clocksAfter.renderer.timeOrigin;
    const countsCoherent =
      sourceTimes.length === packets.length && submissions.inputs.length === packets.length;
    const deliveryLatencies = countsCoherent
      ? submissions.inputs.map((input, i) => input.t - sourceInRendererClock[i])
      : [];
    const latencyQualified =
      clocksCoherent && countsCoherent && deliveryLatencies.every((ms) => ms >= -uncertaintyMs);
    const nextGpuLatencies = latencyQualified
      ? submissions.inputs.slice(0, 180).map((input, i) => {
          const next = submissions.frames.find((frame) => frame.t >= input.t);
          return next ? next.t - sourceInRendererClock[i] : null;
        })
      : [];
    const gpuLatencies = nextGpuLatencies.filter((ms): ms is number => ms !== null);
    const sourceLatency = {
      qualified: latencyQualified,
      uncertaintyMs,
      clocksBefore,
      clocksAfter,
      sourceInRendererClock,
      sourceToRenderer: latencyQualified
        ? { p95: percentile95(deliveryLatencies), max: Math.max(...deliveryLatencies) }
        : null,

      sourceToNextGpu: latencyQualified
        ? {
            p95: percentile95(gpuLatencies),
            max: Math.max(...gpuLatencies),
            unpainted: nextGpuLatencies.filter((ms) => ms === null).length,
          }
        : null,
    };
    const path = info.outputPath('rapid-native-morph.json');
    writeFileSync(
      path,
      JSON.stringify({
        device,
        target,
        onset,
        startingZoom,
        packets,
        sourceTimes,
        sourceLatency,
        summary,
        stages,
        submissions,
        ...trace,
      })
    );
    await info.attach('rapid-native-morph', { path, contentType: 'application/json' });
    console.log(
      'rapid native morph',
      JSON.stringify({
        device,
        startingZoom,
        summary,
        sourceLatency: { ...sourceLatency, sourceInRendererClock: undefined },
        stages: stages.samples.map((sample: any) => sample.key),
      })
    );
    expect(sourceTimes).toHaveLength(181);
    expect(
      submissions.inputs.filter((input) => input.deltaY !== 0).map((input) => input.deltaY),
      'each native packet reaches the renderer and a submitted frame before the next one'
    ).toEqual(packets.filter((packet) => packet.deltaY !== 0).map((packet) => packet.deltaY));
    expect(packets.filter((packet) => packet.deltaY !== 0)).toHaveLength(180);
    expect(packets.at(-1)).toEqual({ deltaY: 0, phase: 8, command: true });
    const observedPackets = submissions.metadata?.packets ?? [];
    expect(observedPackets).toHaveLength(packets.length);
    expect(
      observedPackets.map(({ precise, phase, momentumPhase, ordinal }) => ({
        precise,
        phase,
        momentumPhase,
        ordinal,
      }))
    ).toEqual(
      packets.map(({ phase }, i) => ({
        precise: true,
        phase,
        momentumPhase: 0,
        ordinal: observedPackets[0].ordinal + i,
      }))
    );
    expect(trace.wheels.map(({ deltaY, zoom }) => ({ deltaY, zoom }))).toEqual(
      submissions.inputs.map(({ deltaY, ctrlKey, metaKey }) => ({
        deltaY,
        zoom: ctrlKey || metaKey,
      }))
    );
    assertNativeWheelPackets(submissions.inputs, packets, { preserveDirectionChanges: true });
    expect(Math.max(...trace.frames.map((frame) => frame.zoom ?? 0))).toBeGreaterThan(52.8);
    for (const direction of ['in', 'out'])
      for (const stage of ['label-lift', 'colors', 'line-rise', 'height-growth']) {
        const sample = stages.samples.find((sample: any) => sample.key === `${direction}:${stage}`);
        expect(
          sample,
          `a submitted ${stage} must be observed while zooming ${direction}`
        ).toBeTruthy();
        expect(
          sample.candidates.length,
          'the selected rpoB must still have visible scientific ink'
        ).toBeGreaterThan(0);
        expect(sample.vertices).toBeGreaterThan(1000);
        for (const candidate of sample.candidates) {
          expect(
            candidate.contours?.length,
            'the selected gene must submit its continuous outline'
          ).toBeGreaterThan(0);
          const pose = candidate.pose;
          if (stage === 'label-lift') {
            expect(pose.bandProgress).toBeGreaterThan(0);
            expect(pose.bandProgress).toBeLessThan(1);
            expect(pose.colorAlpha).toBe(0);
            expect(pose.topLineHeight).toBe(0);
          } else if (stage === 'colors') {
            expect(pose.bandProgress).toBe(1);
            expect(pose.colorAlpha).toBeGreaterThan(0);
            expect(pose.colorAlpha).toBeLessThan(1);
            expect(pose.topLineHeight).toBe(0);
          } else if (stage === 'line-rise') {
            expect(pose.colorAlpha).toBe(1);
            expect(pose.topLineHeight).toBeGreaterThan(0);
            expect(pose.topLineHeight).toBeLessThan(4.5);
            expect(candidate.topLines?.length).toBeGreaterThan(0);
          } else {
            expect(pose.colorAlpha).toBe(1);
            expect(pose.topLineHeight).toBe(4.5);
            expect(pose.bandHeight).toBeGreaterThan(14);
          }
        }
      }
    expect(stages.selections.every((sample: any) => sample.name === 'rpoB')).toBe(true);
    expect(summary.blankSamples).toBe(0);
    expect(summary.canvasResizes).toBe(0);
    expect(summary.staleScrollSamples).toBe(0);
    expect(summary.unpaintedWheels).toBe(0);
    const soft = { soft: true };
    hardwareBudget().atMost('wheel to draw p95', summary.wheelToDrawP95, 33.4, soft);
    hardwareBudget().atMost('sustained 60 Hz cadence', summary.rafMean, 17, soft);
    hardwareBudget().atMost('95% of frames within one refresh', summary.rafP95BudgetMs, 16.7, soft);
    hardwareBudget().atMost('drawing budget', summary.drawP95, 16.7, soft);
    hardwareBudget().atMost('app-caused stalls', summary.rafOver33_4AppBusy, 1, soft);
    const lastInput = trace.wheels.filter((wheel) => wheel.deltaY !== 0).at(-1)!.t;
    const settled = trace.frames.filter((frame) => frame.t >= lastInput + 50);
    expect(settled.length, 'retain post-release evidence').toBeGreaterThan(5);
    for (const frame of settled)
      expect(frame.zoom, 'there is no zoom tail after reversal').toBeCloseTo(startingZoom, 4);
    await expect.poll(selectedName).toBe('rpoB');
    await assertCanvasHasContent(page, 'sequence-canvas-main');
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

test('complete MG1655 continuous wheel zoom samples every frame across the full range', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(600_000);
  test.skip(process.platform !== 'darwin', 'AppKit input is macOS-specific');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('crash', () => console.log('full-range page crashed'));
  page.on('close', () => console.log('full-range page closed'));
  electronApp.on('close', () => console.log('full-range Electron closed'));
  const sequenceLength = 4_641_652;
  await openDocument(page, fixturePath('mg1655Complete'), sequenceLength);
  const renderer = await page.getByTestId('sequence-canvas-main').evaluate((element) => {
    const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return extension
      ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
  });
  test.skip(/SwiftShader|llvmpipe|software/i.test(renderer), 'Frame timing needs a hardware GPU');
  console.log('every-frame renderer', renderer);
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
        ),
      {
        timeout: 60_000,
      }
    )
    .toBeLessThanOrEqual(0.201);
  const box = await page.getByTestId('sequence-scroll-container').boundingBox();
  if (!box) throw Error('Missing complete-genome sequence viewport');
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      2_000_001
    )
  );
  await page.mouse.move(point.x, point.y);
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare();

  const runSweep = async (name: string, deltaY: number) => {
    const profileHighZoom = process.env.DNA_PROFILE_ZOOM === '1' && name === 'full-range-zoom-in-4';
    const cpu = profileHighZoom ? await page.context().newCDPSession(page) : null;
    if (cpu) {
      await cpu.send('Profiler.enable');
      await cpu.send('Profiler.start');
    }
    let sentPackets = 0;
    const trace = await recordSequenceFrameTrace(
      page,
      async () => {
        for (let packet = 0; packet < 80; packet++) {
          await native(point, { deltaY, phase: packet === 0 ? 1 : 4, command: true });
          sentPackets++;
          const zoom = await page.evaluate(
            () =>
              new Promise<number>((resolve) =>
                requestAnimationFrame(() =>
                  setTimeout(
                    () =>
                      resolve(
                        (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
                      ),
                    0
                  )
                )
              )
          );

          if ((deltaY < 0 && zoom >= 119.999) || (deltaY > 0 && zoom <= 0.200001)) break;
        }
      },
      { compositorTrace: process.env.DNA_COMPOSITOR_TRACE === '1' }
    );
    await native(point, { deltaY: 0, phase: 8, command: true });
    if (cpu) {
      const { profile } = await cpu.send('Profiler.stop');
      const nodes = new Map(profile.nodes.map((node: any) => [node.id, node.callFrame]));
      const counts = new Map<string, number>();
      for (const id of profile.samples ?? []) {
        const frame = nodes.get(id) as any;
        const key = `${frame?.functionName || '(anonymous)'} ${frame?.url || ''}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      console.log(
        'high-zoom CPU profile',
        JSON.stringify([...counts].sort((a, b) => b[1] - a[1]).slice(0, 45))
      );
      await cpu.detach();
    }
    const summary = summarizeSequenceFrameTrace(trace, sequenceLength);
    const path = info.outputPath(`${name}-every-frame.json`);
    writeFileSync(path, JSON.stringify({ summary, ...trace }));
    await info.attach(`${name}-every-frame`, { path, contentType: 'application/json' });
    console.log('full-range frames', JSON.stringify({ name, ...summary }));
    return { ...summary, sentPackets };
  };
  const zoomIn = [];
  for (let segment = 0; segment < 4; segment++) {
    zoomIn.push(await runSweep(`full-range-zoom-in-${segment + 1}`, -5));
  }
  const zoomOut = [];
  for (let segment = 0; segment < 4; segment++) {
    zoomOut.push(await runSweep(`full-range-zoom-out-${segment + 1}`, 5));
  }

  for (const sweep of [zoomIn, zoomOut]) {
    expect(sweep.reduce((sum, segment) => sum + segment.wheelEvents, 0)).toBeGreaterThan(240);
    expect(sweep.reduce((sum, segment) => sum + segment.wheelEvents, 0)).toBeLessThanOrEqual(320);
    for (const segment of sweep) expect(segment.wheelEvents).toBe(segment.sentPackets);
  }
  expect(zoomIn[0].zoomStart).toBeLessThanOrEqual(0.21);
  expect(zoomIn.at(-1)!.zoomEnd).toBeGreaterThanOrEqual(119.99);
  expect(zoomOut.at(-1)!.zoomEnd).toBeLessThanOrEqual(0.21);
  for (const summary of [...zoomIn, ...zoomOut]) {
    expect(summary.blankSamples).toBe(0);
    expect(summary.canvasResizes, 'wheel zoom must retain its GPU backing surface').toBe(0);
    expect(summary.maxDrawRows).toBeLessThan(32);
    expect(summary.unpaintedWheels).toBe(0);
    hardwareBudget().atMost('continuous zoom wheel to draw p95', summary.wheelToDrawP95, 33.4);
    hardwareBudget().atMost('continuous zoom should present at 60 FPS', summary.rafP95, 17);

    hardwareBudget().atMost(
      'repeated app-work frame stalls during zoom',
      summary.rafOver33_4AppBusy,
      1
    );
  }
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('CDS top line reaches the last base and continues the terminal diagonal', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  const receipts: unknown[] = [];
  const viewport = await page.getByTestId('sequence-scroll-container').boundingBox();
  if (!viewport) throw Error('Missing CDS terminal viewport');
  const onset = Math.max(0.2, (viewport.width + 256) / 3000);
  const risingLineZoom = Math.round((onset * 1.3) / 0.08 / 0.2) * 0.2;
  const raisedLineZoom = Math.ceil((onset * 1.375) / 0.08 / 0.2) * 0.2;
  for (const target of [
    { name: 'thrA', bp: 2798, direction: 1 },
    { name: 'yaaA', bp: 5682, direction: -1 },
    { name: 'betA', bp: 325576, direction: -1 },
  ]) {
    for (const zoom of [risingLineZoom, raisedLineZoom, 52.6, 52.8, 100]) {
      await slider.fill(String(Number(zoom.toFixed(1))));
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
          )
        )
        .toBeCloseTo(zoom, 2);
      await waitForScreenTrackStillness(page);
      await page.evaluate(
        (bp) =>
          (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(bp),
        target.bp
      );
      await waitForScreenTrackStillness(page);
      const terminal = await page.evaluate((target) => {
        const sc = document.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        )!;
        const rect = document
          .querySelector('[data-testid="sequence-canvas-interactive"]')!
          .getBoundingClientRect();
        const { rows, config } = (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.layoutGeometry();
        const row = rows.find(
          (r: any) =>
            r.startPos <= target.bp &&
            target.bp < r.endPos &&
            r.cds.some(
              (c: any) =>
                c.name === target.name &&
                c.presentation &&
                c.presentation.aaY > sc.scrollTop &&
                c.presentation.aaY + c.presentation.aaHeight < sc.scrollTop + sc.clientHeight
            )
        );
        if (!row) throw Error(`Missing visible terminal row for ${target.name}`);
        const cds = row.cds.find((c: any) => c.name === target.name);
        const boundaryX =
          config.marginLeft +
          (target.bp - row.startPos + (target.direction === 1 ? 1 : 0)) * config.charWidth;
        const line = cds.topLines.find(
          (l: any) => l.x <= boundaryX + 1e-6 && l.x + l.w >= boundaryX - 1e-6
        );
        return {
          cds,
          line,
          boundaryX,
          charWidth: config.charWidth,
          zoom: (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          origin: { x: rect.x + (row.xOffset ?? 0), y: rect.y - sc.scrollTop },
        };
      }, target);
      expect(terminal.cds.presentation.colorAlpha).toBe(1);
      if (zoom === risingLineZoom) {
        expect(terminal.cds.presentation.topLineHeight).toBeGreaterThan(0);
        expect(terminal.cds.presentation.topLineHeight).toBeLessThan(4.5);
      }
      expect(terminal.line, 'retained line must reach the final base boundary').toBeTruthy();
      expect(
        terminal.cds.presentation.aaHeight + terminal.line.h,
        'the line uses the existing annotation height until zoom-scaled chevrons need more room'
      ).toBeCloseTo(Math.max(14, terminal.charWidth * 2.25 + terminal.line.h), 5);
      const edgeX = target.direction === 1 ? terminal.line.x + terminal.line.w : terminal.line.x;
      expect(edgeX).toBeCloseTo(terminal.boundaryX, 5);
      await assertCanvasHasContent(page, 'sequence-canvas-main');

      const screenshot = await page.screenshot({
        scale: 'css',
        path: info.outputPath(`${target.name}-${zoom}-terminal.png`),
      });
      const { data, info: pixels } = await sharp(screenshot)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const scaleX = pixels.width / terminal.viewport.width;
      const scaleY = pixels.height / terminal.viewport.height;
      const px = Math.floor(
        (terminal.origin.x + terminal.boundaryX - target.direction * 2) * scaleX
      );
      const py = Math.floor(
        (terminal.origin.y + terminal.cds.presentation.aaY - Math.min(1, terminal.line.h / 2)) *
          scaleY
      );
      const sampledCenterY = (py + 0.5) / scaleY;
      expect(sampledCenterY).toBeGreaterThan(terminal.origin.y + terminal.line.y);
      expect(sampledCenterY).toBeLessThan(terminal.origin.y + terminal.cds.presentation.aaY);
      const rgb = terminal.cds.presentation.color.match(/^#([0-9a-f]{6})$/i);
      expect(rgb, 'CDS diagnostic exposes its actual fill color').toBeTruthy();
      const expected = [0, 2, 4].map((i) => parseInt(rgb[1].slice(i, i + 2), 16));
      const offset = (py * pixels.width + px) * 3;
      expect(px).toBeGreaterThan(0);
      expect(px).toBeLessThan(pixels.width);
      expect(py).toBeGreaterThan(0);
      expect(py).toBeLessThan(pixels.height);
      receipts.push({
        target,
        zoom,
        terminal,
        sample: Array.from(data.subarray(offset, offset + 3)),
      });
      await info.attach(`${target.name}-${zoom}-terminal`, {
        body: screenshot,
        contentType: 'image/png',
      });
      writeFileSync(
        info.outputPath(`${target.name}-${zoom}-geometry.json`),
        JSON.stringify(
          { terminal, px, py, pixel: Array.from(data.subarray(offset, offset + 3)) },
          null,
          2
        )
      );
      await info.attach(`${target.name}-${zoom}-geometry`, {
        body: JSON.stringify(
          { terminal, px, py, pixel: Array.from(data.subarray(offset, offset + 3)) },
          null,
          2
        ),
        contentType: 'application/json',
      });
      expect(
        Math.max(...expected.map((c, i) => Math.abs(c - data[offset + i]))),
        'last-base join must contain annotation color, not a notch'
      ).toBeLessThan(45);
    }
  }
  await info.attach('cds-terminal-geometry', {
    body: JSON.stringify(receipts, null, 2),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});

test('wrapped CDS hover encloses the actual filled GPU geometry through zoom and scrolling', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  const viewport = await page.getByTestId('sequence-scroll-container').boundingBox();
  if (!viewport) throw Error('Missing wrapped hover viewport');
  const onset = Math.max(0.2, (viewport.width + 256) / 3000);
  const atDensity = (fraction: number) => Math.round((onset * fraction) / 0.08 / 0.2) * 0.2;
  const liftZoom = atDensity(0.8125);
  const inside = (polygon: { x: number; y: number }[], point: { x: number; y: number }) => {
    let enclosed = false;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i],
        b = polygon[(i + 1) % polygon.length];
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const t = Math.max(
        0,
        Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy))
      );
      if (Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy) < 0.05) return true;
      if (a.y > point.y !== b.y > point.y && point.x < a.x + ((point.y - a.y) * dx) / dy)
        enclosed = !enclosed;
    }
    return enclosed;
  };
  let checked = 0;
  for (const zoom of [0.6, liftZoom, atDensity(0.9375), 52.6, 52.8, 118.4, 0.6]) {
    await page.mouse.move(0, 0);
    await slider.fill(String(Number(zoom.toFixed(1))));
    await waitForScreenTrackStillness(page);
    await scrollWrapToPosition(page, 4_183_000);
    await waitForScreenTrackStillness(page);
    const target = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow,
        sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = document
        .querySelector('[data-testid="sequence-canvas-interactive"]')!
        .getBoundingClientRect();
      const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
      for (const row of geometry.rows)
        for (const cds of row.cds) {
          if (cds.name === 'rpoB' && cds.presentation?.bandProgress === 0) {
            const left =
              geometry.config.marginLeft +
              (Math.max(cds.start - 1, row.startPos) - row.startPos) * geometry.config.charWidth;
            const right =
              geometry.config.marginLeft +
              (Math.min(cds.end, row.endPos) - row.startPos) * geometry.config.charWidth;
            const y = cds.presentation.barY + cds.presentation.barHeight / 2 - sc.scrollTop;
            if (y < 30 || y > sc.clientHeight - 30) continue;
            return {
              name: cds.name,
              row: row.lineIndex,
              x: rect.x + (left + right) / 2 + (row.xOffset ?? 0),
              y: rect.y + y,
              compact: { left, right },
              bodyRange: null,
            };
          }
          if (!['rpoB', 'rpoC'].includes(cds.name) || !cds.presentation) continue;
          const pose = cds.presentation;
          if (
            pose.aaY - sc.scrollTop < 30 ||
            pose.aaY + pose.aaHeight - sc.scrollTop > sc.clientHeight - 30
          )
            continue;
          const line = cds.topLines?.find((line: any) => line.w > 80);
          if (!line) {
            const left =
              geometry.config.marginLeft +
              (Math.max(cds.start - 1, row.startPos) - row.startPos) * geometry.config.charWidth;
            const right =
              geometry.config.marginLeft +
              (Math.min(cds.end, row.endPos) - row.startPos) * geometry.config.charWidth;
            const viewportX = (left + right) / 2 + (row.xOffset ?? 0);
            if (viewportX < 10 || viewportX > rect.width - 10) continue;
            return {
              name: cds.name,
              row: row.lineIndex,
              x: rect.x + viewportX,
              y: rect.y + pose.aaY + pose.aaHeight / 2 - sc.scrollTop,
              compact: null,
              bodyRange: { left, right },
            };
          }
          if (cds.start - 1 > row.startPos || cds.end < row.endPos) continue;
          for (const fraction of [0.15, 0.85, 0.5]) {
            const x = line.x + fraction * line.w;
            if ((cds.namePills ?? []).some((pill: any) => x >= pill.x && x <= pill.x + pill.w))
              continue;
            const viewportX = x + (row.xOffset ?? 0);
            if (viewportX < 10 || viewportX > rect.width - 10) continue;
            return {
              name: cds.name,
              row: row.lineIndex,
              x: rect.x + viewportX,
              y: rect.y + line.y + line.h / 2 - sc.scrollTop,
              compact: null,
              bodyRange: null,
            };
          }
        }
      throw Error(
        'No visible long CDS continuation for hover enclosure: ' +
          JSON.stringify({
            zoom: w.__canvasContentReport.zoomLevel,
            scrollTop: sc.scrollTop,
            width: sc.clientWidth,
            height: sc.clientHeight,
            rows: w.__sequenceViewerDiagnostics
              .layoutGeometry()
              .rows.filter((row: any) =>
                row.cds.some((cds: any) => ['rpoB', 'rpoC'].includes(cds.name))
              )
              .map((row: any) => ({
                row: row.lineIndex,
                start: row.startPos,
                end: row.endPos,
                xOffset: row.xOffset,
                cds: row.cds.filter((cds: any) => ['rpoB', 'rpoC'].includes(cds.name)),
              })),
          })
      );
    });
    const trace = await recordScientificFrames(
      page,
      async () => {
        await page.mouse.move(target.x, target.y);
        await expect(
          page.getByTestId('annotation-hover-tooltip').locator('div').first()
        ).toHaveText(target.name);
      },
      { captureVertices: true }
    );
    const path = info.outputPath(`hover-${zoom}-${checked}-gpu.json.gz`);
    writeFileSync(path, gzipSync(JSON.stringify(trace)));
    await info.attach('hover-filled-geometry', { path, contentType: 'application/gzip' });
    const frame = trace.frames.findLast(
      (frame: any) =>
        frame.batches.some((batch: any) => batch.primitives?.length) &&
        frame.rows.some(
          (row: any) =>
            row.lineIndex === target.row &&
            row.cds.some((cds: any) => cds.name === target.name && cds.interactionContours?.length)
        )
    );
    expect(frame, 'hover must submit the full annotation outline').toBeTruthy();
    const row = frame.rows.find((row: any) => row.lineIndex === target.row);
    const cds = row.cds.find((cds: any) => cds.name === target.name);
    if (zoom === liftZoom) {
      expect(cds.presentation.bandProgress).toBeGreaterThan(0);
      expect(cds.presentation.bandProgress).toBeLessThan(1);
      expect(cds.presentation.colorAlpha).toBe(0);
    }
    expect(cds.interactionContours).toHaveLength(1);
    const dpr = frame.canvas.width / frame.canvas.rect.width;
    const top = (cds.presentation.aaY - frame.dom.scrollTop) * dpr;
    const bottom = top + cds.presentation.aaHeight * dpr;
    const ownRange = target.compact ?? target.bodyRange;
    const overhang = target.compact ? 0 : Math.round(cds.presentation.aaHeight * 0.17);
    const parts = frame.batches
      .flatMap((batch: any) => batch.primitives ?? [])
      .filter(
        (part: any) =>
          !part.textured &&
          part.color[3] > 0 &&
          Math.max(...part.color.slice(0, 3)) - Math.min(...part.color.slice(0, 3)) > 0.12 &&
          part.bounds[1] >= top - 0.05 &&
          part.bounds[3] <= bottom + 0.05 &&
          (!ownRange ||
            (part.bounds[0] >= (ownRange.left + (row.xOffset ?? 0) - overhang) * dpr - 0.05 &&
              part.bounds[2] <= (ownRange.right + (row.xOffset ?? 0) + overhang) * dpr + 0.05))
      );
    expect(
      parts.length,
      'the hovered band must contain actual colored GPU triangles'
    ).toBeGreaterThan(0);
    if (target.compact) {
      for (const p of cds.interactionContours[0])
        expect(
          parts.some((part: any) =>
            inside(
              part.points.map(([x, y]: number[]) => ({ x, y })),
              {
                x: (p.x + (row.xOffset ?? 0)) * dpr,
                y: (p.y - frame.dom.scrollTop) * dpr,
              }
            )
          ),
          `compact hover vertex ${p.x},${p.y} must belong to the filled arrow`
        ).toBe(true);
    }
    for (const part of parts)
      for (const [x, y] of part.points) {
        expect(
          inside(cds.interactionContours[0], {
            x: x / dpr - (row.xOffset ?? 0),
            y: y / dpr + frame.dom.scrollTop,
          }),
          `zoom ${zoom}: painted GPU vertex ${x},${y} lies outside hovered ${cds.name}`
        ).toBe(true);
        checked++;
      }
    await page.screenshot({ path: info.outputPath(`hover-${zoom}.png`) });
  }
  expect(checked).toBeGreaterThan(100);
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('CDS selection follows one outside perimeter through wrapped and unwrapped zoom', async ({
  page,
}, info) => {
  const errors: string[] = [],
    receipts: unknown[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const assertContour = (points: { x: number; y: number }[]) => {
    expect(points.length).toBeGreaterThanOrEqual(4);
    expect(points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    const cross = (
      a: (typeof points)[number],
      b: (typeof points)[number],
      c: (typeof points)[number]
    ) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    let hasCrossing = false;
    for (let i = 0; i < points.length && !hasCrossing; i++)
      for (let j = i + 2; j < points.length; j++) {
        if (i === 0 && j === points.length - 1) continue;
        const a = points[i],
          b = points[(i + 1) % points.length],
          c = points[j],
          d = points[(j + 1) % points.length];
        if (cross(a, b, c) * cross(a, b, d) < -1e-8 && cross(c, d, a) * cross(c, d, b) < -1e-8) {
          hasCrossing = true;
          break;
        }
      }
    expect(hasCrossing, 'the submitted selection contour must not cross itself').toBe(false);
  };
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.fill('10');
  await waitForScreenTrackStillness(page);
  const findLineTarget = (name: string | null = null) =>
    page.evaluate((name) => {
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = document
        .querySelector('[data-testid="sequence-canvas-interactive"]')!
        .getBoundingClientRect();
      for (const row of (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.layoutGeometry().rows) {
        for (const cds of row.cds) {
          if (cds.end - cds.start < 300 || (name && cds.name !== name)) continue;
          const pill = (cds.namePills ?? []).find((p: any) => {
            const x = p.x + p.w / 2 + (row.xOffset ?? 0);
            const y = p.y - sc.scrollTop + p.h / 2;
            return x > 8 && x < rect.width - 8 && y > 8 && y < sc.clientHeight - 8;
          });
          if (!pill) continue;
          for (const line of cds.topLines ?? []) {
            const y = line.y - sc.scrollTop + line.h / 2;
            if (line.w < 30 || y <= 8 || y >= sc.clientHeight - 8) continue;
            for (const fraction of [0.15, 0.85, 0.5]) {
              const x = line.x + line.w * fraction;
              if ((cds.namePills ?? []).some((p: any) => x >= p.x && x <= p.x + p.w)) continue;
              const viewportX = x + (row.xOffset ?? 0);
              if (viewportX <= 8 || viewportX >= rect.width - 8) continue;
              return {
                name: cds.name,
                start: cds.start,
                end: cds.end,
                x: rect.x + viewportX,
                y: rect.y + y,
                pill: {
                  x: rect.x + pill.x + pill.w / 2 + (row.xOffset ?? 0),
                  y: rect.y + pill.y - sc.scrollTop + pill.h / 2,
                },
              };
            }
          }
        }
      }
      throw Error('No visible CDS top line outside the name pill');
    }, name);
  const target = await findLineTarget();
  const menu = page.getByTestId('sequence-context-menu');

  await page.mouse.click(target.pill.x, target.pill.y, { button: 'right' });
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole('menuitem', { name: `Copy CDS Translation (${target.name})` })
  ).toBeVisible();
  const pillMenu = await menu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.mouse.move(target.x, target.y);
  const tooltip = page.getByTestId('annotation-hover-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip.locator('div').first()).toHaveText(target.name);
  await expect(page.getByTestId('sequence-canvas-interactive')).toHaveCSS('cursor', 'pointer');
  await page.mouse.click(target.x, target.y, { button: 'right' });
  await expect(menu).toBeVisible();
  expect(await menu.getByRole('menuitem').allTextContents()).toEqual(pillMenu);
  await expect(
    menu.getByRole('menuitem', { name: `Copy CDS Translation (${target.name})` })
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.mouse.dblclick(target.x, target.y);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bridge = Object.values(
          (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
        )[0] as any;
        return bridge?.getSelection?.();
      })
    )
    .toMatchObject({ kind: 'range', start: target.start - 1, end: target.end - 1 });
  const selectedLine = await findLineTarget(target.name);
  await page.mouse.click(selectedLine.x, selectedLine.y);
  await page.mouse.move(0, 0);
  for (const zoom of [10, 7.6, 6.6, 5.6, 5, 4.6, 8, 40, 100]) {
    await slider.fill(String(zoom));
    await page.evaluate(
      (bp) =>
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(bp),
      target.start
    );
    await waitForScreenTrackStillness(page);
    const selectedRows = await page.evaluate((name) => {
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const geometry = (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.layoutGeometry();
      return geometry.rows.flatMap((row: any) =>
        row.cds
          .filter(
            (cds: any) =>
              cds.name === name &&
              cds.presentation &&
              cds.presentation.aaY - sc.scrollTop >= 0 &&
              cds.presentation.aaY + cds.presentation.aaHeight - sc.scrollTop <= sc.clientHeight
          )
          .map((cds: any) => ({ ...cds, row: row.lineIndex, config: geometry.config }))
      );
    }, target.name);
    expect(selectedRows.length, 'selected CDS must remain visibly drawn').toBeGreaterThan(0);
    for (const cds of selectedRows) {
      expect(
        cds.interactionContours,
        'one outside contour per connected wrapped fragment'
      ).toHaveLength(1);
      assertContour(cds.interactionContours[0]);
      expect(Math.max(...cds.interactionContours[0].map((p: any) => p.y))).toBeGreaterThanOrEqual(
        cds.presentation.aaY + cds.presentation.aaHeight - 1e-5
      );
    }
    receipts.push({ surface: 'wrapped', zoom, selectedRows });
    await assertCanvasHasContent(page, 'sequence-canvas-main');
  }

  await page.getByTestId('sequence-renderer-visibility-map').click();
  await page.waitForFunction(() => (window as unknown as DesktopTestWindow).__webglReady === true);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__test.workspaceViewer.getWebglCameraRestoreStatus().phase
      )
    )
    .not.toBe('running');
  await page.getByTestId('map-pane-zoom-slider').press('End');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        const max = w.__test.workspaceViewer.getWebglCameraZoomBounds().max;
        return Math.abs(w.__webglState.zoom - max) / max;
      })
    )
    .toBeLessThan(1e-6);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  const mapTarget = await page.evaluate((name) => {
    const w = window as unknown as DesktopTestWindow,
      renderer = w.__webglRenderer,
      state = w.__webglState;
    const feature = w.__webglGenome.features.find(
      (f: any) => f.type === 'CDS' && f.displayName === name
    );
    if (!feature) throw Error('Selected CDS missing from the map');
    renderer.setViewCenterBp((feature.start + feature.end) / 2, state);
    w.__webglRenderNowForTests();
    const path = renderer.getCurrentPathMapper();
    const draw = renderer.annotationOverlay.getImmediateDrawPresenterForTest();
    const offset =
      renderer.annotationOverlay.getFeatureRenderOffset(feature) +
      (path.isArcMode ? (draw.scaledBarHeight() - draw.scaledCdsLineHeight()) / 2 : 0);
    const point = path.featureLabelPosAt((feature.start + feature.end) / 2, offset);
    if (
      draw.labelOccupancyCache.some(
        (p: any) =>
          p.featureId === feature.id &&
          point.x >= p.xMin &&
          point.x <= p.xMax &&
          point.y >= p.yMin &&
          point.y <= p.yMax
      )
    )
      throw Error('Map line target overlaps the name pill');
    const rect = renderer.app.canvas.getBoundingClientRect();
    return {
      id: feature.id,
      center: (feature.start + feature.end) / 2,
      x: rect.left + (point.x * rect.width) / state.width,
      y: rect.top + (point.y * rect.height) / state.height,
      selectedBefore: state.selectedIds.has(feature.id),
      zoomBefore: state.zoom,
      pixelsPerBp: path.pixelsPerBp,
    };
  }, target.name);
  await page.mouse.move(mapTarget.x, mapTarget.y);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__webglState.hoveredId)
    )
    .toBe(mapTarget.id);
  await page.screenshot({ path: info.outputPath('map-line-before-click.png') });
  await page.mouse.click(mapTarget.x, mapTarget.y);
  await page.mouse.move(0, 0);
  const clickReceipt = await page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
    const w = window as unknown as DesktopTestWindow;
    const bridge = Object.values(w.__test.sequenceSelection ?? {})[0] as any;
    return {
      selectedIds: [...w.__webglState.selectedIds],
      selectedAnnotation: bridge?.getSelectedAnnotation?.(),
      selection: bridge?.getSelection?.(),
      zoom: w.__webglState.zoom,
    };
  });
  await info.attach('map-line-click', {
    body: JSON.stringify({ mapTarget, clickReceipt }),
    contentType: 'application/json',
  });
  console.log('map line click', JSON.stringify({ mapTarget, clickReceipt }));
  await expect
    .poll(() =>
      page.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__webglState.selectedIds.has(id),
        mapTarget.id
      )
    )
    .toBe(true);
  for (const pitch of [8, 2, 0.8, 0.6, 0.5, 0.4, 1, 8]) {
    const receipt = await page.evaluate(
      ({ pitch, id, center }) => {
        const w = window as unknown as DesktopTestWindow,
          renderer = w.__webglRenderer,
          state = w.__webglState;
        const previous = renderer.getCurrentPathMapper();
        w.__webglSetZoom((state.zoom * pitch) / previous.pixelsPerBp);
        renderer.setViewCenterBp(center, state);
        w.__webglRenderNowForTests();
        const debug = renderer.annotationOverlay.getDebugSnapshot();
        return {
          surface: 'nonwrapped',
          pitch: renderer.getCurrentPathMapper().pixelsPerBp,
          contours: debug.interactionContours.filter((c: any) => c.featureId === id),
        };
      },
      { pitch, id: mapTarget.id, center: mapTarget.center }
    );
    expect(receipt.contours).toHaveLength(1);
    const flat = receipt.contours[0].points;
    assertContour(
      Array.from({ length: flat.length / 2 }, (_, i) => ({ x: flat[i * 2], y: flat[i * 2 + 1] }))
    );
    receipts.push(receipt);
  }
  await info.attach('continuous-cds-selection-perimeters', {
    body: JSON.stringify(receipts),
    contentType: 'application/json',
  });
  await info.attach('continuous-cds-selection-review', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('origin-spanning CDS regions remain hover-only after zoom and pane resize', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDocument(page, fixturePath('circularOriginSpanningSplicedCDS'), 603);
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  const receipts = [];

  for (const width of [1150, 840]) {
    await page.setViewportSize({ width, height: 780 });

    for (const zoom of [100, 80]) {
      await slider.fill(String(zoom));
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
          )
        )
        .toBeCloseTo(zoom, 10);

      for (const [bp, region] of [
        [500, 'Exon 1'],
        [580, 'Intron 1'],
        [50, 'Intron 1'],
        [150, 'Exon 2'],
      ] as const) {
        await page.evaluate(
          (position) =>
            (
              window as unknown as DesktopTestWindow
            ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(position + 1),
          bp
        );
        await waitForScreenTrackStillness(page);
        const target = await page.evaluate((position) => {
          const w = window as unknown as DesktopTestWindow;
          const sc = document.querySelector<HTMLElement>(
            '[data-testid="sequence-scroll-container"]'
          )!;
          const rect = document
            .querySelector<HTMLCanvasElement>('[data-testid="sequence-canvas-interactive"]')!
            .getBoundingClientRect();
          const g = w.__sequenceViewerDiagnostics.layoutGeometry();
          for (const row of g.rows) {
            const column = (position - row.startPos + 603) % 603;
            if (column >= Math.min(g.config.charsPerLine, 603)) continue;
            const cds = row.cds.find((c: any) => c.name === 'OriginSpanGene');
            if (!cds?.presentation) continue;
            const pose = cds.presentation;
            const y =
              (pose.colorAlpha > 0
                ? pose.aaY + pose.aaHeight / 2
                : pose.barY + pose.barHeight / 2) - sc.scrollTop;
            if (y < 8 || y > sc.clientHeight - 8) continue;
            return {
              x:
                rect.x +
                (row.xOffset ?? 0) +
                g.config.marginLeft +
                (column + 0.5) * g.config.charWidth,
              y: rect.y + y,
              position,
              row: { lineIndex: row.lineIndex, startPos: row.startPos, endPos: row.endPos },
              cds,
            };
          }
          return null;
        }, bp);
        if (!target)
          await info.attach('missing-origin-hover-target', {
            body: JSON.stringify({
              width,
              zoom,
              bp,
              region,
              diagnostic: await page.evaluate(() => ({
                geometry: (
                  window as unknown as DesktopTestWindow
                ).__sequenceViewerDiagnostics.layoutGeometry(),
                viewport: (
                  window as unknown as DesktopTestWindow
                ).__sequenceViewerDiagnostics.viewportAnchor(),
              })),
            }),
            contentType: 'application/json',
          });
        expect(
          target,
          'the actual painted origin copy must contain the biological hover target'
        ).not.toBeNull();
        if (!target) throw Error('Missing visible origin-spanning CDS');
        expect(target.cds.exonPills).toEqual([]);
        expect(target.cds.intronPills).toEqual([]);
        await page.mouse.move(target.x, target.y);
        const tooltip = page.getByTestId('annotation-hover-tooltip');
        await expect(tooltip).toBeVisible();
        await expect(tooltip.locator('div').first()).toHaveText('OriginSpanGene');
        await expect(
          tooltip.locator('div').filter({ hasText: new RegExp('^' + region + '$') })
        ).toHaveCount(1);
        await expect(tooltip).not.toContainText(/(?:Exon|Intron) \d+.*\d+\s*bp/);
        receipts.push({ width, zoom, region, target });
      }
      await assertCanvasHasContent(page, 'sequence-canvas-main');
    }
  }
  await info.attach('origin-spanning-hover-only-regions', {
    body: JSON.stringify(receipts),
    contentType: 'application/json',
  });
  await info.attach('origin-spanning-hover-only-review', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

scientificInk(
  'complete MG1655 rapid shortcut zoom retains scientific ink in every visible row',
  async ({ page, nativeWheel }, info) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openDocument(page, fixturePath('mg1655Complete'), 4_641_652);
    await page.evaluate(() =>
      (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(2_569_203)
    );
    await waitForScreenTrackStillness(page);
    const inputSchedules: Array<{
      action: string;
      schedule: Awaited<ReturnType<typeof driveScheduledInputs>>;
    }> = [];
    const receipt = await recordScientificFrames(page, async () => {
      for (const delayMs of [30, 200]) {
        await page.getByTestId('toolbar-zoom-out').focus();
        inputSchedules.push({
          action: 'toolbar-zoom-out',
          schedule: await driveScheduledInputs(14, delayMs, () => page.keyboard.press('Enter')),
        });
        const observationEnd = await page.evaluate(() => performance.now() + 300);
        await page.waitForFunction(
          (end) =>
            (window as unknown as DesktopTestWindow).__scientificFrameTrace.displayFrames.at(-1)
              ?.t >= end,
          observationEnd
        );
        await page.getByTestId('toolbar-zoom-in').focus();
        inputSchedules.push({
          action: 'toolbar-zoom-in',
          schedule: await driveScheduledInputs(14, delayMs, () => page.keyboard.press('Enter')),
        });
      }
      const slider = page.getByTestId('sequence-pane-zoom-slider');
      await slider.focus();
      const zoomBounds = await slider.evaluate((element: HTMLInputElement) => [
        Number(element.min),
        Number(element.max),
      ]);
      inputSchedules.push({
        action: 'slider-home-end',
        schedule: await driveScheduledInputs(8, 20, async (index) => {
          const pressedAt = await page.evaluate(() => performance.now());
          await page.keyboard.press(index % 2 === 0 ? 'Home' : 'End');
          await page.waitForFunction(
            ({ pressedAt, zoom }) =>
              (window as unknown as DesktopTestWindow).__scientificFrameTrace.frames.some(
                (frame: any) => frame.t >= pressedAt && Math.abs(frame.zoom - zoom) < 1e-6
              ),
            { pressedAt, zoom: zoomBounds[index % 2] },
            { timeout: 10_000 }
          );
        }),
      });
      const bounds = await page.getByTestId('sequence-scroll-container').boundingBox();
      if (!bounds) throw Error('No viewport');
      const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down('ControlOrMeta');
      inputSchedules.push({
        action: 'command-wheel',
        schedule: await driveScheduledInputs(30, 12, (index) =>
          nativeWheel(point, {
            deltaY: index < 15 ? 70 : -70,
            phase: index === 0 ? 1 : 4,
            command: true,
          })
        ),
      });
      await nativeWheel(point, { deltaY: 0, phase: 8, command: true });
      await page.keyboard.up('ControlOrMeta');
    });

    try {
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
                .presentationPending
          )
        )
        .toBe(false);
    } finally {
      receipt.settledViewport = await page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
      );
      const forensicPath = info.outputPath('scientific-shortcut-frame-receipt.json.gz');
      writeFileSync(forensicPath, gzipSync(JSON.stringify({ inputSchedules, ...receipt })));
      await info.attach('scientific-shortcut-frame-receipt', {
        path: forensicPath,
        contentType: 'application/gzip',
      });
    }
    console.log(
      'shortcut ink',
      JSON.stringify({
        frames: receipt.frames.length,
        empty: receipt.emptyRows.slice(0, 20),
        errors: receipt.errors.length,
      })
    );
    expect(
      receipt.inputs
        .filter(
          (input: any) => input.type === 'keydown' && ['Enter', 'Home', 'End'].includes(input.key)
        )
        .map((input: any) => input.key),
      'the scientific recorder must receive every scheduled shortcut in order'
    ).toEqual([
      ...Array.from({ length: 56 }, () => 'Enter'),
      ...Array.from({ length: 4 }, () => ['Home', 'End']).flat(),
    ]);
    const wheelInputs = receipt.inputs.filter((input: any) => input.type === 'wheel');
    expect(wheelInputs.every((input: any) => input.meta || input.ctrl)).toBe(true);
    expect(
      wheelInputs.reduce((sum: number, input: any) => sum + Math.max(0, input.deltaY), 0),
      'positive scheduled wheel distance reaches the recorder, including coalesced packets'
    ).toBe(15 * 70);
    expect(
      wheelInputs.reduce((sum: number, input: any) => sum + Math.min(0, input.deltaY), 0),
      'negative scheduled wheel distance reaches the recorder, including coalesced packets'
    ).toBe(-15 * 70);
    expect(receipt.frames.length).toBeGreaterThan(20);
    expect(receipt.errors).toEqual([]);
    expect(
      receipt.staleFrames,
      'scientific pixels, scroll, scale and paint ack must agree'
    ).toEqual([]);
    expect(
      receipt.missingRows,
      'every visible genome row must be prepared before submission'
    ).toEqual([]);
    expect(receipt.settledViewport.presentationPending).toBe(false);
    expect(
      receipt.frames
        .filter((frame: any) => frame.zoom <= 1)
        .flatMap((frame: any) => frame.rows.filter((row: any) => row.expectsScientificPixels))
        .length,
      '1% and smaller zoom must retain expected scientific content'
    ).toBeGreaterThan(20);
    expect(
      receipt.emptyRows,
      'fully visible coding-feature bands must contain scientific ink on every submitted frame'
    ).toEqual([]);
    expect(errors).toEqual([]);
  }
);

test('nonwrapped WebGL origin-spanning CDS keeps exon and intron details in hover with unchanged chevrons', async ({
  page,
}, info) => {
  const errors: string[] = [];
  const receipts: any[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await openDocument(page, fixturePath('circularOriginSpanningSplicedCDS'), 603);
  const canvas = page.getByTestId('webgl-render-host').first().locator('canvas');
  await expect(canvas).toBeVisible();
  await page.waitForFunction(() => {
    const w = window as unknown as DesktopTestWindow;
    return (
      w.__webglReady === true &&
      w.__webglGenome?.length === 603 &&
      w.__webglRendererByProduct?.sequence === w.__webglRenderer &&
      !!w.__webglRenderer?.getCurrentPathMapper()
    );
  });
  const source = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const feature = w.__webglGenome.features.find(
      (candidate: any) => candidate.displayName === 'OriginSpanGene'
    );
    return { circular: w.__webglGenome.circular, feature };
  });
  expect(source).toMatchObject({
    circular: true,
    feature: {
      type: 'CDS',
      start: 450,
      end: 250,
      direction: 'forward',
      segments: [
        { start: 451, end: 558 },
        { start: 101, end: 250 },
      ],
    },
  });

  const expectExactGlyphRaster = (glyph: any, fontSize: number, fontWeight: '500' | 'normal') => {
    expect(glyph.fontFamily).toBe('"JetBrains Mono", "SF Mono", "Fira Code", monospace');
    expect(glyph.fontWeight).toBe(fontWeight);
    expect(glyph.rasterFontSize).toBeCloseTo(fontSize, 8);
    expect(glyph.scale).toEqual({ x: 1, y: 1 });
    expect(glyph.alpha).toBe(1);
    expect(glyph.anchorX).toBe(0.5);
    expect(glyph.textureHeight).toBeGreaterThan(0);
    expect(glyph.styleAssumptions).toEqual({
      fontStyle: 'normal',
      fontVariant: 'normal',
      padding: 0,
      trim: false,
      textureTrim: null,
      textBaseline: 'alphabetic',
      strokeWidth: 0,
      dropShadow: false,
    });
    expect(
      glyph.submittedAlphabeticBaseline,
      'the submitted text quad must place its ink on the Canvas middle baseline'
    ).toBeCloseTo(glyph.canvasMiddleAlphabeticBaseline, 8);
    expect(glyph.x).toBeCloseTo(glyph.expectedPosition.x, 8);
    expect(glyph.y).toBeCloseTo(glyph.expectedPosition.y, 8);
    expect(glyph.rotation).toBeCloseTo(glyph.expectedPosition.angle, 8);
  };

  await waitForMapCameraRestore(page);
  try {
    for (const [bp, region] of [
      [500, 'Exon 1'],
      [580, 'Intron 1'],
      [50, 'Intron 1'],
      [150, 'Exon 2'],
    ] as const) {
      await page.evaluate((position) => {
        const w = window as unknown as DesktopTestWindow;
        const renderer = w.__webglRenderer;
        w.__test.workspaceViewer.setWebglCameraZoom(renderer.getMaxZoom(w.__webglState));
        renderer.setViewCenterBp(position, w.__webglState);

        w.__webglFireCameraChange('zoom');
        w.__webglRequestRender();
        w.__webglRenderNowForTests();
      }, bp);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const readPresentedTarget = () =>
        page.evaluate((position) => {
          const w = window as unknown as DesktopTestWindow;
          const renderer = w.__webglRenderer;
          const state = w.__webglState;
          const path = renderer.getCurrentPathMapper();
          const glyph = (map: Map<number, any>) => {
            const text = map.get(position);
            return {
              present: !!text,
              visible: text?.visible ?? false,
              submitted: !!text?._gpuData?.[renderer.app.renderer.uid]?.texture,
            };
          };
          const forward = path?.fwdStrandAt(position);
          return {
            bp: position,
            cameraCenter: Math.round(renderer.getViewCenterBp(state)),
            sequenceOwner: renderer === w.__webglRendererByProduct.sequence,
            pathCentered: !!forward && Math.abs(forward.x - state.width / 2) < path.pixelsPerBp,
            forwardPoint: forward,
            zoom: state.zoom,
            viewOffset: state.viewOffset,
            forward: glyph(renderer.sequenceTrack.fwdMap),
            reverse: glyph(renderer.sequenceTrack.revMap),
            sequenceTrack: renderer.sequenceTrack.getDebugSnapshot(),
          };
        }, bp);
      try {
        await expect.poll(readPresentedTarget).toMatchObject({
          cameraCenter: bp,
          sequenceOwner: true,
          pathCentered: true,
          forward: { present: true, visible: true, submitted: true },
          reverse: { present: true, visible: true, submitted: true },
        });
      } catch (error) {
        const path = info.outputPath(`unsubmitted-origin-target-${bp}.json`);
        const runtime = await page.evaluate(() => {
          const w = window as unknown as DesktopTestWindow;
          return w.__webglStateSnapshot?.().instances?.map((instance: any) => ({
            instanceId: instance.instanceId,
            visible: instance.visible,
            frameCount: instance.frameCount,
            msSinceLastFrame: instance.msSinceLastFrame,
            frameCircuit: instance.frameCircuit,
          }));
        });
        writeFileSync(path, JSON.stringify({ ...(await readPresentedTarget()), runtime }));
        await info.attach('unsubmitted-origin-target', { path, contentType: 'application/json' });
        throw error;
      }
      const target = await page.evaluate((position) => {
        const w = window as unknown as DesktopTestWindow;
        const renderer = w.__webglRenderer;
        const state = w.__webglState;
        const path = renderer.getCurrentPathMapper();
        const feature = w.__webglGenome.features.find(
          (candidate: any) => candidate.displayName === 'OriginSpanGene'
        );
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[data-testid="webgl-render-host"] canvas'
        )!;
        if (renderer.app.canvas !== canvas) throw Error('Wrong WebGL canvas owner');
        const rect = canvas.getBoundingClientRect();
        const layout = path.inputs.layout;
        const offset = layout.cdsChevronOffset - (feature.cdsLane ?? 0) * layout.cdsLaneStep;
        const point = path.featureLabelPosAt(position, offset);
        const toClient = (p: { x: number; y: number }) => ({
          x: rect.left + (p.x * rect.width) / state.width,
          y: rect.top + (p.y * rect.height) / state.height,
        });
        const texts: string[] = [];
        const visit = (node: any) => {
          if (node.visible === false || node.renderable === false || node.alpha === 0) return;
          if (typeof node.text === 'string') texts.push(node.text);
          for (const child of node.children ?? []) visit(child);
        };
        visit(renderer.app.stage);
        const fontContext = document.createElement('canvas').getContext('2d');
        if (!fontContext) throw Error('Canvas font measurement is unavailable');
        const readGlyphRaster = (
          glyph: any,
          expectedPosition: { x: number; y: number; angle: number }
        ) => {
          const submitted = glyph?._gpuData?.[renderer.app.renderer.uid];
          if (!submitted?.texture || submitted.renderable !== glyph) {
            throw Error('Expected an actual submitted text glyph from this renderer');
          }
          if (submitted.currentKey !== glyph.styleKey) {
            throw Error('The submitted text texture must match the current glyph style');
          }
          const style = glyph.style;
          fontContext.font = `${style.fontStyle} ${style.fontVariant} ${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
          fontContext.textBaseline = 'alphabetic';

          const fontBox = fontContext.measureText('|ÉqÅM');
          const alphabeticAscent = fontContext.measureText('M').actualBoundingBoxAscent;
          fontContext.textBaseline = 'middle';
          const middleAscent = fontContext.measureText('M').actualBoundingBoxAscent;
          const lineShift = Math.max(
            0,
            (style.lineHeight -
              fontBox.actualBoundingBoxAscent -
              fontBox.actualBoundingBoxDescent) /
              2
          );
          return {
            text: glyph.text,
            fontFamily: style.fontFamily,
            fontWeight: style.fontWeight,
            rasterFontSize: Number(style.fontSize),
            scale: { x: glyph.scale.x, y: glyph.scale.y },
            alpha: glyph.alpha,
            anchorX: glyph.anchor.x,
            textureHeight: submitted.texture.orig.height,
            submittedBounds: { ...submitted.bounds },
            submittedAlphabeticBaseline:
              (submitted.bounds.minY + fontBox.actualBoundingBoxAscent + lineShift) * glyph.scale.y,
            canvasMiddleAlphabeticBaseline: alphabeticAscent - middleAscent,
            x: glyph.x,
            y: glyph.y,
            rotation: glyph.rotation,
            expectedPosition,
            styleAssumptions: {
              fontStyle: style.fontStyle,
              fontVariant: style.fontVariant,
              padding: style.padding,
              trim: style.trim,
              textureTrim: submitted.texture.trim ?? null,
              textBaseline: style.textBaseline,
              strokeWidth: style.stroke?.width ?? 0,
              dropShadow: Boolean(style.dropShadow),
            },
          };
        };
        const nucleotideGlyphs = [
          {
            strand: 'forward',
            expectedText: 'a',
            ...readGlyphRaster(
              renderer.sequenceTrack.fwdMap.get(position),
              path.fwdStrandAt(position)
            ),
          },
          {
            strand: 'reverse',
            expectedText: 't',
            ...readGlyphRaster(
              renderer.sequenceTrack.revMap.get(position),
              path.revStrandAt(position)
            ),
          },
        ];
        const track = renderer.codonTrack;
        const cell = track.hitCache.find(
          (hit: any) => hit.featureId === feature.id && position >= hit.start && position <= hit.end
        );
        let aminoAcid = null;
        if (cell) {
          const start = path.featureLabelPosAt(cell.start - 0.5, offset);
          const end = path.featureLabelPosAt(cell.end + 0.5, offset);
          const middle = path.featureLabelPosAt((cell.start + cell.end) / 2, offset);
          const halfHeight = path.scaleNormalOffset(((path.pixelsPerBp * 20) / 8) * 0.45);
          const depth = Math.round(halfHeight * 2 * 0.17);
          const tx = Math.cos(middle.angle);
          const ty = Math.sin(middle.angle);
          const nx = -ty;
          const ny = tx;
          const expectedPoints = [
            start.x - nx * halfHeight,
            start.y - ny * halfHeight,
            end.x - nx * halfHeight,
            end.y - ny * halfHeight,
            end.x + tx * depth,
            end.y + ty * depth,
            end.x + nx * halfHeight,
            end.y + ny * halfHeight,
            start.x + nx * halfHeight,
            start.y + ny * halfHeight,
            start.x + tx * depth,
            start.y + ty * depth,
          ];
          const letters = track.letterPool.slice(0, track.letterIndex);
          const glyph = letters.reduce((nearest: any, letter: any) => {
            const distance = (text: any) => Math.hypot(text.x - middle.x, text.y - middle.y);
            return !nearest || distance(letter) < distance(nearest) ? letter : nearest;
          }, null);
          const originalFontSize = Math.max(1, Math.round(((path.pixelsPerBp * 11) / 8) * 1.27));
          const nudgeY = Math.round(originalFontSize * 0.06);
          const nudgeX = (feature.direction === 'reverse' ? -1 : 1) * depth * 0.3;
          aminoAcid = {
            points: cell.pts,
            expectedPoints,
            ...readGlyphRaster(glyph, {
              x:
                (middle.angle === 0 ? (start.x + end.x) / 2 : middle.x) + tx * nudgeX + nx * nudgeY,
              y: middle.y + ty * nudgeX + ny * nudgeY,
              angle: middle.angle,
            }),
            fontSize: glyph ? Number(glyph.style.fontSize) * Math.abs(glyph.scale.x) : null,
            originalFontSize,
            chevronHeight: halfHeight * 2,
            depth,
          };
        }
        return {
          bp: position,
          point,
          client: toClient(point),
          width: state.width,
          height: state.height,
          zoom: state.zoom,
          mappedBp: renderer.screenToBp(point.x, point.y, state),
          sequenceVisible: path.sequenceVisible,
          sequenceOpacity: layout.sequenceOpacity,
          offset,
          texts,
          codonTrack: track.getDebugSnapshot(),
          nucleotideFontSize: (11 * path.pixelsPerBp) / 8,
          nucleotideGlyphs,
          aminoAcid,
        };
      }, bp);
      receipts.push({ region, ...target });
      await info.attach(`nonwrapped-origin-${bp}-canvas`, {
        body: await canvas.screenshot(),
        contentType: 'image/png',
      });
      expect(target.sequenceVisible, 'source is presented at readable codon scale').toBe(true);
      expect(target.sequenceOpacity).toBeGreaterThan(0.9);
      expect(target.point.x).toBeGreaterThan(8);
      expect(target.point.x).toBeLessThan(target.width - 8);
      expect(target.point.y).toBeGreaterThan(8);
      expect(target.point.y).toBeLessThan(target.height - 8);
      expect(target.mappedBp, 'the drawn lane must resolve to the intended base').toBe(bp);
      expect(target.texts.join(''), 'region pills and lengths must not be painted').not.toMatch(
        /(?:Exon|Intron)\s*\d+/i
      );
      expect(target.codonTrack).toMatchObject({
        intronLabelCount: 0,
        intronLabelPoolSize: 0,
        curvedIntronLabelCount: 0,
        intronLabelSample: [],
      });
      for (const glyph of target.nucleotideGlyphs) {
        expect(glyph.text.toLowerCase(), `${glyph.strand} nucleotide at ${bp}`).toBe(
          glyph.expectedText
        );
        expectExactGlyphRaster(glyph, target.nucleotideFontSize, 'normal');
      }
      if (region.startsWith('Exon')) {
        expect(
          target.aminoAcid,
          'the target must lie in an actual filled codon cell'
        ).not.toBeNull();
        const aa = target.aminoAcid!;
        expect(aa.text).toBe('K');
        expectExactGlyphRaster(aa, aa.originalFontSize, '500');
        expect(aa.fontSize).toBe(aa.originalFontSize);
        expect(aa.points).toHaveLength(aa.expectedPoints.length);
        for (let index = 0; index < aa.points.length; index++) {
          expect(
            aa.points[index],
            'glyph reduction must preserve the original chevron'
          ).toBeCloseTo(aa.expectedPoints[index], 8);
        }
      } else {
        expect(
          target.aminoAcid,
          'the intron must remain a connector, without codon fill'
        ).toBeNull();

        const { data, info: image } = await sharp(await canvas.screenshot())
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const pixel = (dx: number, dy: number) => {
          const x = Math.round(((target.point.x + dx) * image.width) / target.width);
          const y = Math.round(((target.point.y + dy) * image.height) / target.height);
          const index = (y * image.width + x) * image.channels;
          return [data[index], data[index + 1], data[index + 2]];
        };
        let connectorInk = 0;
        for (let dx = -4; dx <= 4; dx++) {
          const above = pixel(dx, -5);
          const below = pixel(dx, 5);
          for (const dy of [-1, 0, 1]) {
            const center = pixel(dx, dy);
            const contrast = (background: number[]) =>
              center.reduce(
                (sum, value, channel) => sum + Math.abs(value - background[channel]),
                0
              );
            if (contrast(above) > 24 && contrast(below) > 24) connectorInk++;
          }
        }
        receipts[receipts.length - 1].connectorInk = connectorInk;
        expect(
          connectorInk,
          'the real connector must pass through the mapped intron center'
        ).toBeGreaterThan(4);
      }

      await page.mouse.move(target.client.x, target.client.y);
      const tooltip = page.getByTestId('webgl-feature-tooltip');
      await expect(tooltip).toBeVisible();
      await expect(tooltip.locator('div').first()).toHaveText('OriginSpanGene');
      await expect(
        tooltip.locator('div').filter({ hasText: new RegExp('^' + region + '$') })
      ).toHaveCount(1);
      await expect(tooltip).not.toContainText(/(?:Exon|Intron)\s*\d+.*\d+\s*bp/);
    }
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await info.attach('nonwrapped-origin-hover-geometry', {
      body: JSON.stringify({ source, receipts, errors }),
      contentType: 'application/json',
    });
    await info.attach('nonwrapped-origin-hover-review', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  }
});

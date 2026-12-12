// @electron-lane macos-gpu
import {
  _electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import {
  releaseSequenceFixtureProjects,
  stageSequenceFixtureInProject,
} from './helpers/project-sequence-fixture';
import { writeFileSync } from 'node:fs';
import { createNativeWheelInput, type NativeWheelPacket } from './fixtures/native-wheel-input';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { scrollWrapToPosition } from '../helpers/wrap-viewer';
import {
  assertNativeWheelPackets,
  startWheelSubmissionLedger,
  stopWheelSubmissionLedger,
} from '../helpers/sequence-wheel-submissions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, info) => {
    const userData = createWebGLUserData(`sequence-row-hitbox-${process.pid}-${info.workerIndex}`, {
      sidecarMode: 'isolated',
    });
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [ELECTRON_MAIN, '--e2e', `--user-data-dir=${userData}`],
        env: createWebGLElectronEnv(),
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
      releaseSequenceFixtureProjects();
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

test.use({ trace: 'off' });

test('complete MG1655 native Command zoom anchors the painted row at its top throughout morph', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  expect(process.platform).toBe('darwin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const native = await createNativeWheelInput(electronApp, info);
  await native.prepare({ width: 3290, height: 1890 });
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([3290, 1890]);
  const sequencePath = await stageSequenceFixtureInProject(page, fixturePath('mg1655Complete'));
  await page.evaluate(async (path) => {
    const w = window as unknown as DesktopTestWindow;
    w.__canvasDrawnRowDiagnostics = true;
    w.__zoomPerf = { samples: [], logThresholdMs: Infinity };
    await w.__test.openSequenceTab(path);
  }, sequencePath);
  await expect(page.getByTestId('sequence-scroll-container')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as DesktopTestWindow).__canvasContentReport?.sequenceLength
      )
    )
    .toBe(4_641_652);
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  await page.getByTestId('sequence-pane-zoom-slider').fill('9.2');

  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBeCloseTo(9.2, 6);
  await scrollWrapToPosition(page, 4_183_000);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        const state = w.__sequenceViewerDiagnostics.viewportAnchor();
        return !state.zooming && !state.presentationPending && state.ackMatchesDisplayedLayout;
      })
    )
    .toBe(true);
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([3290, 1890]);

  const setup = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
    const g = w.__sequenceViewerDiagnostics.layoutGeometry();
    return {
      zoom: w.__canvasContentReport.zoomLevel,
      config: g.config,
      scrollTop: sc.scrollTop,
      height: sc.clientHeight,
      anchor: w.__sequenceViewerDiagnostics.viewportAnchor(),
      viewports: (() => {
        const frame = w.__sequenceViewerDiagnostics.frameState();
        return {
          domScrollTop: frame.domScrollTop,
          viewportRef: frame.viewportRef,
          reactViewport: frame.reactViewport,
          renderViewport: frame.renderViewport,
        };
      })(),
      rows: g.rows.map((row: any) => ({
        index: row.lineIndex,
        start: row.startPos,
        end: row.endPos,
        y: row.y,
        summaryY: g.summary.rowYOffsets[row.lineIndex],
        summaryHeight: g.summary.rowHeights[row.lineIndex],
        bounds: row.paintedBackground,
        cds: row.cds.length,
      })),
    };
  });
  writeFileSync(info.outputPath('row-top-setup.json'), JSON.stringify(setup));
  const readPoint = () =>
    page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = sc.getBoundingClientRect();
      const g = w.__sequenceViewerDiagnostics.layoutGeometry();
      const state = w.__sequenceViewerDiagnostics.viewportAnchor();
      if (state.zooming || state.presentationPending || !state.ackMatchesDisplayedLayout)
        return null;
      for (let i = 0; i < g.rows.length; i++) {
        const row = g.rows[i];
        const bounds = row.paintedBackground;
        if (!bounds || row.cds.length === 0) continue;
        const stripeTop = rect.top + bounds.y - sc.scrollTop;

        const clientY = Math.ceil(stripeTop) + 1;
        const y = clientY - rect.top;
        const contentY = clientY - rect.top + sc.scrollTop;
        if (
          g.rows.slice(i + 1).some((next: any) => {
            const b = next.paintedBackground;
            return b && contentY >= b.y && contentY < b.y + b.height;
          })
        )
          continue;
        if (y < 80 || y > sc.clientHeight - 80) continue;
        const clientX = Math.round(
          rect.left + Math.min(rect.width - 80, g.config.marginLeft + 20 * g.config.charWidth)
        );
        return {
          x: clientX,
          y: clientY,
          stripeTop,
          charWidth: g.config.charWidth,
          rowIndex: row.lineIndex,
          rowStart: row.startPos,
          rowLength: row.endPos - row.startPos,
          resolved: w.__harnessAnchor.zoomBpAt(clientX, clientY),
        };
      }
      return null;
    });
  let settledPoint: Awaited<ReturnType<typeof readPoint>> = null;
  let previousPoint: string | null = null;
  await expect
    .poll(async () => {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      const candidate = await readPoint();
      const fingerprint = candidate ? JSON.stringify(candidate) : null;
      settledPoint = fingerprint && fingerprint === previousPoint ? candidate : null;
      previousPoint = fingerprint;
      return settledPoint !== null;
    })
    .toBe(true);
  const point = settledPoint!;
  expect(point.charWidth).toBeCloseTo(9.2 * 0.08, 6);
  expect(point.y - point.stripeTop).toBeGreaterThan(0);
  expect(point.y - point.stripeTop).toBeLessThanOrEqual(2);
  expect((point.resolved - point.rowStart + 4_641_652) % 4_641_652).toBeLessThan(point.rowLength);
  await page.mouse.move(point.x, point.y);
  await startWheelSubmissionLedger(page, {
    canvasSelector: '[data-testid="sequence-canvas-main"]',
    surface: 'wrap',
  });

  await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    w.__zoomPerf.anchorCaptures = [];
    w.__rowTopZoomSamples = [];
    w.__rowNativeCursorSamples = [];
    const onWheel = (event: WheelEvent) => {
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = sc.getBoundingClientRect();
      const g = w.__sequenceViewerDiagnostics.layoutGeometry();
      w.__rowNativeCursorSamples.push({
        t: performance.now(),
        clientX: event.clientX,
        clientY: event.clientY,
        resolved: w.__harnessAnchor.zoomBpAt(event.clientX, event.clientY),
        scrollTop: sc.scrollTop,
        rectTop: rect.top,
        rectLeft: rect.left,
        rows: g.rows.map((row: any) => ({
          index: row.lineIndex,
          start: row.startPos,
          end: row.endPos,
          y: row.y,
          paintedBackground: row.paintedBackground,
        })),
      });
    };
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    w.__stopRowNativeCursorSamples = () =>
      window.removeEventListener('wheel', onWheel, { capture: true });
    w.__rowTopZoomSampling = true;
    const sample = () => {
      if (!w.__rowTopZoomSampling) return;
      const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;
      const rect = sc.getBoundingClientRect();
      const g = w.__sequenceViewerDiagnostics.layoutGeometry();
      const state = w.__sequenceViewerDiagnostics.viewportAnchor();
      if (state.ackMatchesDisplayedLayout) {
        const rows = g.rows as any[];
        const checks = [];
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const bounds = row.paintedBackground;
          if (!bounds || bounds.height <= 1) continue;
          const contentY = bounds.y + 0.5;
          const y = contentY - sc.scrollTop;
          if (y < 4 || y > sc.clientHeight - 4) continue;

          if (
            rows.slice(i + 1).some((next) => {
              const b = next.paintedBackground;
              return b && contentY >= b.y && contentY < b.y + b.height;
            })
          )
            continue;
          const x = rect.left + rect.width * 0.5;
          const bp = w.__harnessAnchor.zoomBpAt(x, rect.top + y);
          const offset = bp === null ? Infinity : (bp - row.startPos + 4_641_652) % 4_641_652;
          checks.push({
            row: row.lineIndex,
            start: row.startPos,
            length: row.endPos - row.startPos,
            top: bounds.y,
            contentTop: row.y,
            bp,
            correct: offset < row.endPos - row.startPos,
          });
        }
        w.__rowTopZoomSamples.push({
          t: performance.now(),
          zoom: w.__canvasContentReport.zoomLevel,
          zooming: state.zooming,
          morphing: rows.some((row) => !!row.trackMorph),
          checks,
        });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

  const packets: NativeWheelPacket[] = [
    ...Array.from({ length: 220 }, (_, i) => ({
      deltaY: i < 110 ? -5 : 5,
      command: true,
      phase: i === 0 ? 1 : 4,
    })),
    { deltaY: 0, phase: 8, command: true },
  ];
  const sourceTimes = await native.burst(point, packets, 8);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !(window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
            .zooming
      )
    )
    .toBe(true);
  const submissions = await stopWheelSubmissionLedger(page);
  const receipt = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    w.__rowTopZoomSampling = false;
    w.__stopRowNativeCursorSamples();
    return {
      samples: w.__rowTopZoomSamples,
      nativeCursorSamples: w.__rowNativeCursorSamples,
      captures: w.__zoomPerf.anchorCaptures,
      frame: w.__canvasLastDrawnFrame,
      domScrollTop: document.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      )!.scrollTop,
    };
  });
  const receiptJson = JSON.stringify({ point, packets, sourceTimes, submissions, ...receipt });
  writeFileSync(info.outputPath('native-painted-row-top-anchor.json'), receiptJson);
  await info.attach('native-painted-row-top-anchor', {
    body: receiptJson,
    contentType: 'application/json',
  });
  assertNativeWheelPackets(submissions.inputs, packets);
  expect(receipt.captures.length).toBeGreaterThan(0);
  expect(receipt.captures[0].bp).toBe(point.resolved);
  const active = receipt.samples.filter((sample: any) => sample.zooming);
  expect(active.length).toBeGreaterThan(20);
  expect(Math.min(...active.map((sample: any) => sample.zoom))).toBeLessThan(10);
  expect(Math.max(...active.map((sample: any) => sample.zoom))).toBeGreaterThan(60);
  expect(active.some((sample: any) => sample.morphing)).toBe(true);
  const checks = active.flatMap((sample: any) => sample.checks);
  expect(checks.length).toBeGreaterThan(100);
  expect(checks.filter((check: any) => !check.correct)).toEqual([]);
  expect(receipt.frame.rows.length).toBeGreaterThan(0);
  expect(receipt.frame.scrollTop).toBeCloseTo(receipt.domScrollTop, 4);
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
    'data-render-status',
    'ready'
  );
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

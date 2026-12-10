// @electron-lane manual: WebGL diagnostic harness; needs WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1 and the MG1655 genome
import { test, expect, _electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { fixturePath } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const OUT_DIR = join(__dirname, '../../.evidence/webgl-stadium-camera-diagnostics');
const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');
const FIT_TOLERANCE_PX = 0.5;

type TraceConfig = {
  id: string;
  width: number;
  paneHeight: number;
  geometryHeight: number;
  morph: number;
  viewOffset: number;
};

type TraceSample = {
  zoom: number;
  bpPerPixel: number;
  pixelsPerBp: number;
  overviewLaneScale: number;
  sequenceRevealProgress: number;
  sequenceVisible: boolean;
  topStackTopY: number;
  topStackBottomY: number;
  topStackCenterY: number;
  fullStackTopY: number;
  fullStackBottomY: number;
  fullStackCenterY: number;
  rulerY: number;
  cameraProgress: number;
  overviewBackboneTargetY: number;
  transitionAnchorBackboneTargetY: number;
  detailBackboneTargetY: number;
  backboneTargetY: number;
  cameraTargetTravelPx: number;
  cameraTransitionEndFitRatio: number;
  cameraFitRatio: number;
};

type TraceSummary = {
  config: TraceConfig;
  sampleCount: number;
  maxCenterStep: number;
  maxCenterStepIndex: number;
  maxRulerStep: number;
  maxRulerStepIndex: number;
  maxCenterStepTravelPct: number;
  maxRulerStepTravelPct: number;
  centerReversalIndices: number[];
  rulerReversalIndices: number[];
  fitViolations: Array<{ index: number; sample: TraceSample }>;
  rulerFitViolations: Array<{ index: number; sample: TraceSample }>;
  physicallyTooTallCount: number;
};

const matrix: TraceConfig[] = [180, 220, 360, 520].flatMap((paneHeight) =>
  [0, 0.5, 1].flatMap((morph) =>
    [0, 0.25].map((viewOffset) => ({
      id: `pane-${paneHeight}-geometry-${paneHeight <= 220 ? 180 : 260}-morph-${morph}-offset-${viewOffset}`,
      width: 1327,
      paneHeight,
      geometryHeight: paneHeight <= 220 ? 180 : 260,
      morph,
      viewOffset,
    }))
  )
);

const electronFixture = test.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-stadium-camera-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

electronFixture.skip(
  process.env.WAYPOINT_WEBGL_DIAGNOSTIC_E2E !== '1',
  'WebGL stadium camera diagnostic is opt-in; run with WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1'
);

async function prepare(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow;
    w.__webglExposeForTests = true;
    w.__skipWelcome = true;
    await w.__test?.dismissWelcome?.();
    w.__test?.closeAllTabs?.();
    w.__test?.getCanvasStore?.()?.joinAllPanels?.();
  });
}

async function openSequence(page: Page, filePath: string): Promise<void> {
  await page.evaluate(async (path) => {
    const w = window as unknown as DesktopTestWindow;
    w.__webglExposeForTests = true;
    w.__webglReady = false;
    w.__test?.closeAllTabs?.();
    w.__test?.getCanvasStore?.()?.joinAllPanels?.();
    await w.__test.openSequenceTab(path);
  }, filePath);
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="sequence-minimap"][data-minimap-type="webgl"]') !==
        null && (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    { timeout: 90_000 }
  );
}

function maxAdjacentStep(samples: TraceSample[], key: keyof TraceSample) {
  let index = 0;
  let delta = 0;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1][key];
    const current = samples[i][key];
    if (typeof prev !== 'number' || typeof current !== 'number') continue;
    const step = current - prev;
    if (Math.abs(step) > Math.abs(delta)) {
      index = i;
      delta = step;
    }
  }
  return { index, delta: Math.abs(delta) };
}

function significantReversals(values: number[], thresholdPx: number): number[] {
  const reversals: number[] = [];
  for (let i = 2; i < values.length; i++) {
    const prev = values[i - 1] - values[i - 2];
    const next = values[i] - values[i - 1];
    if (prev === 0 || next === 0 || Math.sign(prev) === Math.sign(next)) continue;
    if (Math.abs(prev) + Math.abs(next) >= thresholdPx) reversals.push(i - 1);
  }
  return reversals;
}

function summarizeTrace(config: TraceConfig, samples: TraceSample[]): TraceSummary {
  const centerStep = maxAdjacentStep(samples, 'topStackCenterY');
  const rulerStep = maxAdjacentStep(samples, 'rulerY');
  const fitViolations: TraceSummary['fitViolations'] = [];
  const rulerFitViolations: TraceSummary['rulerFitViolations'] = [];
  let physicallyTooTallCount = 0;

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const stackHeight = sample.topStackBottomY - sample.topStackTopY;
    if (stackHeight > config.paneHeight + FIT_TOLERANCE_PX) {
      physicallyTooTallCount += 1;
      continue;
    }
    if (
      sample.topStackTopY < -FIT_TOLERANCE_PX ||
      sample.topStackBottomY > config.paneHeight + FIT_TOLERANCE_PX
    ) {
      fitViolations.push({ index: i, sample });
    }
    if (sample.rulerY < 0 || sample.rulerY > config.paneHeight) {
      rulerFitViolations.push({ index: i, sample });
    }
  }

  return {
    config,
    sampleCount: samples.length,
    maxCenterStep: +centerStep.delta.toFixed(3),
    maxCenterStepIndex: centerStep.index,
    maxRulerStep: +rulerStep.delta.toFixed(3),
    maxRulerStepIndex: rulerStep.index,
    maxCenterStepTravelPct: +(
      (centerStep.delta / Math.max(1, samples[centerStep.index]?.cameraTargetTravelPx ?? 1)) *
      100
    ).toFixed(2),
    maxRulerStepTravelPct: +(
      (rulerStep.delta / Math.max(1, samples[rulerStep.index]?.cameraTargetTravelPx ?? 1)) *
      100
    ).toFixed(2),
    centerReversalIndices: significantReversals(
      samples.map((sample) => sample.topStackCenterY),
      7
    ),
    rulerReversalIndices: significantReversals(
      samples.map((sample) => sample.rulerY),
      7
    ),
    fitViolations,
    rulerFitViolations,
    physicallyTooTallCount,
  };
}

function writeTraceEvidence(
  results: Array<{ config: TraceConfig; samples: TraceSample[] }>,
  summaries: TraceSummary[]
): void {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    join(OUT_DIR, 'latest.json'),
    JSON.stringify({ timestamp: new Date().toISOString(), summaries, results }, null, 2)
  );
}

electronFixture.describe.serial('WebGL stadium camera diagnostics', () => {
  electronFixture(
    'MG1655 zoom trace covers pane heights and circularity morphs',
    async ({ page }) => {
      electronFixture.setTimeout(240_000);
      await prepare(page);
      expect(existsSync(MG1655_PATH), `${MG1655_PATH} must exist for live diagnostics`).toBe(true);
      await openSequence(page, MG1655_PATH);

      const results = await page.evaluate(async (configs: TraceConfig[]) => {
        const w = window as unknown as DesktopTestWindow;
        const renderer = w.__webglRenderer;
        const state = w.__webglState;
        const genome = w.__webglGenome;
        if (!renderer || !state || !genome) throw new Error('WebGL test handles unavailable');
        if (!genome.circular) throw new Error('stadium camera diagnostics require circular genome');

        const wrapBp = (bp: number) => ((bp % genome.length) + genome.length) % genome.length;
        const visibleBpAt = (normalizedBp: number, viewOffset: number) =>
          wrapBp(normalizedBp + viewOffset * genome.length);
        const zoomTraceValues = (minZoom: number, maxZoom: number) => {
          const values: number[] = [];
          let zoom = Math.max(minZoom, 0.01);
          while (zoom < maxZoom) {
            values.push(zoom);
            zoom *= zoom < 120 ? 1.035 : 1.06;
          }
          values.push(maxZoom);
          return values;
        };
        const midBps = (dims: { straightLength: number; totalLength: number; radius: number }) => {
          const capLength = Math.PI * dims.radius;
          return {
            top: (dims.straightLength / dims.totalLength / 2) * genome.length,
            right: ((dims.straightLength + capLength / 2) / dims.totalLength) * genome.length,
            bottom:
              ((dims.straightLength + capLength + dims.straightLength / 2) / dims.totalLength) *
              genome.length,
            left:
              ((dims.straightLength * 2 + capLength + capLength / 2) / dims.totalLength) *
              genome.length,
          };
        };
        const frameFor = renderer.computeFrameForState.bind(renderer);
        const traces: Array<{ config: TraceConfig; samples: TraceSample[] }> = [];

        for (const config of configs) {
          state.width = config.width;
          state.height = config.paneHeight;
          state.geometryHeight = config.geometryHeight;
          state.morph = config.morph;
          state.viewOffset = config.viewOffset;
          state.highlightRange = null;
          state.cursorPosition = null;
          state.hoverPosition = null;
          state.hoveredId = null;
          renderer.app.renderer.resize(state.width, state.height);

          const minZoom = Math.max(0.01, renderer.getMinZoom?.(state) ?? 0.01);
          const samples: TraceSample[] = [];

          for (const zoom of zoomTraceValues(minZoom, 6000)) {
            state.zoom = zoom;
            state.viewOffset = config.viewOffset;
            renderer.render(state);
            const path = renderer.getCurrentPathMapper?.();
            const frame = frameFor(state);
            if (!path || !frame) throw new Error(`missing path/frame for ${config.id}`);
            const overviewLaneScale = frame.layout.overviewLaneScale ?? 1;
            const visualLaneStackBounds = frame.rawLaneStackBounds ?? frame.laneStackBounds;
            const minOffset = visualLaneStackBounds.minOffset;
            const maxOffset = visualLaneStackBounds.maxOffset;
            const mids = midBps(frame.dims);
            const topBp = visibleBpAt(mids.top, state.viewOffset);
            const topOuter = path.featureLabelPosAt(topBp, minOffset);
            const topInner = path.featureLabelPosAt(topBp, maxOffset);
            const fullYs = [mids.top, mids.right, mids.bottom, mids.left].flatMap((bp) => {
              const visibleBp = visibleBpAt(bp, state.viewOffset);
              return [
                path.featureLabelPosAt(visibleBp, minOffset).y,
                path.featureLabelPosAt(visibleBp, maxOffset).y,
              ];
            });
            const fullTop = Math.min(...fullYs);
            const fullBottom = Math.max(...fullYs);

            samples.push({
              zoom,
              bpPerPixel: frame.bpPerPixel,
              pixelsPerBp: frame.pixelsPerBp,
              overviewLaneScale,
              sequenceRevealProgress: frame.layout.sequenceRevealProgress ?? 0,
              sequenceVisible: !!frame.layout.sequenceVisible,
              topStackTopY: Math.min(topOuter.y, topInner.y),
              topStackBottomY: Math.max(topOuter.y, topInner.y),
              topStackCenterY: (topOuter.y + topInner.y) / 2,
              fullStackTopY: fullTop,
              fullStackBottomY: fullBottom,
              fullStackCenterY: (fullTop + fullBottom) / 2,
              rulerY: path.rulerAt(topBp).y,
              cameraProgress: frame.cameraDebug?.progress ?? 0,
              overviewBackboneTargetY: frame.cameraDebug?.overviewBackboneTargetY ?? 0,
              transitionAnchorBackboneTargetY:
                frame.cameraDebug?.transitionAnchorBackboneTargetY ?? 0,
              detailBackboneTargetY: frame.cameraDebug?.detailBackboneTargetY ?? 0,
              backboneTargetY: frame.cameraDebug?.backboneTargetY ?? 0,
              cameraTargetTravelPx: frame.cameraDebug?.targetTravelPx ?? 0,
              cameraTransitionEndFitRatio: frame.cameraDebug?.transitionEndFitRatio ?? 0,
              cameraFitRatio: frame.cameraDebug?.fitRatio ?? 0,
            });
          }

          traces.push({ config, samples });
        }

        return traces;
      }, matrix);

      const summaries = results.map((result) => summarizeTrace(result.config, result.samples));
      writeTraceEvidence(results, summaries);
      const failures: string[] = [];
      for (const summary of summaries) {
        const label = summary.config.id;
        if (summary.sampleCount < 80)
          failures.push(`${label}: only ${summary.sampleCount} samples`);
        if (summary.maxCenterStep > 22) {
          failures.push(
            `${label}: center step ${summary.maxCenterStep}px at ${summary.maxCenterStepIndex}`
          );
        }
        if (summary.maxRulerStep > 22) {
          failures.push(
            `${label}: ruler step ${summary.maxRulerStep}px at ${summary.maxRulerStepIndex}`
          );
        }
        if (summary.centerReversalIndices.length > 0) {
          failures.push(`${label}: center reversals ${summary.centerReversalIndices.join(', ')}`);
        }
        if (summary.rulerReversalIndices.length > 0) {
          failures.push(`${label}: ruler reversals ${summary.rulerReversalIndices.join(', ')}`);
        }
        if (summary.fitViolations.length > 0) {
          failures.push(`${label}: ${summary.fitViolations.length} fit violations`);
        }
        if (summary.rulerFitViolations.length > 0) {
          failures.push(`${label}: ${summary.rulerFitViolations.length} ruler fit violations`);
        }
      }

      console.log(`[STADIUM-CAMERA] wrote ${results.length} traces to ${OUT_DIR}/latest.json`);
      expect(
        failures,
        `Stadium camera diagnostics failed:\n${failures.join('\n')}\n\nSummaries:\n${JSON.stringify(
          summaries,
          null,
          2
        )}`
      ).toEqual([]);
    }
  );
});

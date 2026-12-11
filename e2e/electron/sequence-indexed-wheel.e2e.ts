// @electron-lane macos-gpu
import type { Page } from '@playwright/test';
import {
  assertNativeWheelPackets,
  observeAnimationFrames,
  startWheelSubmissionLedger,
  stopWheelSubmissionLedger,
  type AnimationFrameObservation,
  type WheelSubmissionLedger,
} from '../helpers/sequence-wheel-submissions';
import { expect, test as base } from './electron-fixtures';
import { usePublishedGrch38 } from './fixtures/prepared-grch38';
import { frameBudget } from '../helpers/frame-budget';
import { createNativeWheelInput, type NativeWheelPacket } from './fixtures/native-wheel-input';
import { clickOpenHostedReference } from './fixtures/reference-library';
import {
  assertPublishedCacheBaselineUnchanged,
  readPublishedCacheBaseline,
} from './helpers/prepared-reference-cache-baseline';

const test = base.extend<object, { referenceCache: void }>({
  referenceCache: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      if (
        process.env.DNAFORGE_REFERENCE_ASSET_CACHE_ROOT ||
        process.env.DNAFORGE_REFERENCE_ASSET_ROOT
      ) {
        await use();
        return;
      }
      await usePublishedGrch38(workerInfo.workerIndex, () => use());
    },
    { scope: 'worker', auto: true, timeout: 10 * 60_000 },
  ],
});

const GRCH38_BP = 3_088_269_832;
const MAP = '[data-testid="indexed-genome-canvas-host"] [data-testid="indexed-genome-webgl-map"]';
const CANVAS = `${MAP} canvas`;

interface IndexedPath {
  viewStartBp: number;
  viewEndBp: number;
  pixelsPerBp: number;
  bpLeftX: (bp: number) => number;
}

interface IndexedRenderer {
  getCurrentPathMapper: () => IndexedPath | null;
  getRendererDebugSnapshot: () => {
    laneContract?: {
      trackInstanceIds?: string[];
      trackDiagnostics?: Record<string, { chromosomeCount?: number }>;
    };
    annotationOverlay?: {
      annotationPresentationOwners?: Array<{ visible?: boolean; coverageComplete?: boolean }>;
    };
  };
}

interface IndexedRuntime {
  __webglExposeForTests?: boolean;
  __wheelSubmissions?: WheelSubmissionLedger;
  __webglRenderer?: IndexedRenderer;
  __webglRendererByProduct?: { indexed?: IndexedRenderer };
  __webglGenome?: { length: number; circular: boolean };
  __webglState?: {
    zoom: number;
    viewOffset: number;
    width: number;
    performanceMode?: string;
  };
  __webglSetZoom?: (zoom: number) => void;
  __webglSetViewOffset?: (offset: number) => void;
  __webglRequestRender?: () => void;
  __webglStateSnapshot?: () => {
    instances?: Array<{
      visible?: boolean;
      app?: { alive?: boolean };
      frameCount?: number;
      frameCircuit?: unknown;
    }>;
  };
}

async function readPose(page: Page, anchorX: number) {
  return page.evaluate(
    ({ anchorX, canvasSelector }) => {
      const runtime = window as unknown as IndexedRuntime;
      const renderer = runtime.__webglRendererByProduct?.indexed;
      const state = runtime.__webglState;
      const path = renderer?.getCurrentPathMapper();
      const canvas = document.querySelector<HTMLCanvasElement>(canvasSelector);
      if (!renderer || runtime.__webglRenderer !== renderer || !state || !path || !canvas)
        throw new Error('The main indexed canvas does not own the observed camera');
      const localX = anchorX - canvas.getBoundingClientRect().left;
      return {
        position: state.viewOffset,
        zoom: state.zoom,
        width: state.width,
        drawnPosition: path.viewStartBp / 3_088_269_832,
        anchorBp: (localX - path.bpLeftX(0)) / path.pixelsPerBp,
        performanceMode: state.performanceMode,
      };
    },
    { anchorX, canvasSelector: CANVAS }
  );
}

function assertSubmittedMotion(
  trace: WheelSubmissionLedger,
  field: 'position' | 'zoom',
  start: number,
  destination: number,
  precise: boolean
) {
  const moved = trace.frames.filter(
    (frame) => frame[field] !== null && Math.abs(frame[field]! - start) > 1e-10
  );
  expect(moved.length, 'the real indexed canvas must submit a changed pose').toBeGreaterThan(0);
  const input = trace.inputs.find((packet) => packet.deltaX !== 0 || packet.deltaY !== 0);
  if (!input) throw new Error('The indexed motion receipt has no admitted input');
  frameBudget(test.info()).atMost(
    'input to first changed scientific submission',
    moved[0].t - input.t,
    33.4
  );
  const direction = Math.sign(destination - start);
  let previous = start;
  for (const frame of trace.frames) {
    expect(frame.draws, 'real GPU draw submissions').toBeGreaterThan(0);
    expect(frame[field]).not.toBeNull();
    const value = frame[field]!;
    expect((value - previous) * direction).toBeGreaterThanOrEqual(-1e-10);
    expect((destination - value) * direction).toBeGreaterThanOrEqual(-1e-10);
    previous = value;
  }
  if (precise) {
    for (const frame of moved) expect(frame[field]).toBeCloseTo(destination, 9);
  } else {
    const intermediate = moved.filter((frame) => Math.abs(frame[field]! - destination) > 1e-10);
    frameBudget(test.info()).atLeast(
      'distinct intermediate poses per wheel tick',
      new Set(intermediate.map((frame) => frame[field])).size,
      3
    );
  }
}

test('native Command and Control wheel zoom and scrolling preserve the complete GRCh38 indexed genome', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  info.annotations.push({
    type: 'requires',
    description: 'macOS AppKit, real GPU, published complete GRCh38 reference asset cache',
  });
  expect(
    process.platform,
    'native indexed acceptance requires macOS; no skipped qualification'
  ).toBe('darwin');
  expect(
    process.env.PLAYWRIGHT_GPU_AVAILABLE,
    'native indexed acceptance requires real graphics'
  ).toBe('1');
  const baseline = readPublishedCacheBaseline({
    assemblyId: 'grch38',
    assemblyLengthBp: GRCH38_BP,
    memberCount: 24,
    themeMode: 'light',
  });
  try {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /camera|genome|indexed|pixi|renderer|webgl|wheel|zoom/i.test(message.text())
      )
        errors.push(message.text());
    });
    await page.evaluate(() => {
      (window as unknown as IndexedRuntime).__webglExposeForTests = true;
    });
    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    const humanGenome = library.getByTestId('reference-hosted-grch38');
    await expect(humanGenome).toContainText('GRCh38 (human)');

    await clickOpenHostedReference(humanGenome, 60_000);
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    await expect(page.locator(MAP)).toHaveCSS('pointer-events', 'auto', { timeout: 60_000 });
    await expect(page.locator(CANVAS)).toHaveCount(1);
    await expect(page.locator(CANVAS)).toBeVisible();
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const runtime = window as unknown as IndexedRuntime;
            const renderer = runtime.__webglRendererByProduct?.indexed;
            const snapshot = renderer?.getRendererDebugSnapshot();
            const lane = snapshot?.laneContract;
            const cytoband = lane?.trackInstanceIds?.find((id) => id.startsWith('cytoband-'));
            const owners = snapshot?.annotationOverlay?.annotationPresentationOwners ?? [];
            const visible = (runtime.__webglStateSnapshot?.().instances ?? []).filter(
              (instance) => instance.visible
            );
            return {
              indexedOwnsCamera: Boolean(renderer && runtime.__webglRenderer === renderer),
              length: runtime.__webglGenome?.length,
              circular: runtime.__webglGenome?.circular,
              chromosomes: cytoband ? lane?.trackDiagnostics?.[cytoband]?.chromosomeCount : null,
              completeAnnotationOwners: owners.filter(
                (owner) => owner.visible && owner.coverageComplete
              ).length,
              visibleRenderers: visible.length,
              presented: visible.every(
                (instance) =>
                  instance.app?.alive &&
                  (instance.frameCount ?? 0) >= 2 &&
                  instance.frameCircuit == null
              ),
            };
          }),
        { timeout: 60_000, intervals: [32, 64, 128, 250] }
      )
      .toEqual({
        indexedOwnsCamera: true,
        length: GRCH38_BP,
        circular: false,
        chromosomes: 24,
        completeAnnotationOwners: 1,
        visibleRenderers: 1,
        presented: true,
      });

    const graphics = await page.locator(CANVAS).evaluate((node) => {
      const canvas = node as HTMLCanvasElement;
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
      if (!gl || gl.isContextLost())
        throw new Error('The indexed canvas has no live WebGL context');
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        renderer: String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)),
        width: canvas.clientWidth,
        height: canvas.clientHeight,
      };
    });
    expect(graphics.renderer).not.toMatch(/swiftshader|llvmpipe|softpipe|software/i);
    expect(graphics.width).toBeGreaterThan(100);
    expect(graphics.height).toBeGreaterThan(30);
    await info.attach('complete-grch38-native-graphics', {
      body: JSON.stringify({ ...graphics, lengthBp: GRCH38_BP, chromosomes: 24 }),
      contentType: 'application/json',
    });

    await page.evaluate(() => {
      const runtime = window as unknown as IndexedRuntime;
      if (!runtime.__webglSetZoom || !runtime.__webglSetViewOffset)
        throw new Error('Missing indexed camera setup controls');
      runtime.__webglSetZoom(4);
      runtime.__webglSetViewOffset(0.35);
      runtime.__webglRequestRender?.();
    });
    const box = await page.locator(CANVAS).boundingBox();
    if (!box) throw new Error('Missing main indexed canvas bounds');
    const point = {
      x: Math.round(box.x + box.width * 0.4),
      y: Math.round(box.y + box.height / 2),
    };
    await expect
      .poll(async () => {
        const pose = await readPose(page, point.x);
        return Math.max(
          Math.abs(pose.zoom - 4),
          Math.abs(pose.position - 0.35),
          Math.abs(pose.drawnPosition - 0.35)
        );
      })
      .toBeLessThan(1e-10);
    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare();
    const capture = async (label: string, packet: NativeWheelPacket) => {
      const start = await readPose(page, point.x);
      await startWheelSubmissionLedger(page, { canvasSelector: CANVAS, surface: 'webgl' });
      let trace: WheelSubmissionLedger;
      let observation:
        | AnimationFrameObservation<{
            position: number;
            zoom: number;
            drawnPosition: number;
            submissions: number;
            inputs: number;
          }>
        | undefined;
      try {
        await native(point, packet);
        if (packet.precise !== false) await native(point, { ...packet, deltaY: 0, phase: 8 });
        observation = await observeAnimationFrames(
          page,
          await page.evaluateHandle(() => () => {
            const runtime = window as unknown as IndexedRuntime;
            const ledger = runtime.__wheelSubmissions;
            const state = runtime.__webglState;
            const renderer = runtime.__webglRendererByProduct?.indexed;
            const path = renderer?.getCurrentPathMapper();
            if (!ledger || !state || !path || runtime.__webglRenderer !== renderer)
              throw new Error('Indexed motion observation lost its camera or submission owner');
            return {
              position: state.viewOffset,
              zoom: state.zoom,
              drawnPosition: path.viewStartBp / 3_088_269_832,
              submissions: ledger.frames.length,
              inputs: ledger.inputs.length,
            };
          }),
          240
        );
      } finally {
        trace = await stopWheelSubmissionLedger(page);
      }
      const end = await readPose(page, point.x);
      await info.attach(label, {
        body: JSON.stringify({ startPose: start, endPose: end, ...trace, observation }),
        contentType: 'application/json',
      });
      assertNativeWheelPackets(
        trace.inputs,
        packet.precise === false ? [packet] : [packet, { ...packet, deltaY: 0, phase: 8 }]
      );
      const inputs = trace.inputs.filter((input) => input.deltaX !== 0 || input.deltaY !== 0);
      expect(
        inputs,
        'one admitted native packet reaches the indexed owner exactly once'
      ).toHaveLength(1);
      expect(Math.abs(inputs[0].deltaX), 'no horizontal input component').toBe(0);
      expect(inputs[0]).toMatchObject({
        deltaY: packet.deltaY * (packet.precise === false ? 40 : 1),
        trusted: true,
        metaKey: packet.command === true,
        ctrlKey: packet.control === true,
      });
      expect(end.width).toBe(start.width);
      expect(end.drawnPosition).toBeCloseTo(end.position, 10);
      if (!observation) throw new Error('Missing indexed camera observation window');
      const field = packet.command || packet.control ? 'zoom' : 'position';
      const direction = Math.sign(end[field] - start[field]);
      let previous = start[field];
      for (const { state } of observation.frames) {
        expect((state[field] - previous) * direction).toBeGreaterThanOrEqual(-1e-10);
        expect((end[field] - state[field]) * direction).toBeGreaterThanOrEqual(-1e-10);
        if (packet.precise !== false && Math.abs(state[field] - start[field]) > 1e-10)
          expect(state[field], 'no precision camera tail between submissions').toBeCloseTo(
            end[field],
            9
          );
        previous = state[field];
      }
      expect(observation.frames.at(-1)?.state.submissions).toBeGreaterThan(0);
      expect(observation.frames.at(-1)?.state.inputs).toBe(trace.inputs.length);
      return { start, end, trace };
    };

    for (const precise of [false, true]) {
      for (const modifier of ['command', 'control'] as const) {
        for (const deltaY of [-1, 1]) {
          const { start, end, trace } = await capture(
            `grch38-${precise ? 'precise' : 'coarse'}-${modifier}-${deltaY}`,
            { deltaY, phase: precise ? 1 : 0, precise, [modifier]: true }
          );
          const pixels = deltaY * (precise ? 1 : 40);
          const limit = Math.log(start.performanceMode === 'stability' ? 1.1 : 1.3);
          const destination =
            start.zoom * Math.exp(Math.max(-limit, Math.min(limit, -pixels * 0.008)));
          expect(end.zoom).toBeCloseTo(destination, 8);
          expect(Math.sign(end.zoom - start.zoom)).toBe(-Math.sign(deltaY));
          assertSubmittedMotion(trace, 'zoom', start.zoom, destination, precise);
          expect(Math.abs(end.anchorBp - start.anchorBp)).toBeLessThan(0.01);
          const cursorFraction = (point.x - box.x) / start.width;
          for (const frame of trace.frames) {
            if (frame.zoom === null) throw new Error('Submitted indexed frame has no zoom');
            expect(frame.position + cursorFraction / frame.zoom).toBeCloseTo(
              start.anchorBp / GRCH38_BP,
              12
            );
          }
        }
      }
    }
    for (const precise of [false, true]) {
      const { start, end, trace } = await capture(
        `grch38-${precise ? 'precise' : 'coarse'}-ordinary-pan-after-zoom`,
        { deltaY: precise ? 4 : 1, phase: precise ? 1 : 0, precise }
      );
      const destination = start.position + ((precise ? 4 : 40) * 0.001) / start.zoom;
      expect(end.position).toBeCloseTo(destination, 10);
      expect(end.zoom).toBeCloseTo(start.zoom, 10);
      assertSubmittedMotion(trace, 'position', start.position, destination, precise);
    }
    expect(errors).toEqual([]);
  } finally {
    assertPublishedCacheBaselineUnchanged(baseline);
  }
});

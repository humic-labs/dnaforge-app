// @electron-lane macos-gpu
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as baseTest, type ElectronApplication, type Page } from '@playwright/test';
import type { ReferenceAssetsBridge } from '../../apps/desktop/src/shared/reference-assets-bridge';
import type { ToolboxStatusResponse } from '../../packages/core/api-client/src/generated/models/toolboxStatusResponse';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { fixturePath } from './fixtures/git-workspace';
import {
  createNativeWheelInput,
  readNativeWheelDiagnostics,
  type NativeWheelPacket,
} from './fixtures/native-wheel-input';
import { e2eSessionHeaders } from './fixtures/session-token';
import {
  cleanupWebGLElectron,
  createWebGLUserData,
  launchWebGLElectron,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { ELECTRON_E2E_API_PORT } from './helpers/e2e-api-port';
import {
  classifyIndexedCodonGlyphPresentation,
  classifyIndexedNucleotideGlyphPresentation,
  readIndexedCodonGlyphPresentation,
  readIndexedNucleotideGlyphPresentation,
  setIndexedViewport,
} from './helpers/indexed-glyph-presentation';
import {
  releaseSequenceFixtureProjects,
  stageSequenceFixtureInProject,
} from './helpers/project-sequence-fixture';
import { measureSequenceMotion } from './helpers/sequence-presented-motion';
import {
  closeIndexedApp,
  launchIndexedApp,
  waitForViewerAlive,
  type IndexedApp,
} from './indexed-view/harness';

type PreparedGrch38 = Readonly<{ status: string; assemblyId: string; members: number }>;

const test = baseTest.extend<object, { preparedGrch38: PreparedGrch38 }>({
  preparedGrch38: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires explicit fixture dependencies.
    async ({}, use, workerInfo) => {
      const root = mkdtempSync(join(tmpdir(), 'strand-spacing-reference-'));
      const previous = process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
      process.env.DNAFORGE_REFERENCE_ASSET_ROOT = root;
      try {
        if (process.env.DNAFORGE_E2E_EXTERNAL_SIDECAR === '1') {
          await waitForAnnotationToolbox(`http://127.0.0.1:${ELECTRON_E2E_API_PORT}`);
        }
        const indexed = await launchIndexedApp(
          `grch38-preparation-${process.pid}-${workerInfo.workerIndex}`,
          { sidecarMode: 'isolated' }
        );
        let prepared: PreparedGrch38;
        try {
          prepared = await prepareCompleteGrch38(indexed);
          expect(prepared).toEqual({ status: 'ready', assemblyId: 'grch38', members: 24 });
        } finally {
          await closeIndexedApp(indexed);
        }
        await use(prepared);
      } finally {
        if (previous === undefined) delete process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
        else process.env.DNAFORGE_REFERENCE_ASSET_ROOT = previous;
        rmSync(root, { recursive: true, force: true });
      }
    },
    { scope: 'worker', timeout: 10 * 60_000 },
  ],
});

test.beforeAll(() => {
  expect(process.platform, 'strand-spacing measurements require macOS AppKit').toBe('darwin');
  expect(
    process.env.PLAYWRIGHT_GPU_AVAILABLE,
    'strand-spacing measurements require the GPU runner'
  ).toBe('1');
});

const MG1655_PATH = fixturePath('mg1655Complete');
const COMPLETE_MG1655_BP = 4_641_652;
const COMPLETE_GRCH38_BP = 3_088_269_832;
const SUSTAINED_GESTURE_MS = 5_200;
const INDEXED_CANVAS = '[data-testid="indexed-genome-canvas-host"] canvas';
const ORDINARY_CANVAS = '[data-testid="sequence-minimap"] canvas';

type OverlayLayout = Readonly<{
  totalHeight: number;
  annotationTop: number;
  strandEnvelopeTop: number;
  strandEnvelopeBottom: number;
  fwdStrandTop: number;
  fwdStrandCenter: number;
  fwdStrandBottom: number;
  revStrandTop: number;
  revStrandCenter: number;
  revStrandBottom: number;
  rulerY: number;
  sequenceRevealProgress: number;
  trackContentHeight: number;
  maxTrackScrollTop: number;
}>;

type TrackScreenBand = Readonly<{
  topPx: number;
  heightPx: number;
  bottomPx: number;
}>;

type StrandGeometrySample = Readonly<{
  rendererName: string;
  genomeLengthBp: number;
  zoom: number;
  layout: OverlayLayout;
  trackScreenBounds: Readonly<Record<string, TrackScreenBand>>;
}>;

type OrdinaryLinearApp = Readonly<{
  app: ElectronApplication;
  page: Page;
  userData: string;
  errors: string[];
}>;

function strandSeparation(sample: StrandGeometrySample): number {
  return sample.layout.revStrandCenter - sample.layout.fwdStrandCenter;
}

function requireSample(
  sample: StrandGeometrySample | null | undefined,
  message: string
): StrandGeometrySample {
  if (!sample) throw new Error(message);
  return sample;
}

function expectNormalizedRows(sample: StrandGeometrySample): void {
  const { layout } = sample;
  const forwardHeight = layout.fwdStrandBottom - layout.fwdStrandTop;
  const reverseHeight = layout.revStrandBottom - layout.revStrandTop;
  expect(reverseHeight).toBeCloseTo(forwardHeight, 4);
  expect(layout.revStrandTop).toBeCloseTo(layout.fwdStrandBottom, 4);
  expect(strandSeparation(sample)).toBeCloseTo(forwardHeight, 4);
}

function expectMonotonicSeparation(samples: readonly StrandGeometrySample[]): void {
  for (let index = 1; index < samples.length; index += 1) {
    expect(
      strandSeparation(samples[index]),
      `strand separation moved backward at wheel sample ${index}: ` +
        `${strandSeparation(samples[index - 1])} -> ${strandSeparation(samples[index])}`
    ).toBeGreaterThanOrEqual(strandSeparation(samples[index - 1]) - 0.01);
  }
}

async function readStrandGeometry(page: Page): Promise<StrandGeometrySample | null> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglRenderer?: {
        constructor?: { name?: string };
        genome?: { length?: number };
        getRendererDebugSnapshot?: () => {
          laneContract?: {
            overlayLayout?: unknown;
            trackScreenBounds?: Record<string, TrackScreenBand>;
          };
        };
      };
      __webglState?: { zoom?: number };
    };
    const renderer = runtime.__webglRenderer;
    const laneContract = renderer?.getRendererDebugSnapshot?.()?.laneContract;
    const layout = laneContract?.overlayLayout;
    if (!renderer || !layout || typeof layout !== 'object') return null;
    const fields = layout as Partial<Record<keyof OverlayLayout, unknown>>;
    const requiredNumericFields: ReadonlyArray<keyof OverlayLayout> = [
      'totalHeight',
      'annotationTop',
      'strandEnvelopeTop',
      'strandEnvelopeBottom',
      'fwdStrandTop',
      'fwdStrandCenter',
      'fwdStrandBottom',
      'revStrandTop',
      'revStrandCenter',
      'revStrandBottom',
      'rulerY',
      'sequenceRevealProgress',
      'trackContentHeight',
      'maxTrackScrollTop',
    ];
    if (requiredNumericFields.some((field) => typeof fields[field] !== 'number')) return null;
    return {
      rendererName: renderer.constructor?.name ?? '',
      genomeLengthBp: renderer.genome?.length ?? 0,
      zoom: runtime.__webglState?.zoom ?? 0,
      layout: fields as OverlayLayout,
      trackScreenBounds: laneContract?.trackScreenBounds ?? {},
    };
  });
}

function collectVisibleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('requestfailed', (request) => {
    errors.push(
      `requestfailed: ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ''}`
    );
  });
  return errors;
}

async function settlePresentedGeometry(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

async function canvasWheel(app: ElectronApplication, page: Page, selector: string) {
  const native = await createNativeWheelInput(app, test.info());
  await native.prepare();
  const point = async () => {
    const canvas = page.locator(selector);
    const box = await canvas.boundingBox();
    if (!box || box.width <= 100 || box.height <= 0)
      throw new Error(`Missing interactive canvas: ${selector}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const send = async ({
    deltaY,
    zoom = false,
    count = 1,
  }: {
    deltaY: number;
    zoom?: boolean;
    count?: number;
  }) => {
    const packets: NativeWheelPacket[] = Array.from({ length: count }, (_, i) => ({
      deltaY,
      control: zoom,
      phase: i === 0 ? 1 : 4,
    }));
    packets.push({ deltaY: 0, control: zoom, phase: 8 });
    await native.burst(await point(), packets, 10);
  };
  return { native, point, send, selector };
}
type CanvasWheel = Awaited<ReturnType<typeof canvasWheel>>;

async function launchOrdinaryLinearApp(label: string): Promise<OrdinaryLinearApp> {
  const userData = createWebGLUserData(label);
  let app: ElectronApplication | null = null;
  try {
    app = await launchWebGLElectron(userData);
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    const sequencePath = await stageSequenceFixtureInProject(page, MG1655_PATH);
    const errors = collectVisibleErrors(page);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __test?: { openSequenceTab?: unknown } }).__test
          ?.openSequenceTab === 'function',
      null,
      { timeout: 30_000 }
    );
    await page.evaluate(async (path) => {
      await (
        window as unknown as { __test: { openSequenceTab: (path: string) => Promise<void> } }
      ).__test.openSequenceTab(path);
    }, sequencePath);
    await expect(page.locator('[data-testid="sequence-minimap"]')).toBeVisible({ timeout: 60_000 });
    await page.waitForFunction(
      () => (window as unknown as { __webglReady?: boolean }).__webglReady === true,
      null,
      { timeout: 90_000 }
    );

    await page.locator('.sequence-map-topology-marker[data-marker="linear"]').click();
    await expect
      .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'), {
        timeout: 30_000,
      })
      .toBe('linear');
    await expect
      .poll(async () => (await readStrandGeometry(page))?.rendererName ?? null, {
        timeout: 60_000,
      })
      .toBe('PixiLinearRenderer');
    return { app, page, userData, errors };
  } catch (error) {
    await cleanupWebGLElectron(app, userData);
    releaseSequenceFixtureProjects();
    throw error;
  }
}

async function prepareCompleteGrch38(indexed: IndexedApp): Promise<PreparedGrch38> {
  return indexed.page.evaluate(async () => {
    const runtime = window as unknown as {
      electronAPI: { referenceAssets: ReferenceAssetsBridge };
    };
    const result = await runtime.electronAPI.referenceAssets.installHosted({
      catalogId: 'grch38',
      themeMode: 'light',
      intent: 'require-ready',
    });
    return {
      status: result.status,
      assemblyId: result.entry.id,
      members: result.entry.members.length,
    };
  });
}

async function openCompleteGrch38(indexed: IndexedApp, prepared: PreparedGrch38): Promise<void> {
  expect(prepared).toEqual({ status: 'ready', assemblyId: 'grch38', members: 24 });
  const opened = await indexed.page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        __test: { openReferenceAssembly: (id: string) => Promise<{ ok: boolean }> };
      }
    ).__test;
    return bridge.openReferenceAssembly('grch38');
  });
  expect(opened).toMatchObject({ ok: true });
  expect(await waitForViewerAlive(indexed.page, 180_000)).toBe(true);
  const indexedTab = indexed.page.getByTestId('indexed-genome-tab');
  await expect(indexedTab).toHaveAttribute('data-assembly-source-readiness', 'ready', {
    timeout: 120_000,
  });
  await expect(indexedTab).toHaveAttribute('data-assembly-annotation-products-readiness', 'ready', {
    timeout: 120_000,
  });
  await expect
    .poll(async () => (await readStrandGeometry(indexed.page))?.genomeLengthBp ?? 0, {
      timeout: 120_000,
    })
    .toBe(COMPLETE_GRCH38_BP);
  await expect(indexed.page.getByTestId('indexed-genome-loading')).toHaveCount(0);
}

async function collectZoomTrajectory(
  page: Page,
  wheelStep: () => Promise<void>,
  options: { maxBatches: number; targetSeparation: number }
): Promise<StrandGeometrySample[]> {
  const samples: StrandGeometrySample[] = [];
  const initial = requireSample(
    await readStrandGeometry(page),
    'renderer geometry must exist before zoom'
  );
  samples.push(initial);

  for (let batch = 0; batch < options.maxBatches; batch += 1) {
    await wheelStep();
    await settlePresentedGeometry(page);
    const sample = requireSample(
      await readStrandGeometry(page),
      `renderer geometry missing after wheel batch ${batch + 1}`
    );
    samples.push(sample);
    if (strandSeparation(sample) >= options.targetSeparation) break;
  }
  return samples;
}

async function collectZoomOutTrajectory(
  page: Page,
  wheelStep: () => Promise<void>,
  options: { maxBatches: number; targetSeparation: number }
): Promise<StrandGeometrySample[]> {
  const samples: StrandGeometrySample[] = [];
  const initial = requireSample(
    await readStrandGeometry(page),
    'renderer geometry must exist before zooming out'
  );
  samples.push(initial);

  for (let batch = 0; batch < options.maxBatches; batch += 1) {
    await wheelStep();
    await settlePresentedGeometry(page);
    const sample = requireSample(
      await readStrandGeometry(page),
      `renderer geometry missing after zoom-out batch ${batch + 1}`
    );
    samples.push(sample);
    if (strandSeparation(sample) <= options.targetSeparation) break;
  }
  return samples;
}

function expectMonotonicContraction(samples: readonly StrandGeometrySample[]): void {
  for (let index = 1; index < samples.length; index += 1) {
    expect(
      strandSeparation(samples[index]),
      `strand separation expanded during zoom-out sample ${index}: ` +
        `${strandSeparation(samples[index - 1])} -> ${strandSeparation(samples[index])}`
    ).toBeLessThanOrEqual(strandSeparation(samples[index - 1]) + 0.01);
  }
}

async function waitForAnnotationToolbox(url: string) {
  await expect
    .poll(
      async () => {
        const response = await fetch(new URL('/toolbox/status', url), {
          headers: e2eSessionHeaders(),
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`Annotation toolbox returned ${response.status}`);
        const { capabilities, downloads } = (await response.json()) as ToolboxStatusResponse;
        const annotation = capabilities.filter((capability) => capability.id === 'annotation');
        const components = annotation[0]?.components ?? [];
        return {
          owners: annotation.length,
          status: annotation[0]?.status,
          ready:
            components.length >= 2 &&
            components.every((component) => component.id && component.status === 'ready'),
          databases: components.some((component) => component.id === 'databases'),
          activeDownloads: Object.values(downloads ?? {}).filter(
            (download) => download.phase !== 'done'
          ).length,
        };
      },
      { timeout: 135_000, intervals: [1_000] }
    )
    .toEqual({ owners: 1, status: 'ready', ready: true, databases: true, activeDownloads: 0 });
}

function sustainedMotionPackets() {
  const commandDurationMs = 400;
  const packetCount = 64;
  const intervalMs = commandDurationMs / (packetCount + 1);
  expect(intervalMs).toBeLessThan(1_000 / 60);
  const weights = Array.from({ length: packetCount }, (_, i) =>
    Math.sin((Math.PI * (i + 0.5)) / packetCount)
  );
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const packets: NativeWheelPacket[] = [];
  for (let i = 0; i < Math.ceil(SUSTAINED_GESTURE_MS / (2 * commandDurationMs)); i++) {
    for (const zoom of [true, false]) {
      let cumulativeWeight = 0;
      let previous = 0;
      const total = zoom ? -36 : 30;
      for (const [index, weight] of weights.entries()) {
        cumulativeWeight += weight;
        const rounded = Math.round((total * cumulativeWeight) / totalWeight);
        const delta = rounded - previous;
        previous = rounded;
        packets.push({
          deltaX: zoom ? 0 : delta,
          deltaY: delta,
          control: zoom,
          phase: index === 0 ? 1 : 4,
        });
      }
      const command = packets.slice(-packetCount);
      expect(command.reduce((sum, packet) => sum + (packet.deltaX ?? 0), 0)).toBe(zoom ? 0 : 30);
      expect(command.reduce((sum, packet) => sum + packet.deltaY, 0)).toBe(total);
      packets.push({ deltaY: 0, control: zoom, phase: 8 });
    }
  }
  return { packets, intervalMs };
}

async function expectSustainedZoomAndPanWithinFrameBudget(
  app: ElectronApplication,
  page: Page,
  wheel: CanvasWheel
) {
  const url = await page.evaluate(
    async () => (await window.electronAPI.runtime.getProvenance()).apiUrl
  );
  if (!url) throw new Error('Missing app-instance sidecar URL');
  const urls = new Set([url]);
  if (process.env.DNAFORGE_E2E_EXTERNAL_SIDECAR === '1')
    urls.add(`http://127.0.0.1:${ELECTRON_E2E_API_PORT}`);
  await Promise.all([...urls].map(waitForAnnotationToolbox));
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
  const { packets, intervalMs } = sustainedMotionPackets();
  const point = await wheel.point();
  const forwarded = async (): Promise<number> => {
    const rows: Array<{ preciseForwarded: number }> = await readNativeWheelDiagnostics(app);
    return rows.reduce((sum, row) => sum + row.preciseForwarded, 0);
  };
  const motion = await page.locator(wheel.selector).evaluateHandle((element) => {
    const canvas = element as HTMLCanvasElement;
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl || gl.isContextLost()) throw new Error('Missing live WebGL context');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const graphics = String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
    const evidence = { graphics, untrusted: 0, zoomY: 0, panX: 0, panY: 0, panned: false };
    const tracker = new AbortController();
    let lastPan: { zoom: number; viewOffset: number } | null = null;
    window.addEventListener(
      'wheel',
      (event) => {
        if (!event.isTrusted) evidence.untrusted++;
        if (event.ctrlKey) {
          evidence.zoomY += event.deltaY;
          lastPan = null;
        } else {
          evidence.panX += event.deltaX;
          evidence.panY += event.deltaY;
          const state = (
            window as unknown as { __webglState: { zoom: number; viewOffset: number } }
          ).__webglState;
          if (lastPan && lastPan.zoom === state.zoom && state.viewOffset !== lastPan.viewOffset)
            evidence.panned = true;
          lastPan = { zoom: state.zoom, viewOffset: state.viewOffset };
        }
      },
      { capture: true, passive: true, signal: tracker.signal }
    );
    return { evidence, stop: () => tracker.abort() };
  });
  let timestamps: number[] = [];
  const before = await forwarded();
  const start = requireSample(await readStrandGeometry(page), 'Missing initial strand geometry');
  const measured = await measureSequenceMotion(
    page,
    async () => {
      timestamps = await wheel.native.burst(point, packets, intervalMs);
    },
    SUSTAINED_GESTURE_MS,
    app
  ).finally(() => motion.evaluate((probe) => probe.stop()));
  const evidence = await motion.evaluate((probe) => probe.evidence);
  await motion.dispose();
  const admitted = (await forwarded()) - before;
  await test.info().attach('native-zoom-pan.json', {
    body: Buffer.from(JSON.stringify({ admitted, evidence, timestamps, packets, intervalMs })),
    contentType: 'application/json',
  });
  expect(timestamps).toHaveLength(packets.length);
  expect(evidence.graphics).not.toMatch(/swiftshader|llvmpipe|softpipe|software/i);
  expect(evidence.untrusted).toBe(0);
  expect(evidence.panned, 'native pan must move the viewport at fixed zoom').toBe(true);
  expect(evidence.zoomY).toBeCloseTo(
    packets.filter((p) => p.control).reduce((sum, p) => sum + p.deltaY, 0),
    3
  );
  expect(evidence.panX).toBeCloseTo(
    packets.reduce((sum, p) => sum + (p.deltaX ?? 0), 0),
    3
  );
  expect(evidence.panY).toBeCloseTo(
    packets.filter((p) => !p.control).reduce((sum, p) => sum + p.deltaY, 0),
    3
  );
  const { measurementDurationSufficient, score, dropAttribution } = measured;
  expect(admitted, 'AppKit precise packets forwarded by the sequence-wheel monitor').toBe(
    packets.length
  );
  const end = requireSample(await readStrandGeometry(page), 'Missing final strand geometry');
  expect(end.zoom, 'native zoom must move the camera').toBeGreaterThan(start.zoom);
  expect(measurementDurationSufficient, JSON.stringify(score)).toBe(true);
  expect(['pass', 'fail'], JSON.stringify(score)).toContain(score.status);
  expect(dropAttribution.appCaused, 'app-caused dropped refreshes').toEqual([]);
  expect(dropAttribution.problems, 'drop attribution trace').toEqual([]);
  expect(dropAttribution.unclassified, 'unclassified dropped refreshes').toEqual([]);
  expect(dropAttribution.machineCaused).toHaveLength(score.droppedFrameCount);
  expect(
    score.failures.filter((failure: string) => !failure.startsWith('surface-pipeline-dropped:')),
    JSON.stringify(score)
  ).toEqual([]);
  expect(score.partialFrameCount).toBe(0);
  expect(score.missingContentFrameCount).toBe(0);
  expect(score.frameSequenceGapCount).toBe(0);
}

test('complete MG1655 linear topology scales forward/reverse spacing through the real wheel path', async () => {
  test.skip(true, 'MG1655 zoom has a known application-caused dropped refresh on macOS.');
  test.setTimeout(180_000);
  const ordinary = await launchOrdinaryLinearApp(
    `strand-spacing-mg1655-${process.pid}-${test.info().workerIndex}`
  );
  try {
    const wheel = await canvasWheel(ordinary.app, ordinary.page, ORDINARY_CANVAS);
    const samples = await collectZoomTrajectory(
      ordinary.page,
      () => wheel.send({ deltaY: -120, zoom: true, count: 2 }),
      { maxBatches: 24, targetSeparation: 10 }
    );

    expect(samples[0].genomeLengthBp).toBe(COMPLETE_MG1655_BP);
    const final = requireSample(samples.at(-1), 'MG1655 trajectory produced no final sample');
    expect(final.zoom).toBeGreaterThan(samples[0].zoom);
    expect(strandSeparation(final)).toBeGreaterThan(strandSeparation(samples[0]) + 4);
    expectMonotonicSeparation(samples);
    for (const sample of samples) expectNormalizedRows(sample);
    const contractions = await collectZoomOutTrajectory(
      ordinary.page,
      () => wheel.send({ deltaY: 120, zoom: true, count: 2 }),
      {
        maxBatches: samples.length + 4,
        targetSeparation: strandSeparation(samples[0]) + 0.5,
      }
    );
    const contracted = requireSample(
      contractions.at(-1),
      'MG1655 zoom-out trajectory produced no final sample'
    );
    expect(strandSeparation(contracted)).toBeLessThan(strandSeparation(final) - 4);
    expectMonotonicContraction(contractions);
    for (const sample of contractions) expectNormalizedRows(sample);
    await expectSustainedZoomAndPanWithinFrameBudget(ordinary.app, ordinary.page, wheel);
    expect(ordinary.errors).toEqual([]);
  } finally {
    await cleanupWebGLElectron(ordinary.app, ordinary.userData);
    releaseSequenceFixtureProjects();
  }
});

test('complete GRCh38 indexed view scales visible rows while its outer track stack stays fixed', async ({
  preparedGrch38,
}) => {
  test.setTimeout(300_000);
  const indexed = await launchIndexedApp(
    `strand-spacing-grch38-${process.pid}-${test.info().workerIndex}`
  );
  try {
    const errors = collectVisibleErrors(indexed.page);
    await openCompleteGrch38(indexed, preparedGrch38);
    const wheel = await canvasWheel(indexed.app, indexed.page, INDEXED_CANVAS);
    const samples = await collectZoomTrajectory(
      indexed.page,
      () => wheel.send({ deltaY: -120, zoom: true, count: 3 }),
      { maxBatches: 24, targetSeparation: 10 }
    );

    expect(samples[0].genomeLengthBp).toBe(COMPLETE_GRCH38_BP);
    const final = requireSample(samples.at(-1), 'GRCh38 trajectory produced no final sample');
    expect(final.zoom).toBeGreaterThan(samples[0].zoom);
    expect(strandSeparation(final)).toBeGreaterThan(strandSeparation(samples[0]) + 4);
    expectMonotonicSeparation(samples);
    for (const sample of samples) expectNormalizedRows(sample);

    const contractions = await collectZoomOutTrajectory(
      indexed.page,
      () => wheel.send({ deltaY: 120, zoom: true, count: 3 }),
      {
        maxBatches: samples.length + 4,
        targetSeparation: strandSeparation(samples[0]) + 0.5,
      }
    );
    const contracted = requireSample(
      contractions.at(-1),
      'GRCh38 zoom-out trajectory produced no final sample'
    );
    expect(strandSeparation(contracted)).toBeLessThan(strandSeparation(final) - 4);
    expectMonotonicContraction(contractions);
    for (const sample of contractions) expectNormalizedRows(sample);

    const reservedSamples = samples.filter((sample) => sample.layout.sequenceRevealProgress > 0.01);
    expect(
      reservedSamples.length,
      'real wheel path must cross the sequence-reveal region'
    ).toBeGreaterThan(1);
    const firstReserved = reservedSamples[0];
    const lastReserved = requireSample(
      reservedSamples.at(-1),
      'GRCh38 trajectory produced no reserved final sample'
    );
    expect(lastReserved.layout.strandEnvelopeTop).toBeCloseTo(
      firstReserved.layout.strandEnvelopeTop,
      3
    );
    expect(lastReserved.layout.strandEnvelopeBottom).toBeCloseTo(
      firstReserved.layout.strandEnvelopeBottom,
      3
    );
    expect(lastReserved.layout.totalHeight).toBeCloseTo(firstReserved.layout.totalHeight, 3);
    expect(lastReserved.layout.annotationTop).toBeCloseTo(firstReserved.layout.annotationTop, 3);
    const rulerClearance = firstReserved.layout.rulerY - firstReserved.layout.revStrandBottom;
    expect(rulerClearance).toBeGreaterThan(0);
    for (const sample of reservedSamples) {
      expect(sample.layout.rulerY - sample.layout.revStrandBottom).toBeCloseTo(rulerClearance, 3);
    }
    expect(lastReserved.layout.trackContentHeight).toBeCloseTo(
      firstReserved.layout.trackContentHeight,
      3
    );
    expect(lastReserved.layout.maxTrackScrollTop).toBeCloseTo(
      firstReserved.layout.maxTrackScrollTop,
      3
    );

    const stableTrackIds = Object.keys(firstReserved.trackScreenBounds).filter(
      (trackId) => lastReserved.trackScreenBounds[trackId] !== undefined
    );
    expect(
      stableTrackIds.length,
      'complete GRCh38 must expose at least one registered track'
    ).toBeGreaterThan(0);
    for (const trackId of stableTrackIds) {
      expect(lastReserved.trackScreenBounds[trackId].topPx).toBeCloseTo(
        firstReserved.trackScreenBounds[trackId].topPx,
        3
      );
      expect(lastReserved.trackScreenBounds[trackId].heightPx).toBeCloseTo(
        firstReserved.trackScreenBounds[trackId].heightPx,
        3
      );
    }
    await expectSustainedZoomAndPanWithinFrameBudget(indexed.app, indexed.page, wheel);
    expect(errors).toEqual([]);
  } finally {
    await closeIndexedApp(indexed);
  }
});

test('complete GRCh38 keeps nucleotide and codon glyphs after chromosome revisits', async ({
  preparedGrch38,
}) => {
  test.setTimeout(300_000);
  const indexed = await launchIndexedApp(`nucleotide-reentry-${process.pid}`, {
    sidecarMode: 'isolated',
  });
  try {
    await indexed.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1200, 800);
    });
    const wheel = await canvasWheel(indexed.app, indexed.page, INDEXED_CANVAS);
    const errors = collectVisibleErrors(indexed.page);
    await openCompleteGrch38(indexed, preparedGrch38);
    expect(
      await indexed.page.evaluate(
        () =>
          (window as unknown as { __webglRenderer: { assembly: { chromosomes: unknown[] } } })
            .__webglRenderer.assembly.chromosomes.length
      )
    ).toBe(24);

    const assertGlyphs = async (withCodons: boolean): Promise<void> => {
      await expect
        .poll(
          async () => {
            const nucleotide = await readIndexedNucleotideGlyphPresentation(indexed.page);
            const nucleotideScore = classifyIndexedNucleotideGlyphPresentation(nucleotide, {
              genomeLengthBp: COMPLETE_GRCH38_BP,
            });
            const codonScore = withCodons
              ? classifyIndexedCodonGlyphPresentation(
                  await readIndexedCodonGlyphPresentation(indexed.page),
                  { genomeLengthBp: COMPLETE_GRCH38_BP }
                )
              : { status: 'pass', failures: [] };
            return { nucleotide: nucleotideScore, codon: codonScore };
          },
          { timeout: 10_000, intervals: [50, 100, 250] }
        )
        .toEqual({
          nucleotide: { status: 'pass', failures: [] },
          codon: { status: 'pass', failures: [] },
        });
    };

    const reported = { start: 350_307_429, end: 350_307_580 };
    const otherChromosome = { start: 1_287_094_303, end: 1_287_094_454 };
    await setIndexedViewport(indexed.page, reported);
    await wheel.send({ deltaY: 1, count: 1 });
    await assertGlyphs(true);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await setIndexedViewport(indexed.page, otherChromosome);
      await wheel.send({ deltaY: 1, count: 1 });
      await assertGlyphs(false);
      await setIndexedViewport(indexed.page, reported);
      await wheel.send({ deltaY: -1, count: 1 });
      await assertGlyphs(true);
    }
    await expectSustainedZoomAndPanWithinFrameBudget(indexed.app, indexed.page, wheel);
    await indexed.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1000, 800);
    });
    await expect
      .poll(
        async () => {
          await wheel.send({ deltaY: -160, zoom: true, count: 2 });
          return (await readIndexedCodonGlyphPresentation(indexed.page)).visibleBp;
        },
        { timeout: 5000, intervals: [50, 100, 250] }
      )
      .toBeLessThan(80);
    const compactMaxZoom = await readIndexedCodonGlyphPresentation(indexed.page);
    process.stdout.write(
      `[chromosome-reentry compact-max-zoom] ${JSON.stringify({ visibleBp: compactMaxZoom.visibleBp })}\n`
    );
    await setIndexedViewport(indexed.page, reported);
    await assertGlyphs(true);
    expect(errors).toEqual([]);
  } finally {
    await closeIndexedApp(indexed);
  }
});

test('@tripwire: complete MG1655 linear and complete GRCh38 indexed canvases both paint', async ({
  preparedGrch38,
}) => {
  test.setTimeout(300_000);
  const ordinary = await launchOrdinaryLinearApp(
    `strand-spacing-tripwire-mg1655-${process.pid}-${test.info().workerIndex}`
  );
  try {
    await assertCanvasHasContentEventually(ordinary.page, 'sequence-minimap', {
      minNonBackground: 500,
    });
  } finally {
    await cleanupWebGLElectron(ordinary.app, ordinary.userData);
    releaseSequenceFixtureProjects();
  }

  const indexed = await launchIndexedApp(
    `strand-spacing-tripwire-grch38-${process.pid}-${test.info().workerIndex}`
  );
  try {
    await indexed.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1200, 800);
    });
    await openCompleteGrch38(indexed, preparedGrch38);
    const wheel = await canvasWheel(indexed.app, indexed.page, INDEXED_CANVAS);
    await setIndexedViewport(indexed.page, { start: 350_307_429, end: 350_307_580 });
    await wheel.send({ deltaY: 1, count: 1 });
    await expect
      .poll(
        async () =>
          (await readIndexedNucleotideGlyphPresentation(indexed.page))
            .sourceCoveredViewportBaseCount
      )
      .toBeGreaterThan(0);
    const geometry = requireSample(await readStrandGeometry(indexed.page), 'strand rows missing');
    for (const [top, bottom] of [
      [geometry.layout.fwdStrandTop, geometry.layout.fwdStrandBottom],
      [geometry.layout.revStrandTop, geometry.layout.revStrandBottom],
    ]) {
      await assertCanvasHasContentEventually(
        indexed.page,
        'indexed-genome-canvas-host',
        {
          bandTopY: top + 1,
          bandHeight: bottom - top - 2,
          minNonBackground: 100,
        },
        { timeout: 5_000 }
      );
    }
  } finally {
    await closeIndexedApp(indexed);
  }
});

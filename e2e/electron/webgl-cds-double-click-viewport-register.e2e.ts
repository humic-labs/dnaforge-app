// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  createFixtureSequenceProject,
  fixtureSequenceDocumentId,
  fixtureSequenceProjectPath,
  mountFixtureSequenceProject,
} from './helpers/fixture-sequence-project';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';

const test = base.extend<{
  sequenceProject: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  sequenceProject: async ({}, use) => {
    const project = createFixtureSequenceProject('webgl-cds-register', [MG1655_PATH]);
    try {
      await use(project);
    } finally {
      project.cleanup();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-cds-register-${process.pid}-${testInfo.workerIndex}`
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
  page: async ({ electronApp, sequenceProject }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await mountFixtureSequenceProject(page, sequenceProject.dir);
    await use(page);
  },
});

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');
const SEQUENCE_VIEW_MEMORY_PREFIX = 'waypoint:sequence-view-state:';
const CDS_MEASUREMENT_COUNT = 12;
const CDS_CANDIDATE_COUNT = 48;
const WEBGL_CLICK_ZOOM = 120;
const REGISTER_TOLERANCE_BP = 150;
const REGISTER_TOLERANCE_FRACTION = 0.2;

interface CdsTarget {
  id: number;
  name: string;
  start: number;
  end: number;
  endInclusive: number;
  center: number;
  length: number;
  direction: string;
  cdsLane: number;
  ordinal: number;
  totalCdsCount: number;
}

interface ClickTarget {
  featureId: number;
  localX: number;
  localY: number;
  clientX: number;
  clientY: number;
  clickBp: number;
  zoom: number;
  viewOffset: number;
  performanceMode: string | null;
  candidateSource: string;
}

interface ViewportMeasurement {
  phase: string;
  index: number;
  target: CdsTarget;
  click: ClickTarget;
  highlightRange: [number, number] | null;
  highlightMatchesTarget: boolean;
  selectedIds: number[];
  viewportRange: { start: number; end: number; wraps?: boolean } | null;
  webglViewportRange: [number, number] | null;
  viewportCenter0: number | null;
  viewportCenterBio: number | null;
  viewportSpanBp: number | null;
  anchor: {
    scrollTop: number | null;
    topBp: number | null;
    centerBp: number | null;
    height: number | null;
    virtualRowCount: number | null;
  } | null;
  scroll: {
    scrollTop: number | null;
    scrollHeight: number | null;
    clientHeight: number | null;
  };
  sequenceNavigation: {
    position: number;
    mode: string;
    usedImperative2d: boolean;
    hadSequenceViewerRef: boolean;
    continuousCircular: boolean;
  } | null;
  clickedBpOffsetFromViewportCenterBp: number | null;
  annotationStartOffsetFromViewportCenterBp: number | null;
  annotationCenterOffsetFromViewportCenterBp: number | null;
  normalizedClickedRegisterOffset: number | null;
  normalizedAnnotationCenterRegisterOffset: number | null;
  viewportContainsClickedBp: boolean | null;
  viewportContainsAnnotationCenter: boolean | null;
  previousViewportCenter0: number | null;
  viewportCenterDeltaFromPreviousBp: number | null;
}

interface SkippedTarget {
  phase: string;
  candidateIndex: number;
  target: CdsTarget;
  error: string;
}

async function openMG1655(page: Page, project: TestWorkspace): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  const projectPath = fixtureSequenceProjectPath(project.dir, MG1655_PATH);
  const documentId = await fixtureSequenceDocumentId(
    page,
    sequenceFixtureCatalogPath(project.dir, projectPath)
  );
  await page.evaluate(
    ({ prefix, documentId }) => {
      const w = window as unknown as DesktopTestWindow;
      w.__webglExposeForTests = true;
      w.__skipWelcome = true;
      localStorage.setItem(
        prefix + documentId,
        JSON.stringify({
          surfaces: { webgl: true },
          webglPerformancePreference: 'quality',
          scrollSynced: true,
        })
      );
    },
    { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, documentId }
  );

  const openedTabId = await page.evaluate(
    async (path) => (window as unknown as DesktopTestWindow).__test.openSequenceTab(path),
    projectPath
  );
  expect(openedTabId).toBeTruthy();
  expect(
    await page.evaluate(
      (tabId) =>
        (
          Object.values(
            (window as unknown as DesktopTestWindow).__canvasStore.getState().panels
          ) as Array<{ tabs: Array<{ id: string; entityId: string }> }>
        )
          .flatMap((panel) => panel.tabs)
          .find((tab) => tab.id === tabId)?.entityId,
      openedTabId
    ),
    'the preset view memory must belong to the opened sequence document'
  ).toBe(documentId);

  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    page.locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas').first()
  ).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
  await page.waitForFunction(
    () =>
      (
        window as unknown as DesktopTestWindow
      ).__test?.workspaceViewer?.isInitialViewportRestoreComplete?.() === true,
    null,
    { timeout: 30_000 }
  );
}

async function chooseCdsTargets(page: Page, count: number): Promise<CdsTarget[]> {
  const result = await page.evaluate((sampleCount) => {
    const w = window as unknown as DesktopTestWindow;
    const genome = w.__webglGenome;
    if (!genome?.features?.length || !genome.length) {
      throw new Error('WebGL genome was not ready');
    }
    const normalize = (bp: number) => ((bp % genome.length) + genome.length) % genome.length;
    const cds = genome.features
      .filter((feature: any) => {
        const length =
          feature.end > feature.start
            ? feature.end - feature.start
            : genome.length - feature.start + feature.end;
        const cdsLane = feature.cdsLane ?? feature.lane ?? 0;
        return (
          feature.type === 'CDS' &&
          Number.isFinite(feature.id) &&
          Number.isFinite(feature.start) &&
          Number.isFinite(feature.end) &&
          Number.isFinite(cdsLane) &&
          cdsLane <= 3 &&
          length >= 300 &&
          length <= 4_000
        );
      })
      .sort((a: any, b: any) => a.start - b.start);
    if (cds.length < sampleCount) {
      throw new Error(`Need at least ${sampleCount} CDS features; found ${cds.length}`);
    }

    const targets: CdsTarget[] = [];
    const step = cds.length / sampleCount;
    for (let i = 0; i < sampleCount; i++) {
      const ordinal = Math.min(cds.length - 1, Math.floor(i * step + step / 2));
      const feature = cds[ordinal];
      const length =
        feature.end > feature.start
          ? feature.end - feature.start
          : genome.length - feature.start + feature.end;
      targets.push({
        id: feature.id,
        name: feature.displayName ?? feature.name ?? `CDS ${feature.id}`,
        start: feature.start,
        end: feature.end,
        endInclusive: normalize(feature.end - 1),
        center: normalize(feature.start + length / 2),
        length,
        direction: feature.direction ?? 'none',
        cdsLane: feature.cdsLane ?? feature.lane ?? 0,
        ordinal,
        totalCdsCount: cds.length,
      });
    }
    return targets;
  }, count);

  expect(result, `expected ${count} spread CDS targets`).toHaveLength(count);
  return result;
}

async function locateFeatureClickTarget(page: Page, target: CdsTarget): Promise<ClickTarget> {
  const found = await page.evaluate(
    async ({ target: t, zoom }) => {
      const w = window as unknown as DesktopTestWindow;
      const renderer = w.__webglRenderer;
      const state = w.__webglState;
      const genome = w.__webglGenome;
      const canvas = document.querySelector(
        '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
      ) as HTMLCanvasElement | null;
      if (!renderer || !state || !genome || !canvas) {
        return { ok: false, error: 'WebGL renderer/state/genome/canvas not ready' };
      }

      const waitFrame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const waitFrames = async (n: number) => {
        for (let i = 0; i < n; i++) await waitFrame();
      };
      const renderNow = async () => {
        renderer.render?.(state);
        renderer.app?.render?.();
        await waitFrames(2);
      };
      const rect = () => canvas.getBoundingClientRect();
      const toClient = (x: number, y: number) => {
        const r = rect();
        const scaleX = state.width > 0 ? r.width / state.width : 1;
        const scaleY = state.height > 0 ? r.height / state.height : 1;
        return {
          clientX: r.left + x * scaleX,
          clientY: r.top + y * scaleY,
        };
      };
      const hitAt = (x: number, y: number) => {
        const registry = renderer.getOverlayRegistry?.();
        const path = renderer.getCurrentPathMapper?.();
        if (!registry || !path) return null;
        const hit = registry.hitTestAll(x, y, path, state);
        if (hit?.kind === 'feature' && hit.payload?.id === t.id) return hit;
        return null;
      };
      const onTargetBody = (x: number, y: number) => {
        const bp = renderer.screenToBp(x, y, state);
        const p = ((Math.floor(bp) % genome.length) + genome.length) % genome.length;
        return t.endInclusive >= t.start
          ? p >= t.start && p <= t.endInclusive
          : p >= t.start || p <= t.endInclusive;
      };

      state.highlightRange = null;
      state.cursorPosition = null;
      state.selectedOrf = null;
      state.selectedIds?.clear?.();
      w.__webglSetZoom?.(zoom);
      if (typeof renderer.setViewCenterBp === 'function') {
        renderer.setViewCenterBp(t.center, state);
      } else {
        w.__webglSetViewOffset?.(t.center / genome.length);
      }
      await renderNow();

      const W = state.width;
      const H = state.height;
      const records = (renderer.annotationOverlay?.hitCache ?? [])
        .filter((record: any) => record.id === t.id)
        .sort((a: any, b: any) => {
          const areaA = Math.max(0, a.xMax - a.xMin) * Math.max(0, a.yMax - a.yMin);
          const areaB = Math.max(0, b.xMax - b.xMin) * Math.max(0, b.yMax - b.yMin);
          return areaB - areaA;
        });

      const candidates: Array<{ x: number; y: number; source: string }> = [];
      for (const record of records) {
        const xMin = Math.max(4, record.xMin);
        const xMax = Math.min(W - 4, record.xMax);
        const yMin = Math.max(4, record.yMin);
        const yMax = Math.min(H - 4, record.yMax);
        if (xMax <= xMin || yMax <= yMin) continue;
        candidates.push({
          x: (xMin + xMax) / 2,
          y: (yMin + yMax) / 2,
          source: 'hit-cache-center',
        });
        for (let y = yMin; y <= yMax; y += 3) {
          for (let x = xMin; x <= xMax; x += 3) {
            candidates.push({ x, y, source: 'hit-cache-grid' });
          }
        }
      }

      for (const candidate of candidates) {
        if (!hitAt(candidate.x, candidate.y) || !onTargetBody(candidate.x, candidate.y)) continue;
        const clickBp = renderer.screenToBp(candidate.x, candidate.y, state);
        const client = toClient(candidate.x, candidate.y);
        return {
          ok: true,
          featureId: t.id,
          localX: candidate.x,
          localY: candidate.y,
          clientX: client.clientX,
          clientY: client.clientY,
          clickBp,
          zoom: state.zoom,
          viewOffset: state.viewOffset,
          performanceMode: state.performanceMode ?? null,
          candidateSource: candidate.source,
        };
      }

      for (let y = 4; y <= H - 4; y += 4) {
        for (let x = 4; x <= W - 4; x += 4) {
          if (!hitAt(x, y) || !onTargetBody(x, y)) continue;
          const clickBp = renderer.screenToBp(x, y, state);
          const client = toClient(x, y);
          return {
            ok: true,
            featureId: t.id,
            localX: x,
            localY: y,
            clientX: client.clientX,
            clientY: client.clientY,
            clickBp,
            zoom: state.zoom,
            viewOffset: state.viewOffset,
            performanceMode: state.performanceMode ?? null,
            candidateSource: 'canvas-grid',
          };
        }
      }

      return {
        ok: false,
        error: `No clickable WebGL hit target found for ${t.name} (${t.id})`,
        diagnostics: {
          width: W,
          height: H,
          zoom: state.zoom,
          viewOffset: state.viewOffset,
          performanceMode: state.performanceMode ?? null,
          matchingHitRecords: records.length,
          totalHitRecords: renderer.annotationOverlay?.hitCache?.length ?? null,
          retainedMode: renderer.annotationOverlay?.getDebugSnapshot?.()?.lastRenderMode ?? null,
        },
      };
    },
    { target, zoom: WEBGL_CLICK_ZOOM }
  );

  if (!found.ok) {
    throw new Error(JSON.stringify(found, null, 2));
  }
  return found as ClickTarget;
}

async function doubleClickAndMeasure(
  page: Page,
  phase: string,
  index: number,
  target: CdsTarget,
  previousViewportCenter0: number | null
): Promise<ViewportMeasurement> {
  const click = await locateFeatureClickTarget(page, target);
  await page.mouse.dblclick(click.clientX, click.clientY);

  await page.waitForFunction(
    ({ start, endInclusive }) => {
      const range = (window as unknown as DesktopTestWindow).__webglState?.highlightRange;
      return Array.isArray(range) && range[0] === start && range[1] === endInclusive;
    },
    { start: target.start, endInclusive: target.endInclusive },
    { timeout: 8_000 }
  );
  await waitForViewportIdle(page);

  const raw = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const workspace = w.__test?.workspaceViewer;
    const anchor = w.__sequenceViewerDiagnostics?.viewportAnchor?.() ?? null;
    const scrollContainer = document.querySelector(
      '[data-testid="sequence-scroll-container"]'
    ) as HTMLElement | null;
    return {
      highlightRange: w.__webglState?.highlightRange ? [...w.__webglState.highlightRange] : null,
      selectedIds: Array.from(w.__webglState?.selectedIds ?? []),
      viewportRange: workspace?.getLastViewportRange?.() ?? null,
      webglViewportRange: w.__webglState?.viewportRange ? [...w.__webglState.viewportRange] : null,
      viewportCenterBio: workspace?.getLastViewportCenterBp?.() ?? null,
      anchor: anchor
        ? {
            scrollTop: anchor.scrollTop ?? null,
            topBp: anchor.topBp ?? null,
            centerBp: anchor.centerBp ?? null,
            height: anchor.height ?? null,
            virtualRowCount: anchor.virtualRowCount ?? null,
          }
        : null,
      scroll: {
        scrollTop: scrollContainer?.scrollTop ?? null,
        scrollHeight: scrollContainer?.scrollHeight ?? null,
        clientHeight: scrollContainer?.clientHeight ?? null,
      },
      sequenceNavigation: workspace?.getLastSequenceNavigation?.() ?? null,
    };
  });

  const genomeLength = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__webglGenome?.length ?? 0
  );
  const highlightRange = tupleOrNull(raw.highlightRange);
  const webglViewportRange = tupleOrNull(raw.webglViewportRange);
  const viewportRange = raw.viewportRange
    ? {
        start: raw.viewportRange.start,
        end: raw.viewportRange.end,
        ...(raw.viewportRange.wraps ? { wraps: true } : {}),
      }
    : webglViewportRange
      ? {
          start: webglViewportRange[0],
          end: webglViewportRange[1],
          ...(webglViewportRange[1] < webglViewportRange[0] ? { wraps: true } : {}),
        }
      : null;
  const viewportCenter0 =
    typeof raw.viewportCenterBio === 'number'
      ? normalizeBp(raw.viewportCenterBio - 1, genomeLength)
      : typeof raw.anchor?.centerBp === 'number'
        ? normalizeBp(raw.anchor.centerBp, genomeLength)
        : viewportRange
          ? rangeCenter(viewportRange.start, viewportRange.end, genomeLength)
          : null;
  const viewportSpanBp = viewportRange
    ? circularRangeLength(viewportRange.start, viewportRange.end, genomeLength)
    : null;
  const clickedBp0 = normalizeBp(Math.round(click.clickBp), genomeLength);
  const clickedOffset =
    viewportCenter0 == null ? null : signedBpOffset(viewportCenter0, clickedBp0, genomeLength);
  const startOffset =
    viewportCenter0 == null ? null : signedBpOffset(viewportCenter0, target.start, genomeLength);
  const centerOffset =
    viewportCenter0 == null
      ? null
      : signedBpOffset(viewportCenter0, Math.round(target.center), genomeLength);
  const previousDelta =
    viewportCenter0 == null || previousViewportCenter0 == null
      ? null
      : signedBpOffset(previousViewportCenter0, viewportCenter0, genomeLength);

  return {
    phase,
    index,
    target,
    click: { ...click, clickBp: clickedBp0 },
    highlightRange,
    highlightMatchesTarget:
      highlightRange?.[0] === target.start && highlightRange?.[1] === target.endInclusive,
    selectedIds: raw.selectedIds,
    viewportRange,
    webglViewportRange,
    viewportCenter0,
    viewportCenterBio: raw.viewportCenterBio,
    viewportSpanBp,
    anchor: raw.anchor,
    scroll: raw.scroll,
    sequenceNavigation: raw.sequenceNavigation,
    clickedBpOffsetFromViewportCenterBp: clickedOffset,
    annotationStartOffsetFromViewportCenterBp: startOffset,
    annotationCenterOffsetFromViewportCenterBp: centerOffset,
    normalizedClickedRegisterOffset:
      clickedOffset == null || viewportSpanBp == null
        ? null
        : Math.abs(clickedOffset) / Math.max(1, viewportSpanBp),
    normalizedAnnotationCenterRegisterOffset:
      centerOffset == null || viewportSpanBp == null
        ? null
        : Math.abs(centerOffset) / Math.max(1, viewportSpanBp),
    viewportContainsClickedBp: viewportRange
      ? rangeContainsBp(viewportRange.start, viewportRange.end, clickedBp0, genomeLength)
      : null,
    viewportContainsAnnotationCenter: viewportRange
      ? rangeContainsBp(
          viewportRange.start,
          viewportRange.end,
          Math.round(target.center),
          genomeLength
        )
      : null,
    previousViewportCenter0,
    viewportCenterDeltaFromPreviousBp: previousDelta,
  };
}

async function collectMeasurements(
  page: Page,
  phase: string,
  candidates: CdsTarget[],
  desiredCount: number
): Promise<{ measurements: ViewportMeasurement[]; skipped: SkippedTarget[] }> {
  const measurements: ViewportMeasurement[] = [];
  const skipped: SkippedTarget[] = [];
  let previousCenter: number | null = null;

  for (let i = 0; i < candidates.length && measurements.length < desiredCount; i++) {
    try {
      const measurement = await doubleClickAndMeasure(
        page,
        phase,
        measurements.length,
        candidates[i],
        previousCenter
      );
      measurements.push(measurement);
      previousCenter = measurement.viewportCenter0;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('No clickable WebGL hit target found')) throw err;
      skipped.push({
        phase,
        candidateIndex: i,
        target: candidates[i],
        error: message,
      });
    }
  }

  return { measurements, skipped };
}

async function waitForViewportIdle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow;
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let lastKey: string | null = null;
    let stableTicks = 0;
    for (let i = 0; i < 50; i++) {
      const anchor = w.__sequenceViewerDiagnostics?.viewportAnchor?.() ?? null;
      const range = w.__test?.workspaceViewer?.getLastViewportRange?.() ?? null;
      const key = JSON.stringify({
        scrollTop: anchor?.scrollTop == null ? null : Math.round(anchor.scrollTop * 10) / 10,
        centerBp: anchor?.centerBp == null ? null : Math.round(anchor.centerBp),
        range,
      });
      if (key === lastKey) {
        stableTicks += 1;
      } else {
        stableTicks = 0;
        lastKey = key;
      }
      if (stableTicks >= 5) return;
      await wait(50);
    }
  });
}

function measurementFailures(
  measurement: ViewportMeasurement,
  options: { requireTransition?: boolean } = {}
): Array<Record<string, unknown>> {
  const tolerance = Math.max(
    REGISTER_TOLERANCE_BP,
    (measurement.viewportSpanBp ?? 0) * REGISTER_TOLERANCE_FRACTION
  );
  const reasons: string[] = [];
  const add = (reason: string) => {
    reasons.push(reason);
  };

  if (!measurement.highlightMatchesTarget) add('highlight range did not match CDS range');
  if (measurement.sequenceNavigation?.usedImperative2d !== true) {
    add('double-click did not use active 2D imperative navigation');
  }
  if (measurement.sequenceNavigation?.continuousCircular === true) {
    add('double-click incorrectly used continuous circular camera mapping');
  }
  if (measurement.viewportRange == null) add('2D viewport range was not reported');
  if (measurement.viewportCenter0 == null) add('2D viewport center was not reported');
  if (measurement.viewportContainsClickedBp !== true)
    add('2D viewport does not contain clicked bp');
  if (measurement.viewportContainsAnnotationCenter !== true) {
    add('2D viewport does not contain annotation center');
  }
  if (Math.abs(measurement.clickedBpOffsetFromViewportCenterBp ?? Infinity) > tolerance) {
    add('clicked bp is outside viewport register tolerance');
  }
  if (Math.abs(measurement.annotationCenterOffsetFromViewportCenterBp ?? Infinity) > tolerance) {
    add('annotation center is outside viewport register tolerance');
  }
  if (
    options.requireTransition &&
    measurement.previousViewportCenter0 != null &&
    Math.abs(measurement.viewportCenterDeltaFromPreviousBp ?? 0) <= 1_000
  ) {
    add('viewport center did not move after a distant CDS jump');
  }
  if (reasons.length === 0) return [];
  return [
    {
      reasons,
      phase: measurement.phase,
      index: measurement.index,
      target: {
        id: measurement.target.id,
        name: measurement.target.name,
        start: measurement.target.start,
        endInclusive: measurement.target.endInclusive,
        center: Math.round(measurement.target.center),
        length: measurement.target.length,
        cdsLane: measurement.target.cdsLane,
      },
      click: {
        bp: measurement.click.clickBp,
        localX: round1(measurement.click.localX),
        localY: round1(measurement.click.localY),
        source: measurement.click.candidateSource,
      },
      highlightRange: measurement.highlightRange,
      viewportRange: measurement.viewportRange,
      viewportCenter0: measurement.viewportCenter0,
      viewportSpanBp: measurement.viewportSpanBp,
      toleranceBp: tolerance,
      offsets: {
        clickedBp: measurement.clickedBpOffsetFromViewportCenterBp,
        annotationStart: measurement.annotationStartOffsetFromViewportCenterBp,
        annotationCenter: measurement.annotationCenterOffsetFromViewportCenterBp,
        normalizedClicked: measurement.normalizedClickedRegisterOffset,
        normalizedAnnotationCenter: measurement.normalizedAnnotationCenterRegisterOffset,
      },
      contains: {
        clickedBp: measurement.viewportContainsClickedBp,
        annotationCenter: measurement.viewportContainsAnnotationCenter,
      },
      transition: {
        previousViewportCenter0: measurement.previousViewportCenter0,
        viewportCenterDeltaFromPreviousBp: measurement.viewportCenterDeltaFromPreviousBp,
      },
      sequenceNavigation: measurement.sequenceNavigation,
    },
  ];
}

function assertMeasurementSet(
  measurements: ViewportMeasurement[],
  expectedCount: number,
  options: { requireTransition?: boolean } = {}
): void {
  expect(measurements, `expected ${expectedCount} CDS measurements`).toHaveLength(expectedCount);
  const failures = measurements.flatMap((measurement) => measurementFailures(measurement, options));
  expect(
    failures,
    `CDS viewport register failures across ${measurements.length} measured double-clicks`
  ).toEqual([]);
}

function normalizeBp(bp: number, length: number): number {
  if (!Number.isFinite(bp) || length <= 0) return bp;
  return ((Math.round(bp) % length) + length) % length;
}

function signedBpOffset(from: number, to: number, length: number): number {
  if (length <= 0) return to - from;
  let delta = normalizeBp(to, length) - normalizeBp(from, length);
  if (delta > length / 2) delta -= length;
  if (delta < -length / 2) delta += length;
  return delta;
}

function circularRangeLength(start: number, end: number, length: number): number {
  if (length <= 0) return Math.max(0, end - start + 1);
  const s = normalizeBp(start, length);
  const e = normalizeBp(end, length);
  return e >= s ? e - s + 1 : length - s + e + 1;
}

function rangeCenter(start: number, end: number, length: number): number {
  const span = circularRangeLength(start, end, length);
  return normalizeBp(start + Math.floor(span / 2), length);
}

function rangeContainsBp(start: number, end: number, bp: number, length: number): boolean {
  if (length <= 0) return bp >= start && bp <= end;
  const s = normalizeBp(start, length);
  const e = normalizeBp(end, length);
  const p = normalizeBp(bp, length);
  return e >= s ? p >= s && p <= e : p >= s || p <= e;
}

function tupleOrNull(value: unknown): [number, number] | null {
  return Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number'
    ? [value[0], value[1]]
    : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

async function attachMeasurements(
  testInfo: TestInfo,
  name: string,
  measurements: ViewportMeasurement[],
  skipped: SkippedTarget[] = []
): Promise<void> {
  if (measurements.length === 0 && skipped.length === 0) return;
  await testInfo.attach(name, {
    body: JSON.stringify(
      {
        fixture: MG1655_PATH,
        generatedAt: new Date().toISOString(),
        measuredCount: measurements.length,
        skippedCount: skipped.length,
        skipped,
        measurements,
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
}

test.describe('WebGL CDS double-click viewport register', () => {
  test('registers the 2D viewport to at least 12 different CDS double-clicks', async ({
    page,
    sequenceProject,
  }, testInfo) => {
    test.setTimeout(180_000);
    await openMG1655(page, sequenceProject);
    const targets = await chooseCdsTargets(page, CDS_CANDIDATE_COUNT);
    let measurements: ViewportMeasurement[] = [];
    let skipped: SkippedTarget[] = [];

    try {
      ({ measurements, skipped } = await collectMeasurements(
        page,
        'spread-cds-register',
        targets,
        CDS_MEASUREMENT_COUNT
      ));
    } finally {
      await attachMeasurements(
        testInfo,
        'spread-cds-register-measurements.json',
        measurements,
        skipped
      );
    }
    assertMeasurementSet(measurements, CDS_MEASUREMENT_COUNT);
  });

  test('does not leave a stale viewport when jumping between distant CDS annotations', async ({
    page,
    sequenceProject,
  }, testInfo) => {
    test.setTimeout(180_000);
    await openMG1655(page, sequenceProject);
    const targets = await chooseCdsTargets(page, CDS_CANDIDATE_COUNT);
    const jumpOrder: CdsTarget[] = [];
    const half = Math.floor(targets.length / 2);
    for (let i = 0; i < half; i++) {
      jumpOrder.push(targets[i]);
      if (targets[i + half]) jumpOrder.push(targets[i + half]);
    }
    let measurements: ViewportMeasurement[] = [];
    let skipped: SkippedTarget[] = [];

    try {
      ({ measurements, skipped } = await collectMeasurements(
        page,
        'alternating-distant-cds-register',
        jumpOrder,
        CDS_MEASUREMENT_COUNT
      ));
    } finally {
      await attachMeasurements(
        testInfo,
        'alternating-cds-register-measurements.json',
        measurements,
        skipped
      );
    }
    assertMeasurementSet(measurements, CDS_MEASUREMENT_COUNT, { requireTransition: true });
  });
});

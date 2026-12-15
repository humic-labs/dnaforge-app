// @electron-lane linux
import {
  test,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
  type Page,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { basename, isAbsolute, relative } from 'path';
import { waitForPaintFlush, waitForStable } from '../helpers/wait-for-settled';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';
import { mountedFixtureSequencePath } from './helpers/mounted-fixture-sequence';
import {
  formatWebglMapZoom,
  webglMapZoomToDisplaySliderPercent,
} from '../../apps/desktop/src/features/sequence/components/SequenceMapPaneControls';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function enterSplitView(page: Page): Promise<void> {
  const horizontal = page.locator('[data-testid="sequence-map-placement-horizontal"]');
  const vertical = page.locator('[data-testid="sequence-map-placement-vertical"]');
  const alreadySplit =
    (await horizontal.getAttribute('data-active')) === 'true' ||
    (await vertical.getAttribute('data-active')) === 'true';
  if (!alreadySplit) {
    await vertical.click();
  }
  await expect
    .poll(
      async () =>
        (await horizontal.getAttribute('data-active')) === 'true' ||
        (await vertical.getAttribute('data-active')) === 'true'
    )
    .toBe(true);
}

async function selectMapPlacement(
  page: Page,
  placement: 'left' | 'right' | 'top' | 'bottom'
): Promise<void> {
  const axis = placement === 'left' || placement === 'right' ? 'horizontal' : 'vertical';
  const button = page.locator(`[data-testid="sequence-map-placement-${axis}"]`);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const active = (await button.getAttribute('data-active')) === 'true';
    const icon = await button
      .locator('svg[data-sidebar-view-icon]')
      .getAttribute('data-sidebar-view-icon');
    if (active && icon === `placement-${placement}`) return;
    await button.click();
    await page
      .waitForFunction(
        ({
          axisName,
          prevActive,
          prevIcon,
        }: {
          axisName: string;
          prevActive: boolean;
          prevIcon: string | null;
        }) => {
          const el = document.querySelector(`[data-testid="sequence-map-placement-${axisName}"]`);
          if (!el) return false;
          const nextActive = el.getAttribute('data-active') === 'true';
          const nextIcon = el
            .querySelector('svg[data-sidebar-view-icon]')
            ?.getAttribute('data-sidebar-view-icon');
          return nextActive !== prevActive || nextIcon !== prevIcon;
        },
        { axisName: axis, prevActive: active, prevIcon: icon },
        { timeout: 2000 }
      )
      .catch(() => waitForPaintFlush(page, 2));
  }
  throw new Error(`could not drive split placement to ${placement}`);
}

const SEQUENCE_VIEW_MEMORY_PREFIX = 'waypoint:sequence-view-state:';
const MIN_WEBGL_MAP_ZOOM_FOR_TEST = 0.5;
const MAX_WEBGL_MAP_ZOOM_FOR_TEST = 5000;
const MIN_STADIUM_GEOMETRY_HEIGHT_FOR_TEST = 280;

interface WebglZoomBoundsForTest {
  min: number;
  max: number;
}

interface MapZoomSliderClickForTest {
  value: number;
  cssPixelStep: number;
}

interface LinearizedOriginSpanReport {
  rendererName: string | null;
  isArcMode: boolean | null;
  genomeLength: number;
  renderStartX: number;
  renderEndX: number;
  renderWidth: number;
  feature: { id: number; start: number; end: number; displayName: string | null } | null;
  records: Array<{ id: number; start: number; end: number; xMin: number; xMax: number }>;
}

function mapZoomSliderValue(
  zoom: number,
  bounds: WebglZoomBoundsForTest = {
    min: MIN_WEBGL_MAP_ZOOM_FOR_TEST,
    max: MAX_WEBGL_MAP_ZOOM_FOR_TEST,
  }
): number {
  const min = Math.max(0.01, bounds.min);
  const max = Math.max(min, bounds.max);
  const clamped = Math.max(min, Math.min(max, zoom));
  const logSpanFromMax = Math.log10(max / min);
  const ordersZoomedOutFromMax = Math.log10(max / clamped);
  return 1 - ordersZoomedOutFromMax / logSpanFromMax;
}

function mapZoomFromSliderValue(value: number, bounds: WebglZoomBoundsForTest): number {
  const min = Math.max(0.01, bounds.min);
  const max = Math.max(min, bounds.max);
  const normalized = Math.max(0, Math.min(1, value));
  const logSpanFromMax = Math.log10(max / min);
  const ordersZoomedOutFromMax = (1 - normalized) * logSpanFromMax;
  return max / Math.pow(10, ordersZoomedOutFromMax);
}

interface SequenceToggleFrame {
  t: number;
  visibility: string | null;
  sequenceHeight: number;
  mapHeight: number;
  mapType: string | null;
  canvasFound: boolean;
  canvasCssWidth: number;
  canvasCssHeight: number;
  canvasBackingWidth: number;
  canvasBackingHeight: number;
  contentMinorityPixels: number;
  contentBucketCount: number;
  dominantBucketPixels: number;
  opaquePixels: number;
}

async function openWorkspaceSequence(page: Page, filePath: string): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await fileTreeItemByName(page, basename(filePath)).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-testid="sequence-wrap-mode"]')).toBeVisible({
    timeout: 10000,
  });
}

const projectFixtureWorkspaces: TestWorkspace[] = [];

test.afterEach(() => {
  for (const workspace of projectFixtureWorkspaces.splice(0)) workspace.cleanup();
});

async function openProjectFixture(
  page: Page,
  fixture: 'circularOriginSpanningCDS' | 'circularOriginSpanningSplicedCDS'
): Promise<void> {
  const workspace = createTestWorkspace({ name: `view-toggles-${fixture}`, fixture });
  projectFixtureWorkspaces.push(workspace);
  await openSequenceDirect(page, await mountedFixtureSequencePath(page, workspace.gbFile));
}

async function openSequenceDirect(page: Page, filePath: string): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __webglExposeForTests?: boolean; __skipWelcome?: boolean };
    w.__webglExposeForTests = true;
    w.__skipWelcome = true;
  });
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  const opened = await page.evaluate(async (path) => {
    try {
      await (window as unknown as DesktopTestWindow).__test.openSequenceTab(path);
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, filePath);
  if (!opened.ok) throw new Error(`openSequenceTab failed: ${opened.error}`);
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-testid="sequence-wrap-mode"]')).toBeVisible({
    timeout: 15_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
}

async function readTabViewState(
  page: Page,
  filePath: string
): Promise<Record<string, unknown> | null> {
  const roots: string[] = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__test?.getWorkspaceRootPaths?.() ?? []
  );
  const root = roots.find((candidate) => {
    const child = relative(candidate, filePath);
    return child !== '' && !child.startsWith('..') && !isAbsolute(child);
  });
  const catalogPath = root ? sequenceFixtureCatalogPath(root, filePath) : filePath;
  return page.evaluate(async (sourcePath) => {
    const documentId = await window.__test!.resolveSequenceDocumentIdForSource(sourcePath);
    if (!documentId) return null;
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    for (const panel of Object.values(store.panels) as any[]) {
      const tab = panel.tabs.find((t: any) => t.entityId === documentId);
      if (tab) return tab.viewState ?? null;
    }
    return null;
  }, catalogPath);
}

async function viewerHeights(page: Page): Promise<{ sequence: number; map: number }> {
  return page.evaluate(() => {
    const sequence = document.querySelector('[data-testid="sequence-viewer-container"]');
    const map = document.querySelector('[data-testid="sequence-minimap"]');
    return {
      sequence: sequence?.getBoundingClientRect().height ?? -1,
      map: map?.getBoundingClientRect().height ?? -1,
    };
  });
}

async function webglMapSizing(page: Page): Promise<{
  width: number;
  height: number;
  geometryHeight: number;
  canvasCssWidth: number;
}> {
  return page.evaluate(() => {
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const canvas = map?.querySelector<HTMLCanvasElement>('canvas');
    return {
      width: map?.getBoundingClientRect().width ?? -1,
      height: map?.getBoundingClientRect().height ?? -1,
      geometryHeight: Number(map?.dataset.webglGeometryHeight ?? Number.NaN),
      canvasCssWidth: canvas?.clientWidth ?? -1,
    };
  });
}

async function surfaceLayoutReport(page: Page): Promise<{
  orientation: string | null;
  placement: string | null;
  sameRow: boolean;
  sequenceBeforeMap: boolean;
  mapBeforeSequence: boolean;
  mapAboveSequence: boolean;
  mapBelowSequence: boolean;
  sequenceWide: boolean;
  mapWide: boolean;
  sequenceTall: boolean;
  mapTall: boolean;
}> {
  return page.evaluate(() => {
    const layout = document.querySelector<HTMLElement>(
      '[data-testid="sequence-map-surface-layout"]'
    );
    const sequence = document.querySelector<HTMLElement>(
      '[data-testid="sequence-viewer-container"]'
    );
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const sequenceRect = sequence?.getBoundingClientRect();
    const mapRect = map?.getBoundingClientRect();
    if (!sequenceRect || !mapRect) {
      return {
        orientation: layout?.dataset.layoutOrientation ?? null,
        placement: layout?.dataset.mapPlacement ?? null,
        sameRow: false,
        sequenceBeforeMap: false,
        mapBeforeSequence: false,
        mapAboveSequence: false,
        mapBelowSequence: false,
        sequenceWide: false,
        mapWide: false,
        sequenceTall: false,
        mapTall: false,
      };
    }
    return {
      orientation: layout?.dataset.layoutOrientation ?? null,
      placement: layout?.dataset.mapPlacement ?? null,
      sameRow: Math.abs(sequenceRect.y - mapRect.y) <= 12,
      sequenceBeforeMap: sequenceRect.x < mapRect.x,
      mapBeforeSequence: mapRect.x < sequenceRect.x,
      mapAboveSequence: mapRect.y < sequenceRect.y,
      mapBelowSequence: mapRect.y > sequenceRect.y,
      sequenceWide: sequenceRect.width > 180,
      mapWide: mapRect.width > 180,
      sequenceTall: sequenceRect.height > 220,
      mapTall: mapRect.height > 220,
    };
  });
}

async function retiredZoomBoxReport(page: Page): Promise<{
  overlayCount: number;
  cursorHidden: boolean;
}> {
  return page.evaluate(() => {
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const interactive = map?.querySelector<HTMLElement>('canvas, svg');
    const overlayCount = map
      ? Array.from(map.querySelectorAll<HTMLElement>('div')).filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            style.position === 'absolute' &&
            style.pointerEvents === 'none' &&
            rect.width >= 140 &&
            rect.width <= 160 &&
            rect.height >= 140 &&
            rect.height <= 160
          );
        }).length
      : 0;

    return {
      overlayCount,
      cursorHidden: interactive ? getComputedStyle(interactive).cursor === 'none' : false,
    };
  });
}

async function surfacePaneMetrics(page: Page): Promise<{
  sequenceWidth: number;
  mapWidth: number;
  mapCanvasWidth: number;
}> {
  return page.evaluate(() => {
    const sequence = document.querySelector<HTMLElement>(
      '[data-testid="sequence-viewer-container"]'
    );
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const mapCanvas = map?.querySelector<HTMLCanvasElement>('canvas');
    return {
      sequenceWidth: sequence?.getBoundingClientRect().width ?? -1,
      mapWidth: map?.getBoundingClientRect().width ?? -1,
      mapCanvasWidth: mapCanvas?.clientWidth ?? -1,
    };
  });
}

interface WebglMapCanvasHealth {
  canvasFound: boolean;
  canvasCssWidth: number;
  canvasCssHeight: number;
  canvasBackingWidth: number;
  canvasBackingHeight: number;
  opaquePixels: number;
  nearBlackPixels: number;
  colorBucketCount: number;
  contentMinorityPixels: number;
  avgLuminance: number;
}

interface RenderedWebglShape {
  visible: boolean;
  stateMorph: number;
  stateGeometryHeight: number;
  stateHeight: number;
  stateZoom: number;
  frameMode: string | null;
  frameMorph: number | null;
  frameGeometryHeight: number | null;
  dimsWidth: number | null;
  dimsHeight: number | null;
  dimsRadius: number | null;
  dimsStraightLength: number | null;
  frameCount: number;
}

async function readRenderedWebglShape(page: Page): Promise<RenderedWebglShape | null> {
  return page.evaluate(() => {
    const snapshot = (window as unknown as DesktopTestWindow).__webglStateSnapshot?.();
    const instance = snapshot?.instances
      ?.filter((candidate: any) => candidate?.visible && candidate?.container?.connected)
      ?.sort((a: any, b: any) => (b.frameCount ?? 0) - (a.frameCount ?? 0))[0];
    if (!instance) return null;
    const frameContract = instance.renderer?.rendererDebug?.frameContract ?? null;
    const dims = frameContract?.topology?.dims ?? null;
    return {
      visible: Boolean(instance.visible),
      stateMorph: Number(instance.state?.morph ?? Number.NaN),
      stateGeometryHeight: Number(instance.state?.geometryHeight ?? Number.NaN),
      stateHeight: Number(instance.state?.height ?? Number.NaN),
      stateZoom: Number(instance.state?.zoom ?? Number.NaN),
      frameMode: frameContract?.mode ?? null,
      frameMorph:
        typeof frameContract?.topology?.morph === 'number' ? frameContract.topology.morph : null,
      frameGeometryHeight:
        typeof frameContract?.viewport?.geometryHeight === 'number'
          ? frameContract.viewport.geometryHeight
          : null,
      dimsWidth: typeof dims?.width === 'number' ? dims.width : null,
      dimsHeight: typeof dims?.height === 'number' ? dims.height : null,
      dimsRadius: typeof dims?.radius === 'number' ? dims.radius : null,
      dimsStraightLength: typeof dims?.straightLength === 'number' ? dims.straightLength : null,
      frameCount: Number(instance.frameCount ?? 0),
    };
  });
}

function overviewFittedGeometryHeight(requested: number, shape: RenderedWebglShape): number {
  const overviewWeight = Math.max(0, Math.min(1, 2 - shape.stateZoom));
  return requested - overviewWeight * Math.max(0, requested - shape.stateHeight);
}

async function waitForRenderedGeometrySettled(page: Page): Promise<void> {
  await waitForStable(
    page,
    () => {
      const snapshot = (window as unknown as DesktopTestWindow).__webglStateSnapshot?.();
      const instance = snapshot?.instances
        ?.filter((candidate: any) => candidate?.visible && candidate?.container?.connected)
        ?.sort((a: any, b: any) => (b.frameCount ?? 0) - (a.frameCount ?? 0))[0];
      if (!instance) return Number.NaN;
      const frameContract = instance.renderer?.rendererDebug?.frameContract ?? null;
      if (!frameContract) return Number.NaN;
      const dims = frameContract.topology?.dims ?? null;
      const morph =
        typeof frameContract.topology?.morph === 'number'
          ? frameContract.topology.morph
          : Number.NaN;
      const geometryHeight =
        typeof frameContract.viewport?.geometryHeight === 'number'
          ? frameContract.viewport.geometryHeight
          : Number.NaN;
      const straightLength =
        typeof dims?.straightLength === 'number' ? dims.straightLength : Number.NaN;
      if (
        !Number.isFinite(morph) ||
        !Number.isFinite(geometryHeight) ||
        !Number.isFinite(straightLength)
      ) {
        return Number.NaN;
      }
      const morphR = Math.round(morph * 1000);
      const geometryR = Math.round(geometryHeight * 10);
      const straightR = Math.round(straightLength * 10);
      return morphR + geometryR * 1e5 + straightR * 1e10;
    },
    { stableFrames: 3, timeout: 15_000 }
  );
}

async function waitForRenderedWebglShape(
  page: Page,
  settle?: {
    morphAtLeast?: number;
    morphAtMost?: number;
    straightLengthAtLeast?: number;
    geometryHeight?: number;
  }
): Promise<RenderedWebglShape> {
  await expect
    .poll(async () => (await readRenderedWebglShape(page))?.frameMode ?? 'missing', {
      message: 'WebGL renderer must expose a visible frame contract',
    })
    .toBe('stadium');
  await expect
    .poll(
      async () => {
        const s = await readRenderedWebglShape(page);
        if (!s || !Number.isFinite(s.stateMorph) || s.frameMorph == null) return false;
        return Math.abs(s.frameMorph - s.stateMorph) <= 0.02;
      },
      {
        message: 'rendered frame must catch up to the committed shape before snapshot',
        timeout: 20_000,
        intervals: [100, 150, 250],
      }
    )
    .toBe(true);
  if (settle) {
    await expect
      .poll(
        async () => {
          const s = await readRenderedWebglShape(page);
          const morph = s?.frameMorph;
          if (settle.morphAtLeast != null || settle.morphAtMost != null) {
            if (morph == null) return false;
            if (settle.morphAtLeast != null && morph < settle.morphAtLeast) return false;
            if (settle.morphAtMost != null && morph > settle.morphAtMost) return false;
          }
          if (settle.geometryHeight != null) {
            const height = s?.frameGeometryHeight;
            if (
              !s ||
              height == null ||
              !Number.isFinite(height) ||
              Math.abs(height - overviewFittedGeometryHeight(settle.geometryHeight, s)) >= 0.5
            ) {
              return false;
            }
          }
          if (settle.straightLengthAtLeast != null) {
            const straight = s?.dimsStraightLength;
            if (straight == null || straight < settle.straightLengthAtLeast) return false;
          }
          return true;
        },
        {
          message: 'rendered map morph must settle to its target before assertion',
          timeout: 20_000,
          intervals: [100, 150, 250],
        }
      )
      .toBe(true);
  }
  await waitForRenderedGeometrySettled(page);
  const shape = await readRenderedWebglShape(page);
  expect(shape, 'WebGL rendered shape snapshot must be readable').not.toBeNull();
  return shape!;
}

async function linearizedOriginSpanReport(
  page: Page,
  displayName = 'sfGFP-spanning'
): Promise<LinearizedOriginSpanReport> {
  return page.evaluate((targetDisplayName) => {
    const w = window as unknown as DesktopTestWindow;
    const renderer = w.__webglRenderer;
    const genome = w.__webglGenome;
    const path = renderer?.getCurrentPathMapper?.() ?? renderer?._layout ?? null;
    const overlay =
      renderer?.annotationOverlay ??
      renderer?.overlayRegistry?.overlays?.find(
        (candidate: any) => candidate?.id === 'annotations'
      );
    const feature =
      genome?.features?.find(
        (candidate: any) =>
          candidate?.displayName === targetDisplayName ||
          (targetDisplayName === 'sfGFP-spanning' && candidate?.start > candidate?.end)
      ) ?? null;
    const renderStartX = Number(path?.bpLeftX?.(0) ?? Number.NaN);
    const renderEndX = Number(path?.bpLeftX?.(Number(genome?.length ?? 0)) ?? Number.NaN);
    const renderWidth = renderEndX - renderStartX;
    const records =
      feature && overlay?.hitCache
        ? overlay.hitCache
            .filter((record: any) => record.id === feature.id)
            .map((record: any) => ({
              id: Number(record.id),
              start: Number(record.start),
              end: Number(record.end),
              xMin: Number(record.xMin),
              xMax: Number(record.xMax),
            }))
            .sort((a: { xMin: number }, b: { xMin: number }) => a.xMin - b.xMin)
        : [];
    return {
      rendererName: renderer?.constructor?.name ?? null,
      isArcMode: typeof path?.isArcMode === 'boolean' ? path.isArcMode : null,
      genomeLength: Number(genome?.length ?? 0),
      renderStartX,
      renderEndX,
      renderWidth,
      feature: feature
        ? {
            id: Number(feature.id),
            start: Number(feature.start),
            end: Number(feature.end),
            displayName: feature.displayName ?? null,
          }
        : null,
      records,
    };
  }, displayName);
}

async function webglMapCanvasHealth(page: Page): Promise<WebglMapCanvasHealth> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="sequence-minimap"] canvas'
    );
    if (!canvas || canvas.clientWidth <= 0 || canvas.clientHeight <= 0) {
      return {
        canvasFound: Boolean(canvas),
        canvasCssWidth: canvas?.clientWidth ?? 0,
        canvasCssHeight: canvas?.clientHeight ?? 0,
        canvasBackingWidth: canvas?.width ?? 0,
        canvasBackingHeight: canvas?.height ?? 0,
        opaquePixels: 0,
        nearBlackPixels: 0,
        colorBucketCount: 0,
        contentMinorityPixels: 0,
        avgLuminance: 0,
      };
    }

    const scratch = document.createElement('canvas');
    scratch.width = 96;
    scratch.height = 48;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('webglMapCanvasHealth: no 2D scratch context');
    ctx.drawImage(canvas, 0, 0, scratch.width, scratch.height);
    const { data } = ctx.getImageData(0, 0, scratch.width, scratch.height);
    const buckets = new Map<string, number>();
    let opaquePixels = 0;
    let nearBlackPixels = 0;
    let luminanceTotal = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const a = data[i + 3] ?? 0;
      if (a === 0) continue;
      opaquePixels += 1;
      if (r < 20 && g < 20 && b < 20) nearBlackPixels += 1;
      luminanceTotal += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const bucket = `${r >> 4},${g >> 4},${b >> 4}`;
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
    }

    let dominantBucketPixels = 0;
    for (const count of buckets.values()) {
      dominantBucketPixels = Math.max(dominantBucketPixels, count);
    }

    return {
      canvasFound: true,
      canvasCssWidth: canvas.clientWidth,
      canvasCssHeight: canvas.clientHeight,
      canvasBackingWidth: canvas.width,
      canvasBackingHeight: canvas.height,
      opaquePixels,
      nearBlackPixels,
      colorBucketCount: buckets.size,
      contentMinorityPixels: Math.max(0, opaquePixels - dominantBucketPixels),
      avgLuminance: opaquePixels > 0 ? luminanceTotal / opaquePixels : 0,
    };
  });
}

function assertWebglMapCanvasPainted(health: WebglMapCanvasHealth, label: string): void {
  const diag = `${label}: ${JSON.stringify(health)}`;
  expect(health.canvasFound, diag).toBe(true);
  expect(health.canvasCssWidth, diag).toBeGreaterThan(120);
  expect(health.canvasCssHeight, diag).toBeGreaterThan(120);
  expect(health.canvasBackingWidth, diag).not.toBe(300);
  expect(health.canvasBackingHeight, diag).not.toBe(150);
  expect(health.opaquePixels, diag).toBeGreaterThan(1000);
  expect(health.colorBucketCount, diag).toBeGreaterThan(2);
  expect(health.contentMinorityPixels, diag).toBeGreaterThan(20);
  expect(health.nearBlackPixels / Math.max(1, health.opaquePixels), diag).toBeLessThan(0.9);
}

async function sidebarControlGeometryReport(page: Page): Promise<{
  viewTop: number;
  viewBottom: number;
  visibilityTop: number;
  visibilityBottom: number;
  displayTop: number;
  displayBottom: number;
  toolsTop: number;
  toolsBottom: number;
  placementTop: number | null;
  placementBottom: number | null;
}> {
  return page.evaluate(() => {
    const rect = (selector: string) =>
      document.querySelector<HTMLElement>(selector)?.getBoundingClientRect() ?? null;
    const view = rect('[data-testid="sequence-toolbar-view-section"]');
    const visibility = rect(
      '[data-testid="sequence-toolbar-view-section"] [data-testid="sequence-renderer-visibility-toggle"]'
    );
    const display = rect('[data-testid="sequence-toolbar-display-section"]');
    const tools = rect('[data-testid="sequence-toolbar-tools-section"]');
    const placement = rect(
      '[data-testid="sequence-toolbar-view-section"] [data-testid="sequence-map-placement-horizontal"]'
    );
    return {
      viewTop: view?.top ?? -1,
      viewBottom: view?.bottom ?? -1,
      visibilityTop: visibility?.top ?? -1,
      visibilityBottom: visibility?.bottom ?? -1,
      displayTop: display?.top ?? -1,
      displayBottom: display?.bottom ?? -1,
      toolsTop: tools?.top ?? -1,
      toolsBottom: tools?.bottom ?? -1,
      placementTop: placement?.top ?? null,
      placementBottom: placement?.bottom ?? null,
    };
  });
}

async function sidebarViewIconGeometryReport(
  page: Page
): Promise<Array<{ testId: string; width: number; height: number }>> {
  return page.evaluate(() => {
    const testIds = [
      'sequence-renderer-visibility-sequence',
      'sequence-renderer-visibility-map',
      'sequence-map-placement-horizontal',
      'sequence-map-placement-vertical',
    ];
    return testIds.map((testId) => {
      const svg = document.querySelector<SVGSVGElement>(`[data-testid="${testId}"] svg`);
      if (!svg) return { testId, width: 0, height: 0 };
      const box = svg.getBBox();
      return { testId, width: box.width, height: box.height };
    });
  });
}

async function mapControlGeometryReport(page: Page): Promise<{
  controls: { top: number; right: number; bottom: number; left: number } | null;
  zoomCorner: { top: number; right: number; bottom: number; left: number } | null;
  topologyCorner: { top: number; right: number; bottom: number; left: number } | null;
  shapeControl: { top: number; right: number; bottom: number; left: number } | null;
  topologySlider: { top: number; right: number; bottom: number; left: number } | null;
  topologyThumb: { top: number; right: number; bottom: number; left: number } | null;
  zoomControl: { top: number; right: number; bottom: number; left: number } | null;
  zoomSlider: { top: number; right: number; bottom: number; left: number } | null;
  zoomThumb: { top: number; right: number; bottom: number; left: number } | null;
  zoomDisplay: { top: number; right: number; bottom: number; left: number } | null;
  topologyStop: string | null;
  topologyMode: string | null;
  topologyAtPreset: string | null;
  topologyThumbOpacity: string | null;
  topologyThumbAttrs: { width: number; height: number; rx: number } | null;
  topologyOccluderCount: number;
  topologyCanvasZIndex: string | null;
  topologySelectionShape: string | null;
  topologySliderValue: string | null;
  topologySliderValueText: string | null;
  topologyRailSegments: Array<{
    key: string | null;
    style: string | null;
    strokeWidth: string | null;
    top: number;
    right: number;
    bottom: number;
    left: number;
    width: number;
    height: number;
  }>;
  topologyMarkers: Array<{
    key: string | null;
    active: string | null;
    markerZIndex: string | null;
    glyphBox: { top: number; right: number; bottom: number; left: number } | null;
    color: string;
    iconShape: string | null;
    top: number;
    right: number;
    bottom: number;
    left: number;
    iconZIndex: string | null;
  }>;
  legacyShapeToggleCount: number;
  zoomControlTransparent: boolean;
  zoomControlBoxless: boolean;
  zoomControlBorderTopWidth: string | null;
  zoomControlBorderRadius: string | null;
  zoomControlBoxShadow: string | null;
  zoomSliderClassName: string | null;
  zoomSliderRole: string | null;
  zoomSliderOrientation: string | null;
  zoomSliderTrackWidth: string | null;
  zoomSliderFillCount: number;
  zoomSliderValueText: string | null;
  zoomSliderValueNow: string | null;
  zoomThumbBackgroundColor: string | null;
  zoomThumbBackgroundAlpha: number | null;
  zoomThumbBorderTopWidth: string | null;
  zoomDisplayFontSize: string | null;
  zoomStepButtons: Array<{
    testId: string | null;
    color: string;
    width: number;
    height: number;
    glyphWidth: number;
    glyphHeight: number;
    glyphBeforeWidth: string;
    glyphBeforeHeight: string;
    glyphAfterWidth: string;
    glyphAfterHeight: string;
    glyphAfterDisplay: string;
  }>;
  topologySliderOrientation: string | null;
  zoomControlBackgroundColor: string | null;
  zoomControlBackgroundLuminance: number | null;
  topologyControlBackgroundColor: string | null;
  topologyControlBackgroundLuminance: number | null;
  topologyControlBorderTopWidth: string | null;
  topologyControlBoxShadow: string | null;
  topologyThumbFill: string | null;
  topologyThumbFillAlpha: number | null;
  topologyThumbStroke: string | null;
  scrollSyncBackgroundColor: string | null;
  scrollSyncBorderTopWidth: string | null;
  scrollSyncBoxShadow: string | null;
}> {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return {
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        left: box.left,
      };
    };
    const styleFlags = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return { transparent: false, boxless: false };
      const style = getComputedStyle(element);
      return {
        transparent:
          style.backgroundColor === 'rgba(0, 0, 0, 0)' || style.backgroundColor === 'transparent',
        boxless:
          style.borderTopWidth === '0px' &&
          style.borderRightWidth === '0px' &&
          style.borderBottomWidth === '0px' &&
          style.borderLeftWidth === '0px' &&
          style.boxShadow === 'none',
      };
    };
    const zoomControlFlags = styleFlags('[data-testid="map-pane-zoom-control"]');
    const elementStyle = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      return element ? getComputedStyle(element) : null;
    };
    const luminanceFromCssColor = (color: string | null | undefined) => {
      const match = color?.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!match) return null;
      const r = Number(match[1]);
      const g = Number(match[2]);
      const b = Number(match[3]);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const alphaFromCssColor = (color: string | null | undefined) => {
      const match = color?.match(/rgba?\(\d+,\s*\d+,\s*\d+(?:,\s*([\d.]+))?/);
      if (!match) return null;
      return match[1] == null ? 1 : Number(match[1]);
    };
    const zoomControl = document.querySelector<HTMLElement>(
      '[data-testid="map-pane-zoom-control"]'
    );
    const zoomControlComputedStyle = elementStyle('[data-testid="map-pane-zoom-control"]');
    const topologyControlComputedStyle = elementStyle(
      '[data-testid="sequence-minimap-shape-control"]'
    );
    const scrollSyncComputedStyle = elementStyle('[data-testid="webgl-sync-lock-toggle"]');
    const zoomSlider = document.querySelector<HTMLElement>('[data-testid="map-pane-zoom-slider"]');
    const zoomThumb = document.querySelector<HTMLElement>('[data-testid="map-pane-zoom-thumb"]');
    const zoomDisplay = document.querySelector<HTMLElement>(
      '[data-testid="map-pane-zoom-display"]'
    );
    const topologyControl = document.querySelector<HTMLElement>(
      '[data-testid="sequence-minimap-shape-control"]'
    );
    const topologyThumb = document.querySelector<HTMLElement>(
      '[data-testid="sequence-map-topology-thumb"]'
    );
    const topologySlider = document.querySelector<HTMLElement>(
      '[data-testid="sequence-map-topology-slider"]'
    );
    const topologyThumbComputedStyle = topologyThumb ? getComputedStyle(topologyThumb) : null;
    const topologyCanvas = document.querySelector<SVGElement>('.sequence-map-topology-canvas');
    const zoomThumbComputedStyle = zoomThumb ? getComputedStyle(zoomThumb) : null;
    const zoomDisplayComputedStyle = zoomDisplay ? getComputedStyle(zoomDisplay) : null;
    return {
      controls: rect('[data-testid="map-pane-controls"]'),
      zoomCorner: rect('[data-testid="map-pane-zoom-corner-control"]'),
      topologyCorner: rect('[data-testid="map-pane-topology-corner-control"]'),
      shapeControl: rect('[data-testid="sequence-minimap-shape-control"]'),
      topologySlider: rect('[data-testid="sequence-map-topology-slider"]'),
      topologyThumb: rect('[data-testid="sequence-map-topology-thumb"]'),
      zoomControl: rect('[data-testid="map-pane-zoom-control"]'),
      zoomSlider: rect('[data-testid="map-pane-zoom-slider"]'),
      zoomThumb: rect('[data-testid="map-pane-zoom-thumb"]'),
      zoomDisplay: rect('[data-testid="map-pane-zoom-display"]'),
      topologyStop: topologyControl?.dataset.topologyStop ?? null,
      topologyMode: topologyControl?.dataset.topologyMode ?? null,
      topologyAtPreset: topologyControl?.dataset.topologyAtPreset ?? null,
      topologyThumbOpacity: topologyThumbComputedStyle?.opacity ?? null,
      topologyThumbAttrs: topologyThumb
        ? {
            width: Number(topologyThumb.getAttribute('width')),
            height: Number(topologyThumb.getAttribute('height')),
            rx: Number(topologyThumb.getAttribute('rx')),
          }
        : null,
      topologyOccluderCount: document.querySelectorAll('.sequence-map-topology-icon-occluder')
        .length,
      topologyCanvasZIndex: topologyCanvas ? getComputedStyle(topologyCanvas).zIndex : null,
      topologySelectionShape: topologyControl?.dataset.topologySelectionShape ?? null,
      topologySliderValue: topologySlider?.getAttribute('aria-valuenow') ?? null,
      topologySliderValueText: topologySlider?.getAttribute('aria-valuetext') ?? null,
      topologyRailSegments: Array.from(
        document.querySelectorAll<SVGElement>('.sequence-map-topology-rail-segment')
      ).map((segment) => {
        const box = segment.getBoundingClientRect();
        return {
          key: segment.dataset.railSegment ?? null,
          style: segment.dataset.railSegmentStyle ?? null,
          strokeWidth: getComputedStyle(segment).strokeWidth,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
          left: box.left,
          width: box.width,
          height: box.height,
        };
      }),
      topologyMarkers: Array.from(
        document.querySelectorAll<HTMLElement>('.sequence-map-topology-marker')
      ).map((marker) => {
        const icon = marker.querySelector<SVGGraphicsElement>('.sequence-map-topology-icon');
        const iconStyle = icon ? getComputedStyle(icon) : null;
        const markerBox = marker.getBoundingClientRect();
        const shape = icon?.querySelector<SVGGraphicsElement>('circle, rect, path');
        let glyphBox: { top: number; right: number; bottom: number; left: number } | null = null;
        if (icon && shape) {
          const iconBox = icon.getBoundingClientRect();
          const bb = shape.getBBox();
          const stroke = Number.parseFloat(getComputedStyle(shape).strokeWidth) || 0;
          glyphBox = {
            left: iconBox.left + bb.x - stroke / 2,
            right: iconBox.left + bb.x + bb.width + stroke / 2,
            top: iconBox.top + bb.y - stroke / 2,
            bottom: iconBox.top + bb.y + bb.height + stroke / 2,
          };
        }
        return {
          key: marker.dataset.marker ?? null,
          active: marker.dataset.active ?? null,
          color: getComputedStyle(marker).color,
          iconShape: icon?.dataset.iconShape ?? null,
          top: markerBox.top,
          right: markerBox.right,
          bottom: markerBox.bottom,
          left: markerBox.left,
          iconZIndex: iconStyle?.zIndex ?? null,
          markerZIndex: getComputedStyle(marker).zIndex,
          glyphBox,
        };
      }),
      legacyShapeToggleCount: document.querySelectorAll('[data-testid="sequence-map-shape-toggle"]')
        .length,
      zoomControlTransparent: zoomControlFlags.transparent,
      zoomControlBoxless: zoomControlFlags.boxless,
      zoomControlBorderTopWidth: zoomControlComputedStyle?.borderTopWidth ?? null,
      zoomControlBorderRadius: zoomControlComputedStyle?.borderTopLeftRadius ?? null,
      zoomControlBoxShadow: zoomControlComputedStyle?.boxShadow ?? null,
      zoomSliderClassName: zoomSlider?.className ?? null,
      zoomSliderRole: zoomSlider?.getAttribute('role') ?? null,
      zoomSliderOrientation: zoomSlider?.getAttribute('aria-orientation') ?? null,
      zoomSliderTrackWidth: zoomSlider ? getComputedStyle(zoomSlider, '::before').width : null,
      zoomSliderFillCount: document.querySelectorAll('.map-pane-zoom-slider-fill').length,
      zoomSliderValueText: zoomSlider?.getAttribute('aria-valuetext') ?? null,
      zoomSliderValueNow: zoomSlider?.getAttribute('aria-valuenow') ?? null,
      zoomThumbBackgroundColor: zoomThumbComputedStyle?.backgroundColor ?? null,
      zoomThumbBackgroundAlpha: alphaFromCssColor(zoomThumbComputedStyle?.backgroundColor),
      zoomThumbBorderTopWidth: zoomThumbComputedStyle?.borderTopWidth ?? null,
      zoomDisplayFontSize: zoomDisplayComputedStyle?.fontSize ?? null,
      zoomStepButtons: Array.from(
        zoomControl?.querySelectorAll<HTMLElement>('.map-pane-zoom-step-button') ?? []
      ).map((button) => {
        const glyph = button.querySelector<HTMLElement>('.map-pane-zoom-step-glyph');
        const glyphBox = glyph?.getBoundingClientRect();
        const before = glyph ? getComputedStyle(glyph, '::before') : null;
        const after = glyph ? getComputedStyle(glyph, '::after') : null;
        return {
          testId: button.dataset.testid ?? null,
          color: getComputedStyle(button).color,
          width: button.getBoundingClientRect().width,
          height: button.getBoundingClientRect().height,
          glyphWidth: glyphBox?.width ?? 0,
          glyphHeight: glyphBox?.height ?? 0,
          glyphBeforeWidth: before?.width ?? '',
          glyphBeforeHeight: before?.height ?? '',
          glyphAfterWidth: after?.width ?? '',
          glyphAfterHeight: after?.height ?? '',
          glyphAfterDisplay: after?.display ?? '',
        };
      }),
      topologySliderOrientation: topologySlider?.getAttribute('aria-orientation') ?? null,
      zoomControlBackgroundColor: zoomControlComputedStyle?.backgroundColor ?? null,
      zoomControlBackgroundLuminance: luminanceFromCssColor(
        zoomControlComputedStyle?.backgroundColor
      ),
      topologyControlBackgroundColor: topologyControlComputedStyle?.backgroundColor ?? null,
      topologyControlBackgroundLuminance: luminanceFromCssColor(
        topologyControlComputedStyle?.backgroundColor
      ),
      topologyControlBorderTopWidth: topologyControlComputedStyle?.borderTopWidth ?? null,
      topologyControlBoxShadow: topologyControlComputedStyle?.boxShadow ?? null,
      topologyThumbFill: topologyThumbComputedStyle?.fill ?? null,
      topologyThumbFillAlpha: alphaFromCssColor(topologyThumbComputedStyle?.fill),
      topologyThumbStroke: topologyThumbComputedStyle?.stroke ?? null,
      scrollSyncBackgroundColor: scrollSyncComputedStyle?.backgroundColor ?? null,
      scrollSyncBorderTopWidth: scrollSyncComputedStyle?.borderTopWidth ?? null,
      scrollSyncBoxShadow: scrollSyncComputedStyle?.boxShadow ?? null,
    };
  });
}

function topologyRailGlyphClearance(
  geometry: Awaited<ReturnType<typeof mapControlGeometryReport>>
): { overlapsGlyph: boolean; maxGapPx: number } {
  let overlapsGlyph = false;
  let maxGapPx = 0;
  for (const marker of geometry.topologyMarkers) {
    if (!marker.glyphBox) continue;
    let nearestGap = Number.POSITIVE_INFINITY;
    for (const segment of geometry.topologyRailSegments) {
      const clearsAbove = segment.bottom <= marker.glyphBox.top;
      const clearsBelow = segment.top >= marker.glyphBox.bottom;
      if (!clearsAbove && !clearsBelow) {
        overlapsGlyph = true;
        nearestGap = 0;
        continue;
      }
      const gap = clearsAbove
        ? marker.glyphBox.top - segment.bottom
        : segment.top - marker.glyphBox.bottom;
      nearestGap = Math.min(nearestGap, gap);
    }
    if (Number.isFinite(nearestGap)) maxGapPx = Math.max(maxGapPx, nearestGap);
  }
  return { overlapsGlyph, maxGapPx };
}

function topologyThumbCoversGlyph(
  geometry: Awaited<ReturnType<typeof mapControlGeometryReport>>,
  markerKey: string
): { covers: boolean; minOutsetPx: number; maxOutsetPx: number } {
  const marker = geometry.topologyMarkers.find((entry) => entry.key === markerKey);
  const thumb = geometry.topologyThumb;
  if (!marker?.glyphBox || !thumb) return { covers: false, minOutsetPx: -1, maxOutsetPx: -1 };
  const outsets = [
    marker.glyphBox.left - thumb.left,
    thumb.right - marker.glyphBox.right,
    marker.glyphBox.top - thumb.top,
    thumb.bottom - marker.glyphBox.bottom,
  ];
  return {
    covers: outsets.every((value) => value >= 0),
    minOutsetPx: Math.min(...outsets),
    maxOutsetPx: Math.max(...outsets),
  };
}

async function startSequenceToggleFrameSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as typeof window & {
      __sequenceToggleFrameSampler?: {
        frames: SequenceToggleFrame[];
        stop: () => SequenceToggleFrame[];
      };
    };
    w.__sequenceToggleFrameSampler?.stop();

    const frames: SequenceToggleFrame[] = [];
    const scratch = document.createElement('canvas');
    scratch.width = 96;
    scratch.height = 48;
    const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });
    let rafId = 0;
    let stopped = false;

    const analyzeCanvas = (canvas: HTMLCanvasElement | null) => {
      if (!canvas || !scratchCtx || canvas.clientWidth <= 0 || canvas.clientHeight <= 0) {
        return {
          canvasFound: Boolean(canvas),
          canvasCssWidth: canvas?.clientWidth ?? 0,
          canvasCssHeight: canvas?.clientHeight ?? 0,
          canvasBackingWidth: canvas?.width ?? 0,
          canvasBackingHeight: canvas?.height ?? 0,
          contentMinorityPixels: 0,
          contentBucketCount: 0,
          dominantBucketPixels: 0,
          opaquePixels: 0,
        };
      }

      scratchCtx.clearRect(0, 0, scratch.width, scratch.height);
      try {
        scratchCtx.drawImage(canvas, 0, 0, scratch.width, scratch.height);
        const { data } = scratchCtx.getImageData(0, 0, scratch.width, scratch.height);
        const buckets = new Map<string, number>();
        let opaquePixels = 0;
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3] ?? 0;
          if (a === 0) continue;
          opaquePixels += 1;
          const r = data[i] ?? 0;
          const g = data[i + 1] ?? 0;
          const b = data[i + 2] ?? 0;
          const bucket = `${r >> 4},${g >> 4},${b >> 4}`;
          buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
        }
        let dominantBucketPixels = 0;
        for (const count of buckets.values()) {
          dominantBucketPixels = Math.max(dominantBucketPixels, count);
        }
        return {
          canvasFound: true,
          canvasCssWidth: canvas.clientWidth,
          canvasCssHeight: canvas.clientHeight,
          canvasBackingWidth: canvas.width,
          canvasBackingHeight: canvas.height,
          contentMinorityPixels: Math.max(0, opaquePixels - dominantBucketPixels),
          contentBucketCount: buckets.size,
          dominantBucketPixels,
          opaquePixels,
        };
      } catch {
        return {
          canvasFound: true,
          canvasCssWidth: canvas.clientWidth,
          canvasCssHeight: canvas.clientHeight,
          canvasBackingWidth: canvas.width,
          canvasBackingHeight: canvas.height,
          contentMinorityPixels: 0,
          contentBucketCount: 0,
          dominantBucketPixels: 0,
          opaquePixels: 0,
        };
      }
    };

    const sample = () => {
      if (stopped) return;
      const active = (testId: string) =>
        document.querySelector(`[data-testid="${testId}"]`)?.getAttribute('aria-pressed') ===
        'true';
      const sequence = document.querySelector<HTMLElement>(
        '[data-testid="sequence-viewer-container"]'
      );
      const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
      const mainCanvas = sequence?.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-main"]'
      );
      const canvas = analyzeCanvas(mainCanvas ?? null);
      frames.push({
        t: performance.now(),
        visibility: active('sequence-renderer-visibility-map')
          ? 'map'
          : active('sequence-renderer-visibility-sequence')
            ? 'sequence'
            : active('sequence-map-placement-horizontal') ||
                active('sequence-map-placement-vertical')
              ? 'both'
              : null,
        sequenceHeight: sequence?.getBoundingClientRect().height ?? -1,
        mapHeight: map?.getBoundingClientRect().height ?? -1,
        mapType: map?.dataset.minimapType ?? null,
        ...canvas,
      });
      rafId = requestAnimationFrame(sample);
    };

    rafId = requestAnimationFrame(sample);
    w.__sequenceToggleFrameSampler = {
      frames,
      stop: () => {
        stopped = true;
        cancelAnimationFrame(rafId);
        delete w.__sequenceToggleFrameSampler;
        return frames;
      },
    };
  });
}

async function stopSequenceToggleFrameSampler(page: Page): Promise<SequenceToggleFrame[]> {
  return page.evaluate(() => {
    const w = window as typeof window & {
      __sequenceToggleFrameSampler?: { stop: () => SequenceToggleFrame[] };
    };
    return w.__sequenceToggleFrameSampler?.stop() ?? [];
  });
}

async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now());
}

async function sampledFrames(page: Page): Promise<SequenceToggleFrame[]> {
  return page.evaluate(() => {
    const w = window as typeof window & {
      __sequenceToggleFrameSampler?: { frames: SequenceToggleFrame[] };
    };
    return w.__sequenceToggleFrameSampler?.frames.slice() ?? [];
  });
}

async function waitForSampledFrames(
  page: Page,
  predicate: (frames: SequenceToggleFrame[]) => boolean,
  message: string
): Promise<void> {
  await expect
    .poll(async () => predicate(await sampledFrames(page)), {
      message,
      timeout: 30_000,
      intervals: [80, 120, 200],
    })
    .toBe(true);
}

async function setRangeValue(page: Page, testId: string, value: number): Promise<void> {
  await page.locator(`[data-testid="${testId}"]`).evaluate((node, nextValue) => {
    const input = node as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, String(nextValue));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function setMapZoomSliderValue(
  page: Page,
  value: number
): Promise<MapZoomSliderClickForTest> {
  const slider = page.locator('[data-testid="map-pane-zoom-slider"]');
  const box = await slider.boundingBox();
  expect(box, 'map zoom slider must be measurable').not.toBeNull();
  const normalized = Math.max(0, Math.min(1, value));
  const targetY = Math.round(
    box!.y + Math.max(1, Math.min(box!.height - 1, (1 - normalized) * box!.height))
  );
  await page.mouse.click(box!.x + box!.width / 2, targetY);
  return {
    value: Math.max(0, Math.min(1, 1 - (targetY - box!.y) / box!.height)),
    cssPixelStep: 1 / box!.height,
  };
}

async function setTopologySliderValue(page: Page, value: number): Promise<void> {
  const slider = page.locator('[data-testid="sequence-map-topology-slider"]');
  const box = await slider.boundingBox();
  expect(box, 'topology slider must be measurable').not.toBeNull();
  const normalized = Math.max(0, Math.min(100, value)) / 100;
  const targetY = box!.y + Math.max(1, Math.min(box!.height - 1, normalized * box!.height));
  await page.mouse.click(box!.x + box!.width / 2, targetY);
}

async function dragTopologyThumbToValue(page: Page, value: number): Promise<void> {
  const nearestMarker = await page.evaluate((target) => {
    const markers = Array.from(
      document.querySelectorAll<HTMLElement>('.sequence-map-topology-marker')
    ).map((el) => ({
      key: el.dataset.marker ?? '',
      value: Number(getComputedStyle(el).getPropertyValue('--sequence-map-topology-marker-value')),
    }));
    let best: { key: string; value: number } | null = null;
    for (const m of markers) {
      if (!Number.isFinite(m.value)) continue;
      if (!best || Math.abs(m.value - target) < Math.abs(best.value - target)) best = m;
    }
    return best && Math.abs(best.value - target) <= 6 ? best.key : null;
  }, value);

  const slider = page.locator('[data-testid="sequence-map-topology-slider"]');
  if (nearestMarker) {
    await page.locator(`.sequence-map-topology-marker[data-marker="${nearestMarker}"]`).click();
    await expect
      .poll(() =>
        page
          .locator('[data-testid="sequence-minimap-shape-control"]')
          .getAttribute('data-topology-stop')
      )
      .toBe(nearestMarker);
    return;
  }

  const thumb = page.locator('[data-testid="sequence-map-topology-thumb"]');
  const sliderBox = await slider.boundingBox();
  const thumbBox = await thumb.boundingBox();
  expect(sliderBox, 'topology slider must be measurable before thumb drag').not.toBeNull();
  expect(thumbBox, 'topology thumb must be measurable before thumb drag').not.toBeNull();
  const normalized = Math.max(0, Math.min(100, value)) / 100;
  const targetY =
    sliderBox!.y + Math.max(1, Math.min(sliderBox!.height - 1, normalized * sliderBox!.height));
  const x = sliderBox!.x + sliderBox!.width / 2;
  await page.mouse.move(thumbBox!.x + thumbBox!.width / 2, thumbBox!.y + thumbBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, targetY, { steps: 2 });
  await page.mouse.up();
}

async function dragHandleWithLiveWebglAssertions(
  page: Page,
  testId: string,
  deltaX: number,
  deltaY: number,
  label: string
): Promise<void> {
  const handleBox = await page.locator(`[data-testid="${testId}"]`).boundingBox();
  expect(handleBox, `${label}: resize handle must be measurable`).not.toBeNull();
  const startX = handleBox!.x + handleBox!.width / 2;
  const startY = handleBox!.y + handleBox!.height / 2;
  await page.mouse.move(startX, startY);
  await expect
    .poll(
      async () => {
        const health = await webglMapCanvasHealth(page);
        return health.colorBucketCount > 2 && health.contentMinorityPixels > 20;
      },
      { timeout: 15_000, message: `${label}: WebGL map never painted BEFORE the drag started` }
    )
    .toBe(true);

  await page.mouse.down();
  try {
    const steps = 8;
    for (let step = 1; step <= steps; step += 1) {
      await page.mouse.move(startX + (deltaX * step) / steps, startY + (deltaY * step) / steps);
      assertWebglMapCanvasPainted(
        await webglMapCanvasHealth(page),
        `${label}: WebGL map must stay painted during drag step ${step}`
      );
    }
  } finally {
    await page.mouse.up();
  }
}

function frameSummary(frame: SequenceToggleFrame): string {
  return JSON.stringify({
    t: Number(frame.t.toFixed(1)),
    visibility: frame.visibility,
    sequenceHeight: Number(frame.sequenceHeight.toFixed(1)),
    mapHeight: Number(frame.mapHeight.toFixed(1)),
    mapType: frame.mapType,
    canvas: `${frame.canvasCssWidth}x${frame.canvasCssHeight}/${frame.canvasBackingWidth}x${frame.canvasBackingHeight}`,
    contentMinorityPixels: frame.contentMinorityPixels,
    contentBucketCount: frame.contentBucketCount,
    opaquePixels: frame.opaquePixels,
  });
}

test('Visibility and map-shape toggles drive the real sequence/map layout', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);

  await openWorkspaceSequence(page, workspace.gbFile);

  await expect(page.locator('[data-testid="sequence-view-mode-1d"]')).toHaveCount(0);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect(page.locator('[data-testid="webgl-sync-lock-toggle"]')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(page.locator('[data-testid="webgl-sync-lock-toggle"]')).toHaveText(
    /Scroll sync\s*Off/
  );
  const scrollSyncStyleBeforeHover = await page
    .locator('[data-testid="webgl-sync-lock-toggle"]')
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        backgroundColor: style.backgroundColor,
        backdropFilter: style.backdropFilter,
        borderTopWidth: style.borderTopWidth,
        boxShadow: style.boxShadow,
      };
    });
  expect(scrollSyncStyleBeforeHover.borderTopWidth).toBe('0px');
  expect(scrollSyncStyleBeforeHover.boxShadow).toBe('none');
  const glassAlpha = scrollSyncStyleBeforeHover.backgroundColor.match(/,\s*([\d.]+)\)$/);
  expect(glassAlpha).not.toBeNull();
  expect(Number(glassAlpha?.[1])).toBeGreaterThan(0.5);
  expect(Number(glassAlpha?.[1])).toBeLessThan(1);
  expect(scrollSyncStyleBeforeHover.backdropFilter).toContain('blur(');
  await page.locator('[data-testid="webgl-sync-lock-toggle"]').click();
  await expect(page.locator('[data-testid="webgl-sync-lock-toggle"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.locator('[data-testid="webgl-sync-lock-toggle"]')).toHaveText(
    /Scroll sync\s*On/
  );
  await page.locator('[data-testid="webgl-sync-lock-toggle"]').click();
  await expect(page.locator('[data-testid="webgl-sync-lock-toggle"]')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(page.locator('[data-testid="webgl-sync-lock-toggle"]')).toHaveText(
    /Scroll sync\s*Off/
  );

  await expect
    .poll(
      async () => {
        await selectMapPlacement(page, 'bottom').catch(() => undefined);
        return (await mapControlGeometryReport(page)).topologyMode;
      },
      { timeout: 15_000, intervals: [500] }
    )
    .toBe('shape');
  await page.setViewportSize({ width: 1600, height: 800 });
  const circularControlGeometry = await mapControlGeometryReport(page);
  expect(
    circularControlGeometry.zoomCorner,
    'zoom corner control must be measurable'
  ).not.toBeNull();
  expect(
    circularControlGeometry.topologyCorner,
    'topology corner control must be measurable'
  ).not.toBeNull();
  expect(
    circularControlGeometry.shapeControl,
    'circular topology should show the lower-left topology slider'
  ).not.toBeNull();
  expect(
    circularControlGeometry.topologySlider,
    'topology slider must be measurable'
  ).not.toBeNull();
  expect(circularControlGeometry.topologySliderOrientation).toBe('vertical');
  expect(Number(circularControlGeometry.topologySliderValue)).toBeGreaterThanOrEqual(0);
  expect(Number(circularControlGeometry.topologySliderValue)).toBeLessThanOrEqual(100);
  expect(circularControlGeometry.topologySliderValueText).not.toBeNull();
  expect(['circular', 'stadium', 'linear', 'intermediate']).toContain(
    circularControlGeometry.topologyStop
  );
  expect(circularControlGeometry.topologyMode).toBe('shape');
  expect(['true', 'false']).toContain(circularControlGeometry.topologyAtPreset);
  expect(['circular', 'stadium', 'linear', 'intermediate']).toContain(
    circularControlGeometry.topologySelectionShape
  );
  expect(
    circularControlGeometry.topologyRailSegments.map((segment) => segment.key),
    'topology rail should be physically split around preset glyphs instead of painted under them'
  ).toEqual(['circular-stadium', 'stadium-linear']);
  expect(
    circularControlGeometry.topologyRailSegments.map((segment) => segment.style),
    'only the topology handoff into linear mode should use the dashed rail style'
  ).toEqual(['solid', 'dashed']);
  expect(
    circularControlGeometry.topologyRailSegments.map((segment) => segment.strokeWidth),
    'topology rail segments should share the same narrow vertical stroke'
  ).toEqual(['3px', '3px']);
  expect(
    topologyRailGlyphClearance(circularControlGeometry).overlapsGlyph,
    'the rail must not run beneath a hollow preset glyph'
  ).toBe(false);
  expect(
    topologyRailGlyphClearance(circularControlGeometry).maxGapPx,
    'the rail must stop AT each glyph perimeter, not be clipped far back from it'
  ).toBeLessThanOrEqual(4);
  expect(
    circularControlGeometry.topologyMarkers.map((marker) => marker.key),
    'topology slider should expose all shape stops'
  ).toEqual(['circular', 'stadium', 'linear']);
  const topologyShell = circularControlGeometry.shapeControl!;
  expect(
    topologyShell.bottom - topologyShell.top,
    'the three-stop control should be compact'
  ).toBeLessThanOrEqual(132);
  for (const marker of circularControlGeometry.topologyMarkers) {
    expect(marker.top, `glass must extend above the ${marker.key} icon`).toBeGreaterThanOrEqual(
      topologyShell.top + 2
    );
    expect(marker.bottom, `glass must extend below the ${marker.key} icon`).toBeLessThanOrEqual(
      topologyShell.bottom - 2
    );
  }
  expect(
    circularControlGeometry.topologyMarkers.every((marker) => marker.iconShape === 'hollow'),
    'circularity glyphs should use one hollow plasmid outline style'
  ).toBe(true);
  expect(
    circularControlGeometry.topologyOccluderCount,
    'glyphs must never paint an occluder disc: it would hide the thumb passing behind them'
  ).toBe(0);
  expect(
    circularControlGeometry.legacyShapeToggleCount,
    'the old circular/linear segmented topology toggle should not render'
  ).toBe(0);
  expect(circularControlGeometry.topologyControlBackgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(
    circularControlGeometry.topologyControlBackgroundLuminance,
    'light-mode topology shell should be a readable glass mask over annotations'
  ).not.toBeNull();
  expect(circularControlGeometry.topologyControlBackgroundLuminance!).toBeGreaterThan(190);
  expect(circularControlGeometry.topologyControlBorderTopWidth).toBe('0px');
  expect(circularControlGeometry.topologyControlBoxShadow).toBe('none');
  expect(circularControlGeometry.topologyThumbFill).not.toBe('rgba(0, 0, 0, 0)');
  expect(
    circularControlGeometry.topologyThumbFillAlpha,
    'topology thumb should be a subtle translucent fill'
  ).not.toBeNull();
  expect(circularControlGeometry.topologyThumbFillAlpha!).toBeGreaterThanOrEqual(0.2);
  expect(circularControlGeometry.topologyThumbFillAlpha!).toBeLessThanOrEqual(0.31);
  expect(
    circularControlGeometry.topologyThumbOpacity,
    'the thumb must NEVER fade out — not at a preset, not anywhere (E2E-1156)'
  ).toBe('1');
  expect(
    circularControlGeometry.topologyThumbStroke,
    'topology thumb must be a fill with no stroked outline (SVG stroke-width defaults to 1px even when nothing paints, so assert `stroke`)'
  ).toBe('none');
  expect(
    circularControlGeometry.topologyMarkers.every(
      (marker) => Number(marker.markerZIndex) > Number(circularControlGeometry.topologyCanvasZIndex)
    ),
    'glyph strokes must paint above the thumb, so the thumb reads as a uniform field behind them'
  ).toBe(true);
  const activeInitialMarker = circularControlGeometry.topologyMarkers.find(
    (marker) => marker.active === 'true'
  );
  const inactiveInitialMarker = circularControlGeometry.topologyMarkers.find(
    (marker) => marker.active === 'false'
  );
  expect(activeInitialMarker?.color).not.toBe(inactiveInitialMarker?.color);
  expect(circularControlGeometry.scrollSyncBorderTopWidth).toBe('0px');
  expect(circularControlGeometry.scrollSyncBoxShadow).toBe('none');
  expect(
    Math.abs(
      circularControlGeometry.zoomCorner!.bottom - circularControlGeometry.zoomControl!.bottom
    ),
    'zoom should be anchored inside the lower-right corner control'
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(
      circularControlGeometry.topologyCorner!.bottom - circularControlGeometry.shapeControl!.bottom
    ),
    'topology should be anchored inside the lower-left corner control'
  ).toBeLessThanOrEqual(2);
  expect(
    circularControlGeometry.zoomControl!.left,
    'zoom should sit to the right of the topology slider'
  ).toBeGreaterThan(circularControlGeometry.shapeControl!.right + 24);
  expect(circularControlGeometry.zoomControlTransparent).toBe(false);
  expect(circularControlGeometry.zoomControlBoxless).toBe(true);
  expect(circularControlGeometry.zoomControlBackgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(
    circularControlGeometry.zoomControlBackgroundLuminance,
    'light-mode zoom shell should stay light enough to read over map annotations'
  ).not.toBeNull();
  expect(circularControlGeometry.zoomControlBackgroundLuminance!).toBeGreaterThan(190);
  expect(circularControlGeometry.zoomControlBorderTopWidth).toBe('0px');
  expect(parseFloat(circularControlGeometry.zoomControlBorderRadius ?? '0')).toBeGreaterThanOrEqual(
    8
  );
  expect(circularControlGeometry.zoomControlBoxShadow).toBe('none');
  expect(circularControlGeometry.zoomSliderRole).toBe('slider');
  expect(circularControlGeometry.zoomSliderOrientation).toBe('vertical');
  expect(circularControlGeometry.zoomSliderClassName).toContain('map-pane-zoom-slider');
  expect(circularControlGeometry.zoomSliderTrackWidth).toBe('3px');
  expect(
    circularControlGeometry.zoomSliderFillCount,
    'zoom rail must stay a single neutral line, with no value-dependent colored fill layer'
  ).toBe(0);
  expect(circularControlGeometry.zoomThumb, 'custom zoom thumb must be measurable').not.toBeNull();
  expect(
    circularControlGeometry.zoomThumb!.right - circularControlGeometry.zoomThumb!.left,
    'zoom thumb should use the same larger translucent circular dragger language as topology'
  ).toBeGreaterThanOrEqual(18);
  expect(
    circularControlGeometry.zoomThumb!.bottom - circularControlGeometry.zoomThumb!.top,
    'zoom thumb should use the same larger translucent circular dragger language as topology'
  ).toBeGreaterThanOrEqual(18);
  expect(circularControlGeometry.zoomThumbBackgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(circularControlGeometry.zoomThumbBackgroundAlpha).not.toBeNull();
  expect(circularControlGeometry.zoomThumbBackgroundAlpha!).toBeGreaterThanOrEqual(0.2);
  expect(circularControlGeometry.zoomThumbBackgroundAlpha!).toBeLessThanOrEqual(0.34);
  expect(circularControlGeometry.zoomThumbBorderTopWidth).toBe('0px');
  expect(parseFloat(circularControlGeometry.zoomDisplayFontSize ?? '0')).toBeGreaterThanOrEqual(
    10.5
  );
  expect(circularControlGeometry.zoomStepButtons).toHaveLength(2);
  const [zoomInButton, zoomOutButton] = circularControlGeometry.zoomStepButtons;
  expect(zoomInButton?.color).toBe(zoomOutButton?.color);
  expect(zoomInButton?.glyphWidth).toBe(zoomOutButton?.glyphWidth);
  expect(zoomInButton?.glyphHeight).toBe(zoomOutButton?.glyphHeight);
  expect(zoomInButton?.glyphBeforeWidth).toBe(zoomOutButton?.glyphBeforeWidth);
  expect(zoomInButton?.glyphBeforeHeight).toBe(zoomOutButton?.glyphBeforeHeight);
  expect(zoomInButton?.glyphAfterDisplay).not.toBe('none');
  expect(zoomOutButton?.glyphAfterDisplay).toBe('none');
  expect(
    Math.abs(
      (circularControlGeometry.zoomThumb!.left + circularControlGeometry.zoomThumb!.right) / 2 -
        (circularControlGeometry.zoomSlider!.left + circularControlGeometry.zoomSlider!.right) / 2
    ),
    'custom vertical zoom thumb should stay centered on the track'
  ).toBeLessThanOrEqual(0.75);
  await expect.poll(async () => (await viewerHeights(page)).sequence).toBeGreaterThan(100);
  await expect.poll(async () => (await viewerHeights(page)).map).toBeGreaterThan(100);
  await expect(page.locator('[data-testid="circular-camera-tuning-panel"]')).toHaveCount(0);
  await expect
    .poll(async () =>
      page.evaluate(
        () => typeof (window as unknown as DesktopTestWindow).__dnaforgeCircularCameraTuningReadback
      )
    )
    .toBe('undefined');

  await setRangeValue(page, 'sequence-pane-zoom-slider', 90);
  await expect
    .poll(async () => (await readTabViewState(page, workspace.gbFile))?.sequenceViewportZoomLevel)
    .toBe(90);

  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
            ?.getWebglCameraZoom
      )
    )
    .toBe('function');
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const bounds = (
          window as unknown as DesktopTestWindow
        ).__test.workspaceViewer.getWebglCameraZoomBounds?.();
        return bounds != null && bounds.max > bounds.min;
      })
    )
    .toBe(true);
  const circularZoomBounds = (await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoomBounds()
  )) as WebglZoomBoundsForTest;
  const circularTargetZoom = Math.min(2, circularZoomBounds.max * 0.8);
  expect(circularTargetZoom).toBeGreaterThan(circularZoomBounds.min);
  const circularSliderValue = mapZoomSliderValue(circularTargetZoom, circularZoomBounds);
  const circularSliderClick = await setMapZoomSliderValue(page, circularSliderValue);
  expect(Math.abs(circularSliderClick.value - circularSliderValue)).toBeLessThanOrEqual(
    circularSliderClick.cssPixelStep
  );
  const circularZoomPixelTolerance =
    Math.max(
      Math.abs(
        circularTargetZoom -
          mapZoomFromSliderValue(
            circularSliderValue - circularSliderClick.cssPixelStep,
            circularZoomBounds
          )
      ),
      Math.abs(
        mapZoomFromSliderValue(
          circularSliderValue + circularSliderClick.cssPixelStep,
          circularZoomBounds
        ) - circularTargetZoom
      )
    ) + 1e-6;
  await expect
    .poll(async () =>
      page.evaluate(
        (expectedZoom) =>
          Math.abs(
            (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom() -
              expectedZoom
          ),
        circularTargetZoom
      )
    )
    .toBeLessThanOrEqual(circularZoomPixelTolerance);
  await expect
    .poll(async () =>
      Math.abs(
        Number((await readTabViewState(page, workspace.gbFile))?.sequenceWebglZoom) -
          circularTargetZoom
      )
    )
    .toBeLessThanOrEqual(circularZoomPixelTolerance);
  const circularCameraZoom = (await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
  )) as number;

  await page.locator('[data-testid="sequence-renderer-visibility-sequence"]').click();
  await expect(
    page.locator('[data-testid="sequence-renderer-visibility-sequence"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('hidden');
  await expect.poll(async () => (await viewerHeights(page)).map).toBe(0);
  await expect(page.locator('[data-testid="sequence-map-placement-toggle"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toBeVisible();
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toHaveAttribute(
    'data-active',
    'false'
  );
  await expect(page.locator('[data-testid="sequence-map-placement-vertical"]')).toHaveAttribute(
    'data-active',
    'false'
  );
  const sequenceOnlySidebar = await sidebarControlGeometryReport(page);
  expect(sequenceOnlySidebar.displayTop).toBeGreaterThan(0);
  expect(sequenceOnlySidebar.toolsTop).toBeGreaterThan(sequenceOnlySidebar.displayTop);
  expect(
    sequenceOnlySidebar.viewTop,
    'the View selector itself should live below the ordinary toolbar controls'
  ).toBeGreaterThanOrEqual(sequenceOnlySidebar.toolsBottom - 1);
  expect(
    sequenceOnlySidebar.viewTop - sequenceOnlySidebar.toolsBottom,
    'the View selector should sit immediately below Tools, not at the bottom of the sidebar'
  ).toBeLessThanOrEqual(2);

  await page.locator('[data-testid="sequence-renderer-visibility-map"]').click();
  await expect(page.locator('[data-testid="sequence-renderer-visibility-map"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect.poll(async () => (await viewerHeights(page)).sequence).toBe(0);
  await expect.poll(async () => (await viewerHeights(page)).map).toBeGreaterThan(300);
  await expect
    .poll(async () => {
      const sizing = await webglMapSizing(page);
      return (
        Number.isFinite(sizing.geometryHeight) &&
        sizing.geometryHeight >= MIN_STADIUM_GEOMETRY_HEIGHT_FOR_TEST
      );
    })
    .toBe(true);
  const mapOnlyControlGeometry = await mapControlGeometryReport(page);
  expect(mapOnlyControlGeometry.topologyMode).toBe('topology');
  expect(mapOnlyControlGeometry.topologyMarkers.map((marker) => marker.key)).toEqual([
    'circular',
    'linear',
  ]);

  await dragTopologyThumbToValue(page, 0);
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('circular');
  const mapOnlyCircularShape = await waitForRenderedWebglShape(page, { morphAtLeast: 0.95 });
  expect(mapOnlyCircularShape.frameMorph).not.toBeNull();
  expect(mapOnlyCircularShape.frameMorph!).toBeGreaterThan(0.95);
  expect(mapOnlyCircularShape.dimsStraightLength).not.toBeNull();
  expect(
    mapOnlyCircularShape.dimsStraightLength!,
    'map-only circular preset must render as a plasmid circle, not a stadium'
  ).toBeLessThan(6);

  await dragTopologyThumbToValue(page, 100);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('linear');
  const mapOnlyLinearGeometry = await mapControlGeometryReport(page);
  expect(mapOnlyLinearGeometry.topologyStop).toBe('linear');
  expect(mapOnlyLinearGeometry.topologySelectionShape).toBe('linear');
  expect(mapOnlyLinearGeometry.topologyAtPreset).toBe('true');

  await enterSplitView(page);
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toBeVisible();
  await expect(page.locator('[data-testid="sequence-map-placement-vertical"]')).toBeVisible();
  const splitSidebar = await sidebarControlGeometryReport(page);
  expect(
    Math.abs(splitSidebar.displayTop - sequenceOnlySidebar.displayTop),
    'entering Split must not push the Display controls down'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(splitSidebar.displayBottom - sequenceOnlySidebar.displayBottom),
    'entering Split must not resize the Display controls'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(splitSidebar.toolsTop - sequenceOnlySidebar.toolsTop),
    'entering Split must not push the Tools controls down'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(splitSidebar.toolsBottom - sequenceOnlySidebar.toolsBottom),
    'entering Split must not resize the Tools controls'
  ).toBeLessThanOrEqual(1);
  expect(
    splitSidebar.viewTop,
    'the whole View section should sit below Tools'
  ).toBeGreaterThanOrEqual(splitSidebar.toolsBottom - 1);
  expect(
    splitSidebar.viewTop - splitSidebar.toolsBottom,
    'the whole View section should be directly below Tools'
  ).toBeLessThanOrEqual(2);
  expect(
    splitSidebar.visibilityTop,
    'the Sequence/Map/Split selector should be part of the View section'
  ).toBeGreaterThanOrEqual(splitSidebar.toolsBottom - 1);
  expect(
    splitSidebar.placementTop,
    'split placement controls should be present in the View section'
  ).not.toBeNull();
  expect(
    splitSidebar.placementTop!,
    'split placement buttons should sit inside the View selector, not in a sub-view below it'
  ).toBeLessThanOrEqual(splitSidebar.visibilityBottom + 1);
  expect(splitSidebar.placementBottom).not.toBeNull();
  expect(splitSidebar.placementBottom!).toBeLessThanOrEqual(splitSidebar.viewBottom + 1);
  const sidebarIconGeometry = await sidebarViewIconGeometryReport(page);
  for (const icon of sidebarIconGeometry) {
    expect(
      icon.width,
      `${icon.testId} SVG drawing must fill the sidebar button width`
    ).toBeGreaterThanOrEqual(20);
    expect(
      icon.height,
      `${icon.testId} SVG drawing must fill the sidebar button height`
    ).toBeGreaterThanOrEqual(18);
  }
  await expect.poll(async () => (await viewerHeights(page)).sequence).toBeGreaterThan(100);
  await expect.poll(async () => (await viewerHeights(page)).map).toBeGreaterThan(100);

  await dragTopologyThumbToValue(page, 50);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('circular');
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('stadium');
  let shapeGeometry = await mapControlGeometryReport(page);
  expect(shapeGeometry.topologyAtPreset).toBe('true');
  expect(shapeGeometry.topologySelectionShape).toBe('stadium');
  expect(shapeGeometry.topologyThumb, 'stadium selection must be measurable').not.toBeNull();
  const activeStadiumMarker = shapeGeometry.topologyMarkers.find(
    (marker) => marker.key === 'stadium'
  );
  expect(activeStadiumMarker?.active).toBe('true');
  expect(shapeGeometry.topologyOccluderCount).toBe(0);
  expect(
    shapeGeometry.topologyThumbOpacity,
    'the thumb must stay visible AT a preset stop — hiding it was never asked for (E2E-1156)'
  ).toBe('1');
  const stadiumCoverage = topologyThumbCoversGlyph(shapeGeometry, 'stadium');
  expect(
    stadiumCoverage.covers,
    'the thumb must fully contain the glyph so the whole icon reads as one consistent colour'
  ).toBe(true);
  expect(
    stadiumCoverage.minOutsetPx,
    'the thumb should extend a few px past the glyph perimeter, concentrically'
  ).toBeGreaterThanOrEqual(2);
  expect(stadiumCoverage.maxOutsetPx).toBeLessThanOrEqual(9);
  expect(
    Number(activeStadiumMarker?.markerZIndex) > Number(shapeGeometry.topologyCanvasZIndex),
    'the glyph stroke paints on top of the thumb field'
  ).toBe(true);
  expect(topologyRailGlyphClearance(shapeGeometry).overlapsGlyph).toBe(false);
  expect(
    shapeGeometry.topologyThumb!.right - shapeGeometry.topologyThumb!.left,
    'the thumb morphs to the stadium silhouette: wider than it is tall'
  ).toBeGreaterThan(shapeGeometry.topologyThumb!.bottom - shapeGeometry.topologyThumb!.top);
  await page.locator('.sequence-map-topology-marker[data-marker="circular"]').hover();
  await expect
    .poll(
      async () => {
        const hoverGeometry = await mapControlGeometryReport(page);
        const hoveredCircleMarker = hoverGeometry.topologyMarkers.find(
          (marker) => marker.key === 'circular'
        );
        const activeHoverMarker = hoverGeometry.topologyMarkers.find(
          (marker) => marker.active === 'true'
        );
        return (
          hoveredCircleMarker?.active === 'false' &&
          hoveredCircleMarker?.color === activeHoverMarker?.color
        );
      },
      {
        message: 'hovering an inactive preset should turn only the icon green',
      }
    )
    .toBe(true);
  await dragTopologyThumbToValue(page, 25);
  await expect(page.getByTestId('sequence-minimap-shape-control')).toHaveAttribute(
    'data-topology-stop',
    'intermediate'
  );
  const thickGeometryHeight = Number(
    await page
      .locator('[data-testid="sequence-minimap"]')
      .getAttribute('data-webgl-geometry-height')
  );
  const topBottomThickShape = await waitForRenderedWebglShape(page, {
    morphAtMost: 0.001,
    geometryHeight: thickGeometryHeight,
  });
  expect(topBottomThickShape.stateMorph).toBeLessThanOrEqual(0.001);
  expect(topBottomThickShape.frameMorph).not.toBeNull();
  expect(topBottomThickShape.frameMorph!).toBeLessThanOrEqual(0.001);
  expect(topBottomThickShape.frameGeometryHeight).toBeCloseTo(
    overviewFittedGeometryHeight(thickGeometryHeight, topBottomThickShape),
    0
  );
  expect(
    topBottomThickShape.dimsStraightLength,
    'thick stadium drag must create rendered straight stadium segments'
  ).not.toBeNull();
  expect(topBottomThickShape.dimsStraightLength!).toBeGreaterThan(40);
  await expect
    .poll(async () =>
      Number(
        await page.locator('[data-testid="sequence-minimap"]').getAttribute('data-morph-to-circle')
      )
    )
    .toBeLessThanOrEqual(0.001);

  await dragTopologyThumbToValue(page, 32);
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('intermediate');
  shapeGeometry = await mapControlGeometryReport(page);
  expect(shapeGeometry.topologyAtPreset).toBe('false');
  expect(shapeGeometry.topologySelectionShape).toBe('intermediate');
  expect(
    shapeGeometry.topologyMarkers.filter((marker) => marker.active === 'true'),
    'overlap with a hollow glyph should not semantically snap the control'
  ).toHaveLength(0);
  expect(
    shapeGeometry.topologyThumbOpacity,
    'passing the thumb over a glyph must not fade it — the glyph sits on the field, unchanged'
  ).toBe('1');
  expect(
    shapeGeometry.topologyMarkers.every((marker) => marker.iconShape === 'hollow'),
    'the glyph keeps its own single colour while the thumb passes behind it'
  ).toBe(true);
  expect(topologyRailGlyphClearance(shapeGeometry).overlapsGlyph).toBe(false);

  await dragTopologyThumbToValue(page, 38);
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('intermediate');
  shapeGeometry = await mapControlGeometryReport(page);
  expect(shapeGeometry.topologyAtPreset).toBe('false');
  expect(shapeGeometry.topologyThumbOpacity).toBe('1');
  expect(shapeGeometry.topologySelectionShape).toBe('intermediate');
  expect(
    shapeGeometry.topologyMarkers.filter((marker) => marker.active === 'true'),
    'intermediate circularity positions should not highlight a preset'
  ).toHaveLength(0);
  expect(
    shapeGeometry.topologyThumb,
    'intermediate selection morph must be measurable'
  ).not.toBeNull();
  const intermediateThumbWidth =
    shapeGeometry.topologyThumb!.right - shapeGeometry.topologyThumb!.left;
  const intermediateThumbHeight =
    shapeGeometry.topologyThumb!.bottom - shapeGeometry.topologyThumb!.top;
  expect(
    intermediateThumbWidth,
    'intermediate circularity thumb should retain stadium width instead of snapping to a dot'
  ).toBeGreaterThan(intermediateThumbHeight);
  expect(intermediateThumbWidth).toBeGreaterThanOrEqual(25);
  expect(
    intermediateThumbHeight,
    'intermediate circularity thumb sits between the circle and stadium silhouettes'
  ).toBeGreaterThan(18);
  expect(intermediateThumbHeight).toBeLessThan(24);
  expect(topologyRailGlyphClearance(shapeGeometry).overlapsGlyph).toBe(false);

  await dragTopologyThumbToValue(page, 50);
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('stadium');
  shapeGeometry = await mapControlGeometryReport(page);
  expect(shapeGeometry.topologyAtPreset).toBe('true');
  expect(shapeGeometry.topologySelectionShape).toBe('stadium');
  expect(shapeGeometry.topologyThumb, 'thin stadium selection must be measurable').not.toBeNull();
  expect(
    shapeGeometry.topologyThumb!.right - shapeGeometry.topologyThumb!.left,
    'thin stadium preset highlight should widen to the stadium glyph'
  ).toBeGreaterThan(shapeGeometry.topologyThumb!.bottom - shapeGeometry.topologyThumb!.top);
  expect(
    shapeGeometry.topologyThumbOpacity,
    'thin stadium preset must keep the thumb visible behind the glyph'
  ).toBe('1');
  expect(topologyThumbCoversGlyph(shapeGeometry, 'stadium').covers).toBe(true);
  const thinGeometryHeight = Number(
    await page
      .locator('[data-testid="sequence-minimap"]')
      .getAttribute('data-webgl-geometry-height')
  );
  const topBottomThinShape = await waitForRenderedWebglShape(page, {
    straightLengthAtLeast: 40,
    geometryHeight: thinGeometryHeight,
  });
  expect(topBottomThinShape.frameGeometryHeight).toBeCloseTo(
    overviewFittedGeometryHeight(thinGeometryHeight, topBottomThinShape),
    0
  );
  expect(topBottomThinShape.stateGeometryHeight).toBeGreaterThanOrEqual(
    MIN_STADIUM_GEOMETRY_HEIGHT_FOR_TEST
  );
  expect(topBottomThinShape.dimsStraightLength).not.toBeNull();
  expect(topBottomThinShape.dimsStraightLength!).toBeGreaterThan(40);
  expect(topBottomThinShape.dimsHeight).not.toBeNull();
  expect(topBottomThickShape.dimsHeight).not.toBeNull();
  expect(
    thinGeometryHeight,
    'thin stadium should use less geometry height than thick stadium'
  ).toBeLessThan(thickGeometryHeight);
  expect(thinGeometryHeight).toBeGreaterThanOrEqual(MIN_STADIUM_GEOMETRY_HEIGHT_FOR_TEST);
  expect(
    topBottomThinShape.dimsHeight!,
    'thin stadium rendered track should stay visibly thick at the minimum preset'
  ).toBeGreaterThanOrEqual(80);
  expect(
    topBottomThinShape.dimsHeight!,
    'thin stadium drag must shrink the rendered WebGL stadium, not just the DOM state'
  ).toBeLessThan(topBottomThickShape.dimsHeight! - 40);

  await selectMapPlacement(page, 'right');
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => surfaceLayoutReport(page))
    .toMatchObject({ orientation: 'horizontal', placement: 'right' });
  let sideBySideControlGeometry = await mapControlGeometryReport(page);
  expect(sideBySideControlGeometry.topologyMode).toBe('topology');
  expect(
    sideBySideControlGeometry.topologyMarkers.map((marker) => marker.key),
    'side-by-side uses a topology-only control, not the full stadium shape slider'
  ).toEqual(['circular', 'linear']);
  await dragTopologyThumbToValue(page, 38);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('circular');
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('circular');
  const sideBySideThickShape = await waitForRenderedWebglShape(page, { morphAtLeast: 0.95 });
  expect(sideBySideThickShape.frameMorph).not.toBeNull();
  expect(sideBySideThickShape.frameMorph!).toBeGreaterThan(0.95);
  expect(sideBySideThickShape.dimsStraightLength).not.toBeNull();
  expect(
    sideBySideThickShape.dimsStraightLength!,
    'side-by-side circular topology should not expose hidden stadium shape stops'
  ).toBeLessThan(6);
  await dragTopologyThumbToValue(page, 100);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('linear');
  sideBySideControlGeometry = await mapControlGeometryReport(page);
  expect(sideBySideControlGeometry.topologyStop).toBe('linear');
  expect(sideBySideControlGeometry.topologyAtPreset).toBe('true');

  await selectMapPlacement(page, 'bottom');
  await expect(page.locator('[data-testid="sequence-map-placement-vertical"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => surfaceLayoutReport(page))
    .toMatchObject({ orientation: 'vertical', placement: 'bottom' });

  await setTopologySliderValue(page, 0);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('circular');
  await expect
    .poll(() =>
      page
        .locator('[data-testid="sequence-minimap-shape-control"]')
        .getAttribute('data-topology-stop')
    )
    .toBe('circular');
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglSetViewOffset?.(0.49);
    (window as unknown as DesktopTestWindow).__webglFireCameraChange?.('scroll');
  });
  await setTopologySliderValue(page, 100);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('linear');
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect(page.locator('[data-testid="sequence-minimap"] canvas').first()).toBeVisible();
  await waitForStable(
    page,
    () => {
      const bounds = (
        window as unknown as DesktopTestWindow
      ).__test.workspaceViewer.getWebglCameraZoomBounds?.();
      return Number.isFinite(bounds?.max) ? bounds.max : Number.NaN;
    },
    { stableFrames: 8, timeout: 15_000 }
  );
  await expect(page.locator('[data-testid="map-pane-zoom-slider"]')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglFireCameraChange?.('scroll');
  });
  await expect
    .poll(
      async () => {
        const state = await readTabViewState(page, workspace.gbFile);
        const center = Number(state?.sequenceWebglCenterBp);
        const length = await page.evaluate(() =>
          (window as unknown as DesktopTestWindow).__test.workspaceViewer.getSequenceLength()
        );
        if (!Number.isFinite(center) || !Number.isFinite(length)) {
          return Number.POSITIVE_INFINITY;
        }
        return Math.abs(center - (length + 1) / 2);
      },
      {
        message:
          'switching a circular sequence into the linear WebGL map should center the full plasmid instead of preserving an edge-biased offset',
      }
    )
    .toBeLessThan(3);

  const linearControlGeometry = await mapControlGeometryReport(page);
  expect(
    linearControlGeometry.shapeControl,
    'linear topology should keep the lower-left topology slider visible'
  ).not.toBeNull();
  expect(linearControlGeometry.topologyStop).toBe('linear');
  expect(linearControlGeometry.topologyAtPreset).toBe('true');
  expect(linearControlGeometry.topologySelectionShape).toBe('linear');
  expect(Number(linearControlGeometry.topologySliderValue)).toBeGreaterThanOrEqual(92);
  expect(linearControlGeometry.topologySliderValueText).toBe('Linear map');
  expect(linearControlGeometry.legacyShapeToggleCount).toBe(0);
  expect(linearControlGeometry.zoomSliderClassName).toContain('map-pane-zoom-slider');
  expect(linearControlGeometry.zoomSliderRole).toBe('slider');
  expect(linearControlGeometry.zoomSliderOrientation).toBe('vertical');
  expect(linearControlGeometry.zoomControlTransparent).toBe(false);
  expect(
    Math.abs(linearControlGeometry.zoomCorner!.right - circularControlGeometry.zoomCorner!.right)
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(linearControlGeometry.zoomCorner!.bottom - circularControlGeometry.zoomCorner!.bottom)
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      linearControlGeometry.topologyCorner!.left - circularControlGeometry.topologyCorner!.left
    ),
    'linear topology must not move the topology slider away from the left edge'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      linearControlGeometry.topologyCorner!.bottom - circularControlGeometry.topologyCorner!.bottom
    ),
    'linear topology must not move the topology slider off the bottom edge'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(linearControlGeometry.zoomControl!.right - circularControlGeometry.zoomControl!.right),
    'linear topology must not move the vertical zoom rail away from the right edge'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      linearControlGeometry.zoomControl!.bottom - circularControlGeometry.zoomControl!.bottom
    ),
    'linear topology must not move the bottom zoom slider when topology reaches the linear stop'
  ).toBeLessThanOrEqual(1);
  const linearCameraBefore = await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
  );
  expect(
    Math.abs(linearCameraBefore - circularCameraZoom),
    'WebGL zoom must persist across the circular→linear topology switch'
  ).toBeLessThanOrEqual(circularZoomPixelTolerance);

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const bounds = (
          window as unknown as DesktopTestWindow
        ).__test.workspaceViewer.getWebglCameraZoomBounds?.();
        return bounds != null && bounds.max > bounds.min;
      })
    )
    .toBe(true);
  const linearZoomBounds = (await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoomBounds()
  )) as WebglZoomBoundsForTest;
  expect(linearZoomBounds.max).toBeGreaterThan(linearZoomBounds.min);
  expect(
    linearZoomBounds.max,
    'test fixture should expose renderer-computed zoom bounds, not the old static 5000 fallback'
  ).toBeLessThan(MAX_WEBGL_MAP_ZOOM_FOR_TEST);

  const twentyPercentZoom = linearZoomBounds.max * 0.2;
  await page.evaluate((zoom) => {
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(zoom);
  }, twentyPercentZoom);
  await expect
    .poll(async () =>
      page.evaluate(
        (expectedZoom) =>
          Math.abs(
            (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom() -
              expectedZoom
          ),
        twentyPercentZoom
      )
    )
    .toBeLessThan(Math.max(0.1, twentyPercentZoom * 0.01));
  await expect(page.locator('[data-testid="map-pane-zoom-display"]')).toHaveText('20%');

  await page.evaluate((zoom) => {
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(zoom);
  }, linearZoomBounds.max * 0.999);
  await expect
    .poll(async () => {
      const report = await page.evaluate(() => {
        const viewer = (window as unknown as DesktopTestWindow).__test.workspaceViewer;
        return {
          zoom: viewer.getWebglCameraZoom(),
          bounds: viewer.getWebglCameraZoomBounds(),
          display: document.querySelector('[data-testid="map-pane-zoom-display"]')?.textContent,
          sliderPercent: document
            .querySelector('[data-testid="map-pane-zoom-slider"]')
            ?.getAttribute('aria-valuenow'),
        };
      });
      return {
        cameraReachedHighZoom: report.zoom >= report.bounds.max * 0.998,
        displayMatchesCamera: report.display === formatWebglMapZoom(report.zoom, report.bounds),
        sliderMatchesCamera:
          Number(report.sliderPercent) ===
          webglMapZoomToDisplaySliderPercent(report.zoom, report.bounds),
      };
    })
    .toEqual({
      cameraReachedHighZoom: true,
      displayMatchesCamera: true,
      sliderMatchesCamera: true,
    });
  await page.evaluate((zoom) => {
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(zoom);
  }, linearZoomBounds.max);
  await expect(page.locator('[data-testid="map-pane-zoom-display"]')).toHaveText('100%');
  await expect
    .poll(() => page.locator('[data-testid="map-pane-zoom-slider"]').getAttribute('aria-valuenow'))
    .toBe('100');
  await page.locator('[data-testid="map-pane-zoom-slider"]').focus();
  await page.keyboard.press('End');
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const zoom = (
          window as unknown as DesktopTestWindow
        ).__test.workspaceViewer.getWebglCameraZoom();
        const bounds = (
          window as unknown as DesktopTestWindow
        ).__test.workspaceViewer.getWebglCameraZoomBounds();
        return Math.abs(zoom - bounds.max);
      })
    )
    .toBeLessThan(linearZoomBounds.max * 0.001);
  const highZoomGeometry = await mapControlGeometryReport(page);
  expect(
    Math.abs(highZoomGeometry.zoomSlider!.left - linearControlGeometry.zoomSlider!.left),
    'map zoom slider should not drift horizontally when the zoom label gains digits'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(highZoomGeometry.zoomDisplay!.right - linearControlGeometry.zoomDisplay!.right),
    'map zoom label should have a fixed right edge'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.round(highZoomGeometry.zoomDisplay!.right - highZoomGeometry.zoomDisplay!.left),
    'map zoom label should reserve fixed width for wide values'
  ).toBe(42);

  const linearTargetZoom = Math.max(linearZoomBounds.min, Math.min(linearZoomBounds.max, 8));
  const linearSliderValue = mapZoomSliderValue(linearTargetZoom, linearZoomBounds);
  const linearSliderClick = await setMapZoomSliderValue(page, linearSliderValue);
  expect(Math.abs(linearSliderClick.value - linearSliderValue)).toBeLessThanOrEqual(
    linearSliderClick.cssPixelStep
  );
  const linearZoomPixelTolerance =
    Math.max(
      Math.abs(
        linearTargetZoom -
          mapZoomFromSliderValue(
            linearSliderValue - linearSliderClick.cssPixelStep,
            linearZoomBounds
          )
      ),
      Math.abs(
        mapZoomFromSliderValue(
          linearSliderValue + linearSliderClick.cssPixelStep,
          linearZoomBounds
        ) - linearTargetZoom
      )
    ) + 1e-6;
  await expect
    .poll(async () =>
      page.evaluate(
        (expectedZoom) =>
          Math.abs(
            (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom() -
              expectedZoom
          ),
        linearTargetZoom
      )
    )
    .toBeLessThanOrEqual(linearZoomPixelTolerance);
  await expect
    .poll(async () =>
      Math.abs(
        Number((await readTabViewState(page, workspace.gbFile))?.sequenceWebglZoom) -
          linearTargetZoom
      )
    )
    .toBeLessThanOrEqual(linearZoomPixelTolerance);

  const tabState = await readTabViewState(page, workspace.gbFile);
  expect(tabState?.sequenceRendererVisibility).toBe('both');
  expect(tabState?.sequenceMapShape).toBe('linear');
});

test('Circular sequences in linear WebGL topology split origin-spanning annotations at both ends', async ({
  page,
}) => {
  test.setTimeout(90_000);

  await openProjectFixture(page, 'circularOriginSpanningCDS');
  await page.setViewportSize({ width: 1400, height: 1000 });
  await enterSplitView(page);
  await setTopologySliderValue(page, 100);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('linear');
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect(page.locator('[data-testid="sequence-minimap"] canvas').first()).toBeVisible();

  await expect
    .poll(async () => {
      const report = await linearizedOriginSpanReport(page);
      return {
        rendererName: report.rendererName,
        feature: report.feature
          ? {
              start: report.feature.start,
              end: report.feature.end,
              displayName: report.feature.displayName,
            }
          : null,
        records: report.records.length,
      };
    })
    .toEqual({
      rendererName: 'PixiLinearRenderer',
      feature: { start: 3298, end: 678, displayName: 'sfGFP-spanning' },
      records: 2,
    });

  const report = await linearizedOriginSpanReport(page);
  expect(report.records).toHaveLength(2);
  const [leftRecord, rightRecord] = report.records;
  expect(leftRecord).toMatchObject({ id: report.feature!.id, start: 3298, end: 678 });
  expect(rightRecord).toMatchObject({ id: report.feature!.id, start: 3298, end: 678 });
  expect(leftRecord.xMax).toBeLessThan(rightRecord.xMin);
  const leftWidth = leftRecord.xMax - leftRecord.xMin;
  const rightWidth = rightRecord.xMax - rightRecord.xMin;
  expect(leftWidth).toBeGreaterThan(0);
  expect(rightWidth).toBeGreaterThan(0);
  expect(
    leftWidth / rightWidth,
    'fixture span 0..678 should render as the wider left segment, while 3298..3412 renders as the short right segment'
  ).toBeGreaterThan(4.5);
});

test('Circular sequences in linear WebGL topology preserve gaps for origin-spanning spliced annotations', async ({
  page,
}) => {
  test.setTimeout(90_000);

  await openProjectFixture(page, 'circularOriginSpanningSplicedCDS');
  await page.setViewportSize({ width: 1400, height: 1000 });
  await enterSplitView(page);
  await setTopologySliderValue(page, 100);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape'))
    .toBe('linear');
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect(page.locator('[data-testid="sequence-minimap"] canvas').first()).toBeVisible();

  await expect
    .poll(async () => {
      const report = await linearizedOriginSpanReport(page, 'OriginSpanGene');
      return {
        rendererName: report.rendererName,
        feature: report.feature
          ? {
              start: report.feature.start,
              end: report.feature.end,
              displayName: report.feature.displayName,
            }
          : null,
        records: report.records.length,
        renderWidthReady: report.renderWidth > 0,
      };
    })
    .toEqual({
      rendererName: 'PixiLinearRenderer',
      feature: { start: 450, end: 250, displayName: 'OriginSpanGene' },
      records: 2,
      renderWidthReady: true,
    });

  const report = await linearizedOriginSpanReport(page, 'OriginSpanGene');
  const [leftRecord, rightRecord] = report.records;
  expect(leftRecord.xMax).toBeLessThan(rightRecord.xMin);
  expect(
    (leftRecord.xMin - report.renderStartX) / report.renderWidth,
    'linearized spliced wrap must leave the 1..100 origin-side gap empty'
  ).toBeGreaterThan(0.08);
  expect(
    (report.renderEndX - rightRecord.xMax) / report.renderWidth,
    'linearized spliced wrap must leave the 559..603 far-end gap empty'
  ).toBeGreaterThan(0.03);
  expect(leftRecord.xMax - leftRecord.xMin).toBeGreaterThan(report.renderWidth * 0.1);
  expect(rightRecord.xMax - rightRecord.xMin).toBeGreaterThan(report.renderWidth * 0.07);
});

test('Command-dragging the WebGL map never opens the retired zoom square', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);

  await openWorkspaceSequence(page, workspace.gbFile);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await enterSplitView(page);
  await setTopologySliderValue(page, 100);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');

  const mapBox = await page
    .locator('[data-testid="sequence-minimap"] canvas')
    .first()
    .boundingBox();
  expect(
    mapBox,
    'linear-topology WebGL map canvas must be measurable before Command-drag'
  ).not.toBeNull();
  const startX = mapBox!.x + mapBox!.width * 0.35;
  const y = mapBox!.y + mapBox!.height * 0.5;

  await page.mouse.move(startX, y);
  await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
  await page.mouse.down();
  await page.mouse.move(startX + mapBox!.width * 0.25, y, { steps: 8 });

  await expect
    .poll(() => retiredZoomBoxReport(page), {
      message: 'Command-drag must not restore the deleted map zoom square',
    })
    .toEqual({ overlayCount: 0, cursorHidden: false });

  await page.mouse.up();
  await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');

  await expect
    .poll(() => retiredZoomBoxReport(page))
    .toEqual({
      overlayCount: 0,
      cursorHidden: false,
    });
});

test('Split placement controls move and resize the Sequence and Map panes', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);

  await openWorkspaceSequence(page, workspace.gbFile);
  await enterSplitView(page);
  await selectMapPlacement(page, 'bottom');
  await expect(page.locator('[data-testid="sequence-map-layout-toggle"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="sequence-map-placement-toggle"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toBeVisible();
  await expect(page.locator('[data-testid="sequence-map-placement-vertical"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.locator('[data-testid="sequence-surface-drag-handle"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="map-surface-drag-handle"]')).toHaveCount(0);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');

  await expect
    .poll(() => surfaceLayoutReport(page))
    .toMatchObject({
      orientation: 'vertical',
      placement: 'bottom',
      sameRow: false,
      sequenceBeforeMap: false,
      mapBeforeSequence: false,
      mapAboveSequence: false,
      mapBelowSequence: true,
      sequenceWide: true,
      mapWide: true,
    });
  const initialVerticalHeights = await viewerHeights(page);
  expect(initialVerticalHeights.map).toBeGreaterThan(180);
  expect(initialVerticalHeights.sequence).toBeGreaterThanOrEqual(96);
  await dragHandleWithLiveWebglAssertions(
    page,
    'sequence-minimap-resize-handle',
    0,
    200,
    'shrink initial map pane'
  );
  await expect
    .poll(async () => {
      const after = await viewerHeights(page);
      return {
        mapShrank: after.map < initialVerticalHeights.map - 160,
        sequenceGrew: after.sequence > initialVerticalHeights.sequence + 160,
      };
    })
    .toEqual({ mapShrank: true, sequenceGrew: true });
  const beforeVerticalDrag = await viewerHeights(page);
  await dragHandleWithLiveWebglAssertions(
    page,
    'sequence-minimap-resize-handle',
    0,
    -320,
    'top-bottom map pane resize'
  );
  await expect
    .poll(
      async () => {
        const after = await viewerHeights(page);
        return {
          mapGrewPastOldCap: after.map > (after.map + after.sequence) * 0.7,
          mapGrew: after.map > beforeVerticalDrag.map + 160,
          sequenceShrank: after.sequence < beforeVerticalDrag.sequence - 160,
        };
      },
      { timeout: 30_000 }
    )
    .toEqual({ mapGrewPastOldCap: true, mapGrew: true, sequenceShrank: true });

  await selectMapPlacement(page, 'right');
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => surfaceLayoutReport(page))
    .toEqual({
      orientation: 'horizontal',
      placement: 'right',
      sameRow: true,
      sequenceBeforeMap: true,
      mapBeforeSequence: false,
      mapAboveSequence: false,
      mapBelowSequence: false,
      sequenceWide: true,
      mapWide: true,
      sequenceTall: true,
      mapTall: true,
    });
  await expect
    .poll(async () => {
      const sizing = await surfacePaneMetrics(page);
      const totalWidth = sizing.sequenceWidth + sizing.mapWidth;
      return totalWidth > 0 ? Math.abs(sizing.mapWidth / totalWidth - 0.5) : 1;
    })
    .toBeLessThan(0.12);

  await expect(
    page.locator('[data-testid="sequence-viewer-container"] canvas').first()
  ).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-testid="sequence-minimap"] canvas').first()).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator('[data-testid="sequence-map-side-resize-handle"]')).toBeVisible();
  await expect
    .poll(async () => {
      const sizing = await webglMapSizing(page);
      return {
        renderPaneHeight: sizing.height > 300,
        geometryResolved: Number.isFinite(sizing.geometryHeight) && sizing.geometryHeight >= 180,
      };
    })
    .toEqual({ renderPaneHeight: true, geometryResolved: true });

  const splitZoomBounds = (await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoomBounds()
  )) as WebglZoomBoundsForTest;
  const splitZoom = splitZoomBounds.max * 0.4;
  expect(splitZoom).toBeGreaterThan(splitZoomBounds.min);
  await page.evaluate((zoom) => {
    (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(zoom);
  }, splitZoom);
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
      )
    )
    .toBeCloseTo(splitZoom, 2);
  const zoomBeforeResize = await page.evaluate(() =>
    Number((window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom())
  );

  const beforeDrag = await surfacePaneMetrics(page);
  await dragHandleWithLiveWebglAssertions(
    page,
    'sequence-map-side-resize-handle',
    -140,
    0,
    'side-by-side map pane grow'
  );

  await expect
    .poll(async () => {
      const after = await surfacePaneMetrics(page);
      return {
        mapGrew: after.mapWidth > beforeDrag.mapWidth + 70,
        sequenceShrank: after.sequenceWidth < beforeDrag.sequenceWidth - 70,
        canvasTracksPane: Math.abs(after.mapCanvasWidth - after.mapWidth) <= 4,
      };
    })
    .toEqual({ mapGrew: true, sequenceShrank: true, canvasTracksPane: true });
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
      )
    )
    .toBeCloseTo(zoomBeforeResize, 1);

  let tabState = await readTabViewState(page, workspace.gbFile);
  expect(tabState?.sequenceMapLayout).toBe('horizontal');
  expect(tabState?.sequenceMapPlacement).toBe('right');
  await expect
    .poll(async () => typeof (await readTabViewState(page, workspace.gbFile))?.sequenceMapPaneWidth)
    .toBe('number');

  await selectMapPlacement(page, 'left');
  await expect(page.locator('[data-testid="sequence-map-placement-horizontal"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => surfaceLayoutReport(page))
    .toEqual({
      orientation: 'horizontal',
      placement: 'left',
      sameRow: true,
      sequenceBeforeMap: false,
      mapBeforeSequence: true,
      mapAboveSequence: false,
      mapBelowSequence: false,
      sequenceWide: true,
      mapWide: true,
      sequenceTall: true,
      mapTall: true,
    });

  const beforeLeftDrag = await surfacePaneMetrics(page);
  await dragHandleWithLiveWebglAssertions(
    page,
    'sequence-map-side-resize-handle',
    -120,
    0,
    'side-by-side map pane shrink'
  );
  await expect
    .poll(async () => {
      const after = await surfacePaneMetrics(page);
      return {
        mapShrank: after.mapWidth < beforeLeftDrag.mapWidth - 50,
        sequenceGrew: after.sequenceWidth > beforeLeftDrag.sequenceWidth + 50,
        canvasTracksPane: Math.abs(after.mapCanvasWidth - after.mapWidth) <= 4,
      };
    })
    .toEqual({ mapShrank: true, sequenceGrew: true, canvasTracksPane: true });

  await selectMapPlacement(page, 'top');
  await expect
    .poll(() => surfaceLayoutReport(page))
    .toMatchObject({
      orientation: 'vertical',
      placement: 'top',
      sameRow: false,
      sequenceBeforeMap: false,
      mapBeforeSequence: false,
      mapAboveSequence: true,
      mapBelowSequence: false,
      sequenceWide: true,
      mapWide: true,
    });

  await selectMapPlacement(page, 'bottom');
  await expect(page.locator('[data-testid="sequence-map-placement-vertical"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => surfaceLayoutReport(page))
    .toMatchObject({
      orientation: 'vertical',
      placement: 'bottom',
      sameRow: false,
      sequenceBeforeMap: false,
      mapBeforeSequence: false,
      mapAboveSequence: false,
      mapBelowSequence: true,
      sequenceWide: true,
      mapWide: true,
    });

  tabState = await readTabViewState(page, workspace.gbFile);
  expect(tabState?.sequenceMapLayout).toBe('vertical');
  expect(tabState?.sequenceMapPlacement).toBe('bottom');
});

async function assertMapOnlyTransitionHasNoStaleSplitFrame(page: Page, label: string) {
  await startSequenceToggleFrameSampler(page);
  await waitForSampledFrames(
    page,
    (frames) => frames.length >= 2,
    `${label}: frame sampler must capture baseline frames before the toggle`
  );
  const clickAt = await pageNow(page);
  await page.locator('[data-testid="sequence-renderer-visibility-map"]').click();
  await expect(page.locator('[data-testid="sequence-renderer-visibility-map"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect.poll(async () => (await viewerHeights(page)).sequence).toBe(0);
  await expect.poll(async () => (await viewerHeights(page)).map).toBeGreaterThan(300);
  await waitForSampledFrames(
    page,
    (frames) =>
      frames.filter(
        (frame) => frame.t >= clickAt && frame.visibility === 'map' && frame.mapType === 'webgl'
      ).length >= 3,
    `${label}: frame sampler must capture Map-mode frames after the toggle`
  );
  const frames = await stopSequenceToggleFrameSampler(page);
  const finalMapHeight = (await viewerHeights(page)).map;
  const postClickMapFrames = frames.filter(
    (frame) => frame.t >= clickAt && frame.visibility === 'map' && frame.mapType === 'webgl'
  );

  expect(
    postClickMapFrames.length,
    `${label}: sampler must capture Map-mode WebGL frames after click`
  ).toBeGreaterThan(2);

  const staleFrames = postClickMapFrames.filter((frame) => frame.mapHeight < finalMapHeight - 4);
  expect(
    staleFrames.map(frameSummary),
    `${label}: Map-only must not show a stale split-height WebGL frame; finalMapHeight=${finalMapHeight.toFixed(
      1
    )}`
  ).toEqual([]);
}

test('Switching into Map does not show one stale split-height WebGL frame', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);

  await openWorkspaceSequence(page, workspace.gbFile);
  await enterSplitView(page);
  await expect.poll(async () => (await viewerHeights(page)).sequence).toBeGreaterThan(100);
  await expect.poll(async () => (await viewerHeights(page)).map).toBeGreaterThan(100);
  await assertMapOnlyTransitionHasNoStaleSplitFrame(page, 'Both -> Map');

  await page.locator('[data-testid="sequence-renderer-visibility-sequence"]').click();
  await expect(
    page.locator('[data-testid="sequence-renderer-visibility-sequence"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await viewerHeights(page)).map).toBe(0);
  await assertMapOnlyTransitionHasNoStaleSplitFrame(page, 'Sequence -> Map');
});

test('Saved Tracks opens as Wrap without a layout switch', async ({ page, workspace }) => {
  test.setTimeout(90_000);

  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  await page.evaluate(
    ({ key }) => localStorage.setItem(key, JSON.stringify({ canvasMode: 'tracks' })),
    { key: SEQUENCE_VIEW_MEMORY_PREFIX + documentId }
  );

  await openWorkspaceSequence(page, workspace.gbFile);

  await expect(page.locator('[data-testid="sequence-view-mode-1d"]')).toHaveCount(0);
  await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );
  await expect(page.locator('[data-testid="sequence-viewer-1d"]')).toHaveCount(0);
  await expect
    .poll(async () => (await readTabViewState(page, workspace.gbFile))?.sequenceViewMode ?? null)
    .toBe('2d');

  await expect(page.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
});

test('Switching from Both to Sequence keeps the sequence canvas continuously painted', async ({
  page,
  workspace,
}) => {
  test.skip(
    true,
    'E2E-3380: before the click the sampled sequence canvas holds one color (0 minority pixels) since WebGL viewing landed; unmasked when the stale file-tree locator was fixed.'
  );
  test.setTimeout(90_000);

  await openWorkspaceSequence(page, workspace.gbFile);
  await enterSplitView(page);
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('webgl');
  await expect.poll(async () => (await viewerHeights(page)).sequence).toBeGreaterThan(100);
  await expect.poll(async () => (await viewerHeights(page)).map).toBeGreaterThan(100);

  await startSequenceToggleFrameSampler(page);
  await waitForSampledFrames(
    page,
    (frames) => frames.length >= 2,
    'frame sampler must capture baseline frames before the toggle'
  );
  const clickAt = await pageNow(page);
  await page.locator('[data-testid="sequence-renderer-visibility-sequence"]').click();
  await expect(
    page.locator('[data-testid="sequence-renderer-visibility-sequence"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() => page.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type'))
    .toBe('hidden');
  await expect.poll(async () => (await viewerHeights(page)).map).toBe(0);
  await waitForSampledFrames(
    page,
    (frames) => frames.filter((frame) => frame.t >= clickAt).length >= 3,
    'frame sampler must capture frames after the Sequence toggle'
  );
  const frames = await stopSequenceToggleFrameSampler(page);

  const beforeFrames = frames.filter((frame) => frame.t < clickAt);
  const baseline = beforeFrames.at(-1);
  expect(baseline, `sampler produced no pre-click baseline frames: ${frames.length}`).toBeDefined();
  expect(
    baseline!.contentMinorityPixels,
    `pre-click sequence canvas did not contain enough foreground variation: ${frameSummary(
      baseline!
    )}`
  ).toBeGreaterThan(250);

  const sampledFloor = Math.max(60, Math.floor(baseline!.contentMinorityPixels * 0.25));
  const postClickFrames = frames.filter((frame) => frame.t >= clickAt);
  expect(
    postClickFrames.length,
    'sampler must capture frames after the Sequence click'
  ).toBeGreaterThan(2);

  const blankFrames = postClickFrames.filter(
    (frame) =>
      !frame.canvasFound ||
      frame.sequenceHeight < 80 ||
      frame.canvasCssHeight < 80 ||
      frame.sequenceHeight - frame.canvasCssHeight > 24 ||
      frame.canvasBackingWidth === 300 ||
      frame.canvasBackingHeight === 150 ||
      frame.opaquePixels <= 0 ||
      frame.contentMinorityPixels < sampledFloor
  );

  expect(
    blankFrames.map(frameSummary),
    `Both -> Sequence must not blank/collapse the sequence canvas. baseline=${frameSummary(
      baseline!
    )}, sampledFloor=${sampledFloor}`
  ).toEqual([]);
});

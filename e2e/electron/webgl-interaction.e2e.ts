// @electron-lane linux
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { join } from 'path';
import { readFileSync } from 'fs';
import { fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import {
  createFixtureSequenceProject,
  fixtureSequenceProjectPath,
  mountFixtureSequenceProject,
} from './helpers/fixture-sequence-project';
import { waitForPaintFlush } from '../helpers/wait-for-settled';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const COLLISION_FIXTURE_PATH = join(
  __dirname,
  '../test-library/fixtures/sequences/collision-test-synthetic.gb'
);
const test = base.extend<{
  sequenceProject: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  sequenceProject: async ({}, use) => {
    const project = createFixtureSequenceProject('webgl-interaction', [
      MG1655_PATH,
      THRL_PATH,
      COLLISION_FIXTURE_PATH,
    ]);
    try {
      await use(project);
    } finally {
      project.cleanup();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-interaction-${process.pid}-${testInfo.workerIndex}`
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
const THRL_PATH = fixturePath('multiXrefThrL');
const PLATFORM_COMMAND_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';

async function openSequence(page: Page, project: TestWorkspace, sourcePath: string) {
  const filePath = fixtureSequenceProjectPath(project.dir, sourcePath);
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await page.evaluate(async (p) => {
    await (window as unknown as DesktopTestWindow).__test.openSequenceTab(p);
  }, filePath);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
  const documentId = await page.evaluate(
    () =>
      (window as unknown as DesktopTestWindow).__test.getLoadedSequences().activeDocumentId as
        | string
        | null
  );
  expect(documentId).toBeTruthy();
  return documentId!;
}

async function openMG1655(page: Page, project: TestWorkspace) {
  await openSequence(page, project, MG1655_PATH);
}

async function setZoomAndOffset(page: Page, zoom: number, offset: number) {
  await page.evaluate(
    ([z, o]) => {
      (window as unknown as DesktopTestWindow).__webglSetZoom(z);
      (window as unknown as DesktopTestWindow).__webglSetViewOffset(o);
    },
    [zoom, offset]
  );
  await waitForPaintFlush(page, 3);
}

async function waitForWebGLMapReactToSettle(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow;
    const quietWindowMs = 500;
    const timeoutMs = 5_000;
    const startedAt = performance.now();
    let lastChangeAt = startedAt;
    let renderCount = w.__webglMapRenderCount ?? 0;

    while (performance.now() - startedAt < timeoutMs) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const nextRenderCount = w.__webglMapRenderCount ?? 0;
      if (nextRenderCount !== renderCount) {
        renderCount = nextRenderCount;
        lastChangeAt = performance.now();
      }
      if (performance.now() - lastChangeAt >= quietWindowMs) return renderCount;
    }

    throw new Error(
      `WebGLMap React render count did not settle within ${timeoutMs} ms (last=${renderCount})`
    );
  });
}

async function findVisibleCanvasCodonTarget(page: Page): Promise<{
  localX: number;
  localY: number;
  codon: { start: number; end: number; strand: 1 | -1 };
}> {
  await page.waitForFunction(
    () =>
      Boolean((window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics?.hitTargetAt),
    null,
    { timeout: 15_000 }
  );
  const target = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="sequence-canvas-interactive"]'
    );
    const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
    if (!canvas || !diagnostics?.hitTargetAt) return null;
    const rect = canvas.getBoundingClientRect();
    const stableOffsets = [-2, 0, 2];
    for (let localY = 8; localY < rect.height - 8; localY += 2) {
      for (let localX = 8; localX < rect.width - 8; localX += 2) {
        const clientX = rect.left + localX;
        const clientY = rect.top + localY;
        const hit = diagnostics.hitTargetAt(clientX, clientY);
        const isStableCodonInterior =
          hit?.type === 'codon' &&
          hit.isOverlayClick === false &&
          stableOffsets.every((offsetX) =>
            stableOffsets.every((offsetY) => {
              const neighbor = diagnostics.hitTargetAt(clientX + offsetX, clientY + offsetY);
              return (
                neighbor?.type === 'codon' &&
                neighbor.isOverlayClick === false &&
                neighbor.start === hit.start &&
                neighbor.end === hit.end &&
                neighbor.strand === hit.strand
              );
            })
          );
        if (isStableCodonInterior) {
          return {
            localX,
            localY,
            codon: { start: hit.start, end: hit.end, strand: hit.strand },
          };
        }
      }
    }
    return null;
  });
  expect(target, 'expected a visible Canvas 2D codon target').not.toBeNull();
  return target!;
}

test.describe('WebGL map interaction fixtures', () => {
  test('sequence codon hover syncs into the live WebGL hoveredCodon state', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    const documentId = await openSequence(page, sequenceProject, THRL_PATH);
    await expect(
      page.locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas').first()
    ).toBeVisible({ timeout: 30_000 });

    await page.evaluate(
      (documentId) =>
        (window as unknown as DesktopTestWindow).__test.getSequenceCodonHover(documentId),
      documentId
    );
    await waitForWebGLMapReactToSettle(page);
    const result = await page.evaluate(
      async ({ documentId }) => {
        const w = window as unknown as DesktopTestWindow;
        const renderCountBefore = w.__webglMapRenderCount ?? 0;
        const response = await w.__test.setSequenceCodonHover(documentId, {
          start: 112,
          end: 114,
          strand: 1,
        });
        await Promise.resolve();
        return {
          ...response,
          renderCountBefore,
          renderCountAfter: w.__webglMapRenderCount ?? 0,
        };
      },
      { documentId }
    );
    expect(result).toMatchObject({ ok: true });
    await expect
      .poll(
        async () =>
          page.evaluate(
            (id) => (window as unknown as DesktopTestWindow).__test.getSequenceCodonHover(id),
            documentId
          ),
        { timeout: 5_000 }
      )
      .toMatchObject({ start: 112, end: 114, strand: 1, source: 'sequence' });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const snapshot = (window as unknown as DesktopTestWindow).__webglStateSnapshot?.();
            const states = snapshot?.instances?.map(
              (instance: { state?: { hoveredCodon?: unknown; residueLinkRange?: unknown } }) => ({
                hoveredCodon: instance.state?.hoveredCodon ?? null,
                residueLinkRange: instance.state?.residueLinkRange ?? null,
              })
            );
            return (
              states
                ?.map((state: any) => state)
                .find(
                  ({ hoveredCodon }: any) =>
                    hoveredCodon?.start === 112 &&
                    hoveredCodon.end === 114 &&
                    hoveredCodon.strand === 1
                ) ?? null
            );
          }),
        { timeout: 5_000 }
      )
      .toEqual({
        hoveredCodon: { start: 112, end: 114, strand: 1 },
        residueLinkRange: null,
      });

    expect(
      result.renderCountAfter,
      'codon hover sync must stay imperative and not rerender WebGLMap on the zoom hot path'
    ).toBe(result.renderCountBefore);
  });

  test('structure-selected codons sync into the live WebGL selectedCodons state without rerendering WebGLMap', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    const documentId = await openSequence(page, sequenceProject, THRL_PATH);
    await expect(
      page.locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas').first()
    ).toBeVisible({ timeout: 30_000 });

    const renderCountBefore = await waitForWebGLMapReactToSettle(page);
    const result = await page.evaluate(
      ({ documentId }) =>
        (window as unknown as DesktopTestWindow).__test.setSequenceSelectedCodons(documentId, [
          { start: 112, end: 114, strand: 1 },
          { start: 115, end: 117, strand: 1 },
        ]),
      { documentId }
    );
    expect(result).toMatchObject({ ok: true });
    await expect
      .poll(
        async () =>
          page.evaluate(
            (id) => (window as unknown as DesktopTestWindow).__test.getSequenceSelectedCodons(id),
            documentId
          ),
        { timeout: 5_000 }
      )
      .toEqual([
        { start: 112, end: 114, strand: 1 },
        { start: 115, end: 117, strand: 1 },
      ]);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const snapshot = (window as unknown as DesktopTestWindow).__webglStateSnapshot?.();
            const states = snapshot?.instances?.map(
              (instance: {
                state?: {
                  selectedCodons?: Array<{ start: number; end: number; strand: 1 | -1 }>;
                };
              }) => instance.state?.selectedCodons ?? []
            );
            return (
              states?.find(
                (selectedCodons: Array<{ start: number; end: number; strand: 1 | -1 }>) =>
                  selectedCodons.length === 2 &&
                  selectedCodons[0]?.start === 112 &&
                  selectedCodons[1]?.start === 115
              ) ?? null
            );
          }),
        { timeout: 5_000 }
      )
      .toEqual([
        { start: 112, end: 114, strand: 1 },
        { start: 115, end: 117, strand: 1 },
      ]);

    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const renderCountAfter = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__webglMapRenderCount ?? 0
    );
    expect(
      renderCountAfter,
      'selected codon sync must stay imperative and not rerender WebGLMap on the zoom hot path'
    ).toBe(renderCountBefore);
  });

  test('a real Canvas command-click made before WebGL mounts paints that exact codon when WebGL opens', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    const documentId = await openSequence(page, sequenceProject, THRL_PATH);
    await expect(
      page.locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas').first()
    ).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-testid="sequence-renderer-visibility-sequence"]').click();
    await expect(page.locator('[data-testid="sequence-minimap"]')).toHaveAttribute(
      'data-minimap-type',
      'hidden'
    );
    await page.evaluate(async (id) => {
      await (window as unknown as DesktopTestWindow).__test.setSequenceResidueSelections(id, []);
      delete (window as unknown as DesktopTestWindow).__test.residueSelectionPointerDebug;
    }, documentId);
    const target = await findVisibleCanvasCodonTarget(page);
    await page.getByTestId('sequence-canvas-interactive').click({
      position: { x: target.localX, y: target.localY },
      modifiers: [PLATFORM_COMMAND_KEY],
    });

    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__test.residueSelectionPointerDebug ?? null
          ),
        { timeout: 5_000 }
      )
      .toMatchObject({
        stage: 'toggle',
        result: true,
        codon: target.codon,
      });
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) => (window as unknown as DesktopTestWindow).__test.getSequenceSelectedCodons(id),
            documentId
          ),
        { timeout: 5_000 }
      )
      .toEqual([target.codon]);

    await page.locator('[data-testid="sequence-map-placement-horizontal"]').click();
    await expect(
      page.locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas').first()
    ).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(
        () =>
          page.evaluate((codon) => {
            const w = window as unknown as DesktopTestWindow;
            const selectedCodons = (w.__webglState?.selectedCodons ?? []) as Array<{
              start: number;
              end: number;
              strand: 1 | -1;
            }>;
            const hasSelection = selectedCodons.some(
              (selected) =>
                selected.start === codon.start &&
                selected.end === codon.end &&
                selected.strand === codon.strand
            );
            if (!hasSelection) return null;
            const debug = w.__webglRenderer?.getRendererDebugSnapshot?.();
            return {
              selectedCodons,
              selectedCodonCellCount: debug?.codonTrack?.selectedCodonCellCount ?? 0,
            };
          }, target.codon),
        { timeout: 5_000 }
      )
      .toEqual({ selectedCodons: [target.codon], selectedCodonCellCount: 1 });
  });

  test('Canvas 2D annotation selection syncs into the WebGL selected feature state', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openSequence(page, sequenceProject, COLLISION_FIXTURE_PATH);

    const target = await page.evaluate(async () => {
      const w = window as unknown as DesktopTestWindow;
      for (let i = 0; i < 30; i++) {
        const next = w.__sequenceViewerDiagnostics?.annotationClickTarget?.();
        if (next) return next;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return null;
    });
    expect(target, 'expected a visible Canvas 2D annotation click target').not.toBeNull();

    const canvas = page.getByTestId('sequence-canvas-interactive').first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.click(box!.x + target!.x, box!.y + target!.y);
    await page.waitForFunction(
      () => ((window as unknown as DesktopTestWindow).__webglState?.selectedIds?.size ?? 0) > 0,
      null,
      { timeout: 5_000 }
    );
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));

    const synced = await page.evaluate((clickedAnnotation) => {
      const w = window as unknown as DesktopTestWindow;
      const state = w.__webglState;
      const genome = w.__webglGenome;
      const renderer = w.__webglRenderer;
      const selectedIds = Array.from(state.selectedIds ?? []) as number[];
      const selectedFeatures = selectedIds.map((id) =>
        genome.features.find((feature: { id: number }) => feature.id === id)
      );
      const debug = renderer.getRendererDebugSnapshot?.() as
        | { annotationOverlay?: { lastInteractionOutlineCommandCount?: number } }
        | undefined;
      return {
        clickedAnnotation,
        selectedIds,
        selectedFeatures,
        outlineCommandCount: debug?.annotationOverlay?.lastInteractionOutlineCommandCount ?? 0,
        highlightRange: state.highlightRange,
      };
    }, target!.annotation);

    const targetAnnotation = synced.clickedAnnotation;
    const matchingFeature = synced.selectedFeatures.find(
      (feature: {
        type: string;
        displayName: string;
        start: number;
        end: number;
        direction: 'forward' | 'reverse' | 'none';
      }) =>
        feature.type === targetAnnotation.type &&
        targetAnnotation.name
          .split(' · ')
          .map((name: string) => name.trim())
          .includes(feature.displayName) &&
        feature.start + 1 === targetAnnotation.start &&
        feature.end === targetAnnotation.end
    );

    expect(synced.selectedIds.length, 'WebGL selectedIds should be populated').toBeGreaterThan(0);
    expect(
      matchingFeature,
      'WebGL selection should match the Canvas annotation identity'
    ).toBeTruthy();
    expect(
      synced.outlineCommandCount,
      'WebGL should render an interaction outline for the synced Canvas selection'
    ).toBeGreaterThan(0);
  });

  test('Canvas 2D scroll updates the WebGL viewport range synchronously', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);

    const result = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const container = document.querySelector(
        '[data-testid="sequence-scroll-container"]'
      ) as HTMLDivElement | null;
      if (!container) throw new Error('sequence scroll container not found');
      const before = [...(w.__webglState?.viewportRange ?? [])] as number[];
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const nextScrollTop = Math.min(maxScrollTop, Math.max(1000, container.clientHeight * 3));
      container.scrollTop = nextScrollTop;
      container.dispatchEvent(new Event('scroll', { bubbles: true }));
      const after = [...(w.__webglState?.viewportRange ?? [])] as number[];
      const anchor = w.__sequenceViewerDiagnostics?.viewportAnchor?.();
      return {
        before,
        after,
        scrollTop: container.scrollTop,
        maxScrollTop,
        anchor,
      };
    });

    expect(result.maxScrollTop, 'fixture should be scrollable').toBeGreaterThan(0);
    expect(result.after.length, 'WebGL viewportRange should be populated').toBe(2);
    expect(
      result.after.join(':'),
      'WebGL viewportRange should change during the scroll event'
    ).not.toBe(result.before.join(':'));
    expect(
      result.anchor?.topBp,
      'Canvas diagnostic should have a top bp after the same scroll event'
    ).not.toBeNull();
  });

  test('F3 wrap highlight emits two arcs, non-wrap emits one', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await setZoomAndOffset(page, 1.5, 0.25);

    const nonWrap = await page.evaluate(async () => {
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const len = (window as unknown as DesktopTestWindow).__webglGenome.length;
      s.highlightRange = [Math.floor(len * 0.2), Math.floor(len * 0.35)];
      s.cursorPosition = null;
      r.render(s);
      r.app.render();
      await new Promise((res) => requestAnimationFrame(() => res(null)));
      await new Promise((res) => requestAnimationFrame(() => res(null)));
      return r.rulerHighlightShapes as number;
    });
    expect(nonWrap, 'non-wrapping highlight should emit exactly 1 polygon').toBe(1);

    const wrapCount = await page.evaluate(async () => {
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const len = (window as unknown as DesktopTestWindow).__webglGenome.length;
      s.highlightRange = [Math.floor(len * 0.85), Math.floor(len * 0.15)];
      s.cursorPosition = null;
      r.render(s);
      r.app.render();
      await new Promise((res) => requestAnimationFrame(() => res(null)));
      await new Promise((res) => requestAnimationFrame(() => res(null)));
      return r.rulerHighlightShapes as number;
    });
    expect(wrapCount, 'wrapping highlight should emit exactly 2 polygons').toBe(2);
  });

  test('F1 commitFeatureRange(featureId) commits a valid highlight range and selects the feature', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await setZoomAndOffset(page, 5, 0);

    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__webglCommitFeatureRangeForTest ===
        'function',
      null,
      { timeout: 10_000 }
    );

    const pick = await page.evaluate(() => {
      const g = (window as unknown as DesktopTestWindow).__webglGenome;
      const features: Array<{ id: number; start: number; end: number }> = g?.features ?? [];
      if (features.length === 0) return null;
      const sorted = [...features].sort((a, b) => a.start - b.start);
      for (const feature of sorted) {
        if (feature.end !== feature.start) return feature;
      }
      return sorted[0] ?? null;
    });
    expect(pick, 'expected at least one feature in __webglGenome.features').not.toBeNull();

    await page.evaluate((id) => {
      (window as unknown as DesktopTestWindow).__webglCommitFeatureRangeForTest(id);
    }, pick!.id);

    await page.waitForFunction(
      () => (window as unknown as DesktopTestWindow).__webglState?.highlightRange !== null,
      null,
      {
        timeout: 5_000,
      }
    );

    const state = await page.evaluate(() => {
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const g = (window as unknown as DesktopTestWindow).__webglGenome;
      const r = s.highlightRange as [number, number] | null;
      return { range: r, selectedCount: s.selectedIds?.size ?? 0, length: g.length };
    });
    expect(state.range, 'commit should have set a highlightRange').not.toBeNull();
    const expectedEnd = (((pick!.end - 1) % state.length) + state.length) % state.length;
    expect(state.range![0], 'highlight start matches feature.start').toBe(pick!.start);
    expect(state.range![1], 'highlight end matches inclusiveEnd(feature.end)').toBe(expectedEnd);
    expect(
      state.range![0],
      'highlight start should be inside genome bounds'
    ).toBeGreaterThanOrEqual(0);
    expect(state.range![0], 'highlight start should be inside genome bounds').toBeLessThanOrEqual(
      state.length
    );
    expect(state.range![1], 'highlight end should be inside genome bounds').toBeGreaterThanOrEqual(
      0
    );
    expect(state.range![1], 'highlight end should be inside genome bounds').toBeLessThanOrEqual(
      state.length
    );
    expect(state.range![0], 'highlight range should span bases').not.toBe(state.range![1]);
    expect(state.selectedCount, 'commit should record a selected feature').toBeGreaterThan(0);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
          const dark = (window as unknown as DesktopTestWindow).__webglState?.themeMode === 'dark';
          const fills = renderer?.selectionGraphics?.context?.instructions
            ?.filter((instruction: any) => instruction.action === 'fill')
            .map((instruction: any) => instruction.data.style);
          return (
            fills?.length > 0 &&
            fills.every(
              (fill: { color: number; alpha: number }) =>
                fill.color === (dark ? 0xb4a032 : 0xffffc8) && fill.alpha === (dark ? 0.25 : 1)
            )
          );
        })
      )
      .toBe(true);
  });

  test('F1b click pixel lands inside the highlight rectangle', async ({
    page,
    sequenceProject,
  }) => {
    test.skip(
      process.env.WAYPOINT_WEBGL_PIXEL_E2E !== '1',
      'Pixel-level WebGL hit/paint proof is opt-in; run with WAYPOINT_WEBGL_PIXEL_E2E=1'
    );
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await setZoomAndOffset(page, 5, 0);

    const pick = await page.evaluate(() => {
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const W = s.width;
      const H = s.height;
      const overlay = r.annotationOverlay;
      const cache = overlay?.hitCache ?? [];
      for (const rec of cache) {
        if (!rec.pts || rec.pts.length < 4) continue;
        const cx = (rec.xMin + rec.xMax) / 2;
        const cy = (rec.yMin + rec.yMax) / 2;
        if (cx < 8 || cx > W - 8 || cy < 4 || cy > H - 4) continue;
        return { id: rec.id, start: rec.start, end: rec.end, x: cx, y: cy };
      }
      return null;
    });
    expect(pick).not.toBeNull();

    const canvas = page
      .locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas')
      .first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    const clickX = pick!.x;
    const clickY = pick!.y;
    await page.mouse.dblclick(box!.x + clickX, box!.y + clickY);
    await page.waitForFunction(
      () => (window as unknown as DesktopTestWindow).__webglState?.highlightRange !== null,
      null,
      {
        timeout: 5_000,
      }
    );

    const band = await page.evaluate(() => {
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const path = r._layout;
      const range = s.highlightRange as [number, number] | null;
      if (!range) return null;

      const L = path.inputs.layout;
      const compactScale = L.compactScale ?? 1;
      const maxAnn = r.annotationOverlay.maxAnnotationLane;
      const annHalfAbove =
        maxAnn >= 0
          ? Math.abs(L.annotationOffset - maxAnn * L.annotationStep - 16 * compactScale * 0.5)
          : 0;
      const outerOffset = -(annHalfAbove + 6 * compactScale);
      const innerOffset = L.rulerOffset + 14 * compactScale + 4;

      const len = (window as unknown as DesktopTestWindow).__webglGenome.length;
      const wraps = range[1] < range[0];
      const segments: [number, number][] = wraps
        ? [
            [range[0], len],
            [0, range[1]],
          ]
        : [[range[0], range[1]]];

      let xMin = Infinity,
        xMax = -Infinity,
        yMin = Infinity,
        yMax = -Infinity;
      for (const [a, b] of segments) {
        const span = b - a;
        if (span <= 0) continue;
        const segs = Math.max(16, Math.min(256, Math.round((span / len) * 512)));
        for (let i = 0; i <= segs; i++) {
          const bp = a + (span * i) / segs;
          const outer = path.featureLabelPosAt(bp, outerOffset);
          const inner = path.featureLabelPosAt(bp, innerOffset);
          for (const p of [outer, inner]) {
            if (p.x < xMin) xMin = p.x;
            if (p.x > xMax) xMax = p.x;
            if (p.y < yMin) yMin = p.y;
            if (p.y > yMax) yMax = p.y;
          }
        }
      }
      return { xMin, xMax, yMin, yMax };
    });
    expect(band, 'highlight should have been drawn').not.toBeNull();

    const insideX = clickX >= band!.xMin - 1 && clickX <= band!.xMax + 1;
    const insideY = clickY >= band!.yMin - 1 && clickY <= band!.yMax + 1;
    const dxLeft = clickX - band!.xMin;
    const dxRight = band!.xMax - clickX;
    const dyTop = clickY - band!.yMin;
    const dyBottom = band!.yMax - clickY;

    expect(
      insideX && insideY,
      `click (${clickX.toFixed(1)}, ${clickY.toFixed(1)}) fell OUTSIDE the highlight bounding box ` +
        `[${band!.xMin.toFixed(1)}..${band!.xMax.toFixed(1)}] × [${band!.yMin.toFixed(
          1
        )}..${band!.yMax.toFixed(1)}]. ` +
        `Offsets: left=${dxLeft.toFixed(1)}, right=${dxRight.toFixed(1)}, ` +
        `top=${dyTop.toFixed(1)}, bottom=${dyBottom.toFixed(1)}.`
    ).toBe(true);
  });

  test('F1c click pixel is inside the actual yellow pixels on screen', async ({
    page,
    sequenceProject,
  }) => {
    test.skip(
      process.env.WAYPOINT_WEBGL_PIXEL_E2E !== '1',
      'Pixel-level WebGL framebuffer proof is opt-in; run with WAYPOINT_WEBGL_PIXEL_E2E=1'
    );
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await setZoomAndOffset(page, 5, 0);

    const pick = await page.evaluate(() => {
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const W = s.width;
      const H = s.height;
      const cache = r.annotationOverlay?.hitCache ?? [];
      for (const rec of cache) {
        if (!rec.pts || rec.pts.length < 4) continue;
        const cx = (rec.xMin + rec.xMax) / 2;
        const cy = (rec.yMin + rec.yMax) / 2;
        if (cx < 16 || cx > W - 16 || cy < 8 || cy > H - 8) continue;
        return { x: cx, y: cy };
      }
      return null;
    });
    expect(pick).not.toBeNull();

    const canvas = page
      .locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas')
      .first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.dblclick(box!.x + pick!.x, box!.y + pick!.y);
    await page.waitForFunction(
      () => (window as unknown as DesktopTestWindow).__webglState?.highlightRange !== null,
      null,
      {
        timeout: 5_000,
      }
    );
    // visual: extract highlight pixels after the GPU presents them.
    await page.waitForTimeout(100);

    const analysis = await page.evaluate(
      ({ clickX, clickY }) => {
        const r = (window as unknown as DesktopTestWindow).__webglRenderer;
        const s = (window as unknown as DesktopTestWindow).__webglState;
        const extracted: HTMLCanvasElement = r.app.renderer.extract.canvas(r.app.stage);
        const W = extracted.width;
        const H = extracted.height;
        const ctx2d = extracted.getContext('2d')!;
        const img = ctx2d.getImageData(0, 0, W, H);
        const pixels = img.data;
        const cssW = s.width;
        const cssH = s.height;
        const sx = W / cssW;
        const sy = H / cssH;
        const cxDev = clickX * sx;
        const cyDev = clickY * sy;
        const dark = s.themeMode === 'dark';
        const fill = dark ? 0xb4a032 : 0xffffc8;
        const alpha = dark ? 0.25 : 1;
        const fr = (fill >> 16) & 255;
        const fg = (fill >> 8) & 255;
        const fb = fill & 255;
        const bgR = pixels[0] ?? 0;
        const bgG = pixels[1] ?? 0;
        const bgB = pixels[2] ?? 0;
        const expR = alpha * fr + (1 - alpha) * bgR;
        const expG = alpha * fg + (1 - alpha) * bgG;
        const expB = alpha * fb + (1 - alpha) * bgB;
        let xMin = Infinity,
          xMax = -Infinity,
          yMin = Infinity,
          yMax = -Infinity;
        let yellowCount = 0;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) << 2;
            const rr = pixels[i];
            const gg = pixels[i + 1];
            const bb = pixels[i + 2];
            if (
              Math.abs(rr - expR) <= 36 &&
              Math.abs(gg - expG) <= 36 &&
              Math.abs(bb - expB) <= 36 &&
              Math.abs(rr - bgR) + Math.abs(gg - bgG) + Math.abs(bb - bgB) > 12
            ) {
              yellowCount++;
              if (x < xMin) xMin = x;
              if (x > xMax) xMax = x;
              if (y < yMin) yMin = y;
              if (y > yMax) yMax = y;
            }
          }
        }
        return { W, H, cxDev, cyDev, xMin, xMax, yMin, yMax, yellowCount };
      },
      { clickX: pick!.x, clickY: pick!.y }
    );

    expect(
      analysis.yellowCount,
      'no yellow highlight pixels found in the framebuffer'
    ).toBeGreaterThan(50);

    const { cxDev, cyDev, xMin, xMax, yMin, yMax } = analysis;
    const inside = cxDev >= xMin - 2 && cxDev <= xMax + 2 && cyDev >= yMin - 2 && cyDev <= yMax + 2;
    expect(
      inside,
      `click at CSS (${pick!.x.toFixed(1)}, ${pick!.y.toFixed(1)}) ` +
        `mapped to device (${cxDev.toFixed(1)}, ${cyDev.toFixed(1)}) ` +
        `but yellow-pixel bbox is [${xMin}..${xMax}] × [${yMin}..${yMax}] ` +
        `(${analysis.yellowCount} yellow pixels in ${analysis.W}×${analysis.H} framebuffer)`
    ).toBe(true);
  });

  test('F4 highlight state change stays on the isolated WebGL overlay path', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await setZoomAndOffset(page, 15, 0.2);

    const result = await page.evaluate(async () => {
      const w = window as unknown as DesktopTestWindow;
      const s = w.__webglState;
      w.__webglFrameProbeEnabled = true;
      w.__webglFrameProbeMax = 100;
      if (!Array.isArray(w.__webglFrameProbe)) w.__webglFrameProbe = [];
      w.__webglFrameProbeClear ??= () => {
        w.__webglFrameProbe = [];
      };
      w.__webglFrameProbeEntries ??= () => w.__webglFrameProbe ?? [];
      const waitFrame = () => new Promise((res) => requestAnimationFrame(() => res(null)));
      s.highlightRange = null;
      await waitFrame();
      await waitFrame();
      const geometryRebuildsBefore =
        w.__webglRenderer?.getRendererDebugSnapshot?.()?.annotationOverlay?.geometryRebuilds ??
        null;
      w.__webglFrameProbeClear();
      s.highlightRange = [500_000, 700_000];
      const deadline = performance.now() + 5_000;
      let samples = w.__webglFrameProbeEntries() ?? [];
      while (samples.length === 0 && performance.now() < deadline) {
        await waitFrame();
        samples = w.__webglFrameProbeEntries() ?? [];
      }
      const highlightCosts = samples.map(
        (sample: { timings?: Record<string, number> }) => sample.timings?.highlight ?? 0
      );
      const geometryRebuildsAfter =
        w.__webglRenderer?.getRendererDebugSnapshot?.()?.annotationOverlay?.geometryRebuilds ??
        null;
      return {
        count: samples.length,
        highlightRange: s.highlightRange,
        highlightCosts,
        maxHighlightCost: highlightCosts.length ? Math.max(...highlightCosts) : null,
        geometryRebuildsBefore,
        geometryRebuildsAfter,
      };
    });
    expect(result.count).toBeGreaterThan(0);
    expect(result.highlightRange).toEqual([500_000, 700_000]);
    expect(result.geometryRebuildsBefore).not.toBeNull();
    expect(
      result.geometryRebuildsAfter,
      'highlight-only state must not rebuild annotation geometry'
    ).toBe(result.geometryRebuildsBefore);
    expect(
      result.maxHighlightCost,
      `highlight subsystem costs: ${result.highlightCosts
        .map((v: number) => v.toFixed(1))
        .join(', ')}ms`
    ).not.toBeNull();
    expect(result.maxHighlightCost!).toBeLessThanOrEqual(10);
  });

  test('F6 repeated hover events on the same feature do not re-render WebGLMap', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await setZoomAndOffset(page, 5, 0);

    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__webglFireHoverFeatureForTest ===
        'function',
      null,
      { timeout: 10_000 }
    );

    const featureId = await page.evaluate(() => {
      const g = (window as unknown as DesktopTestWindow).__webglGenome;
      const features: Array<{ id: number }> = g?.features ?? [];
      if (features.length === 0) return null;
      const sorted = [...features].sort((a, b) => a.id - b.id);
      return sorted[0].id;
    });
    expect(featureId, 'expected at least one feature in __webglGenome.features').not.toBeNull();

    await page.evaluate((id) => {
      (window as unknown as DesktopTestWindow).__webglFireHoverFeatureForTest(id);
    }, featureId);
    const before = await waitForWebGLMapReactToSettle(page);

    await page.evaluate(
      ({ id, count }) => {
        for (let i = 0; i < count; i++) {
          (window as unknown as DesktopTestWindow).__webglFireHoverFeatureForTest(id, i, i);
        }
      },
      { id: featureId, count: 10 }
    );
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );

    const after = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__webglMapRenderCount as number
    );
    const delta = after - before;
    expect(
      delta,
      `WebGLMap re-rendered ${delta}x during 10 repeated same-feature hover events ` +
        `(only the prevId===nextId short-circuit should fire — production invariant).`
    ).toBeLessThanOrEqual(1);
  });

  test('F7 WebGLMap uses featureById Map, not Array.find, in hover/click', () => {
    const src = readFileSync(
      join(
        __dirname,
        '../../packages/features/plasmid-viewer/src/components/webgl-map/WebGLMap.tsx'
      ),
      'utf8'
    );
    expect(src, 'WebGLMap should use featureById.get in hover/click hot paths').toMatch(
      /featureById\.get\(/
    );
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\n)\s*\/\/[^\n]*/g, '');
    const forbidden = codeOnly.match(/features\.find\s*\(/g);
    expect(forbidden, 'no features.find(...) calls in WebGLMap code').toBeNull();
  });
});

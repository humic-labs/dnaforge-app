// @electron-lane linux
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { reverseComplement } from '@waypoint/sequence-utils';
import {
  seedMocloNotebookWorkspace,
  seedYtkMocloFactoryWorkspace,
} from './fixtures/moclo-notebook';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const mocloCatalogTest = test.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'moclo-schema' });
    seedMocloNotebookWorkspace(workspace);
    await use(workspace);
    workspace.cleanup();
  },
});

const ytkFactoryTest = test.extend<{ ytkWorkspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'unrelated-first-workspace' });
    await use(workspace);
    workspace.cleanup();
  },
  // eslint-disable-next-line no-empty-pattern
  ytkWorkspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'moclo-ytk-factory' });
    seedYtkMocloFactoryWorkspace(workspace);
    await use(workspace);
    workspace.cleanup();
  },
});

async function ensureAssemblyDrawerOpen(page: Page): Promise<void> {
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

async function clickAssemblyJunctionOnMap(page: Page): Promise<void> {
  const map = page.getByTestId('sequence-minimap');
  await expect(map).toBeVisible();
  const canvas = map.locator('canvas').first();
  const canvasBox = await canvas.boundingBox();
  if (!canvasBox) throw new Error('Assembly WebGL canvas has no screen geometry.');
  const readGeometry = () =>
    page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const runtime = window as unknown as {
        __webglRenderer?: {
          selectionHandleLineAt?: (bp: number) => {
            outer: { x: number; y: number };
            inner: { x: number; y: number };
          } | null;
        };
        __webglState?: { width: number; height: number };
      };
      const junctionBp = design?.regions[0]?.sequence.length;
      const line =
        typeof junctionBp === 'number'
          ? runtime.__webglRenderer?.selectionHandleLineAt?.(junctionBp)
          : null;
      if (!line || !runtime.__webglState) return null;
      return {
        junctionBp,
        line,
        stateWidth: runtime.__webglState.width,
        stateHeight: runtime.__webglState.height,
      };
    });
  await expect
    .poll(readGeometry, {
      message: 'Assembly junction should become drawable after the topology transition',
    })
    .not.toBeNull();
  const geometry = await readGeometry();
  if (!geometry) throw new Error('Assembly junction is not drawable.');
  const pointAt = (fractionFromInner: number) => ({
    x: geometry.line.inner.x + (geometry.line.outer.x - geometry.line.inner.x) * fractionFromInner,
    y: geometry.line.inner.y + (geometry.line.outer.y - geometry.line.inner.y) * fractionFromInner,
  });
  for (const fractionFromInner of [0.1, 0.25, 0.4, 0.55, 0.7]) {
    const point = pointAt(fractionFromInner);
    await page.mouse.click(
      canvasBox.x + (point.x / geometry.stateWidth) * canvasBox.width,
      canvasBox.y + (point.y / geometry.stateHeight) * canvasBox.height
    );
    const cursorPosition = await page.evaluate(() => window.__webglState?.cursorPosition ?? null);
    if (
      cursorPosition !== null &&
      Math.abs(cursorPosition - geometry.junctionBp) <= 2 &&
      (await page.evaluate(
        () => document.activeElement?.getAttribute('data-webgl-keyboard-editable') ?? null
      )) === 'true'
    ) {
      return;
    }
  }
  throw new Error(`A real click on junction ${geometry.junctionBp} did not place the map cursor.`);
}

type PrimerDirection = 'forward' | 'reverse';

interface AssemblyMapPrimerGestureGeometry {
  primerId: string;
  renderId: number;
  fragmentIndex: number;
  canonicalBases: string;
  renderedTextGlyphs: number;
  start: number;
  end: number;
  targetBoundary: number;
  targetRoundTripBoundary: number | null;
  designVersion: number;
  stateWidth: number;
  stateHeight: number;
  handlePoint: { x: number; y: number };
  targetPoint: { x: number; y: number };
}

async function assemblyMapPrimerGeometry(
  page: Page,
  direction: PrimerDirection,
  lengthDelta: number
): Promise<AssemblyMapPrimerGestureGeometry> {
  const readGeometry = () =>
    page.evaluate(
      ({ requestedDirection, requestedDelta }) => {
        interface PrimerHandleRecord {
          x: number;
          y: number;
          payload: { id: number; direction: PrimerDirection };
        }
        interface RuntimePrimer {
          id: string;
          renderId: number;
          start: number;
          end: number;
          direction: PrimerDirection;
          bases: string;
        }
        const runtime = window as unknown as {
          __webglRenderer?: {
            primerOverlay?: {
              handleHitCache?: PrimerHandleRecord[];
              setPbsEndpointPreview?: (renderId: number, boundaryBp: number) => boolean;
              clearPbsEndpointPreview?: (renderId: number) => boolean;
              hitTest?: (
                x: number,
                y: number,
                path: null,
                state: unknown
              ) => { kind: string; payload?: { id?: number } } | null;
            };
            getPrimerDebugSnapshot?: () => { textGlyphs: number };
            render?: (state: unknown) => void;
            screenToPrimerBoundaryBp?: (
              x: number,
              y: number,
              state: unknown,
              renderId: number
            ) => number;
          };
          __webglState?: { width: number; height: number };
          __webglGenome?: { length?: number; primers?: RuntimePrimer[] };
        };
        const renderer = runtime.__webglRenderer;
        const state = runtime.__webglState;
        const overlay = renderer?.primerOverlay;
        const matchingRecords = overlay?.handleHitCache?.filter(
          (candidate) => candidate.payload.direction === requestedDirection
        );
        const record = matchingRecords
          ?.slice()
          .reverse()
          .find((candidate) => {
            const candidatePrimer = runtime.__webglGenome?.primers?.find(
              (primer) => primer.renderId === candidate.payload.id
            );
            const candidateBoundary =
              requestedDirection === 'forward'
                ? (candidatePrimer?.end ?? Number.POSITIVE_INFINITY) + requestedDelta
                : (candidatePrimer?.start ?? Number.NEGATIVE_INFINITY) - requestedDelta;
            if (candidateBoundary < 0 || candidateBoundary > (runtime.__webglGenome?.length ?? 0)) {
              return false;
            }
            const hit = overlay?.hitTest?.(candidate.x, candidate.y, null, state);
            return hit?.kind === 'primer-handle' && hit.payload?.id === candidate.payload.id;
          });
        const primer = runtime.__webglGenome?.primers?.find(
          (candidate) => candidate.renderId === record?.payload.id
        );
        const store = window.__test?.getDesignStore?.();
        const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
        const primerPair = design?.designPrimers.find(
          (candidate: {
            fragmentIndex: number;
            forward: { id: string; sequence: string };
            reverse: { id: string; sequence: string };
          }) => candidate.forward.id === primer?.id || candidate.reverse.id === primer?.id
        );
        if (!renderer || !state || !primer || !primerPair || !overlay || !record) return null;

        const targetBoundary =
          requestedDirection === 'forward'
            ? primer.end + requestedDelta
            : primer.start - requestedDelta;
        if (!overlay.setPbsEndpointPreview?.(primer.renderId, targetBoundary)) return null;
        renderer.render?.(state);
        const targetRecord = overlay.handleHitCache?.find(
          (candidate) => candidate.payload.id === primer.renderId
        );
        overlay.clearPbsEndpointPreview?.(primer.renderId);
        renderer.render?.(state);
        const restoredRecord = overlay.handleHitCache?.find(
          (candidate) => candidate.payload.id === primer.renderId
        );
        if (!targetRecord || !restoredRecord) return null;

        return {
          primerId: primer.id,
          renderId: primer.renderId,
          fragmentIndex: primerPair.fragmentIndex,
          canonicalBases:
            requestedDirection === 'forward'
              ? primerPair.forward.sequence
              : primerPair.reverse.sequence,
          renderedTextGlyphs: renderer.getPrimerDebugSnapshot?.().textGlyphs ?? 0,
          start: primer.start,
          end: primer.end,
          targetBoundary,
          targetRoundTripBoundary:
            renderer.screenToPrimerBoundaryBp?.(
              targetRecord.x,
              targetRecord.y,
              state,
              primer.renderId
            ) ?? null,
          designVersion: design.version,
          stateWidth: state.width,
          stateHeight: state.height,
          handlePoint: { x: restoredRecord.x, y: restoredRecord.y },
          targetPoint: { x: targetRecord.x, y: targetRecord.y },
        };
      },
      { requestedDirection: direction, requestedDelta: lengthDelta }
    );
  await expect
    .poll(readGeometry, {
      message: `Rendered ${direction} assembly primer geometry should follow the design state`,
    })
    .not.toBeNull();
  const geometry = await readGeometry();
  if (!geometry) throw new Error(`No rendered ${direction} assembly primer geometry.`);
  return geometry;
}

async function beginAssemblyMapPrimerPbsDrag(
  page: Page,
  direction: PrimerDirection,
  lengthDelta: number
): Promise<AssemblyMapPrimerGestureGeometry> {
  const map = page.getByTestId('sequence-minimap');
  const canvas = map.locator('canvas').first();
  await expect(canvas).toBeVisible();
  const canvasBox = await canvas.boundingBox();
  if (!canvasBox) throw new Error('Assembly WebGL canvas has no screen geometry.');
  const geometry = await assemblyMapPrimerGeometry(page, direction, lengthDelta);
  expect(geometry.targetRoundTripBoundary).toBe(geometry.targetBoundary);
  const toPagePoint = (point: { x: number; y: number }) => ({
    x: canvasBox.x + (point.x / geometry.stateWidth) * canvasBox.width,
    y: canvasBox.y + (point.y / geometry.stateHeight) * canvasBox.height,
  });

  const handlePoint = toPagePoint(geometry.handlePoint);
  const targetPoint = toPagePoint(geometry.targetPoint);
  await page.mouse.move(handlePoint.x, handlePoint.y);
  await page.mouse.down();
  await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 8 });
  return geometry;
}

async function dragAssemblyMapPrimerPbs(
  page: Page,
  direction: PrimerDirection,
  lengthDelta: number
): Promise<AssemblyMapPrimerGestureGeometry> {
  const geometry = await beginAssemblyMapPrimerPbsDrag(page, direction, lengthDelta);
  await expect
    .poll(() => readAssemblyMapPrimerPreview(page, geometry, direction), {
      message: `PBS drag geometry: ${JSON.stringify(geometry)}`,
    })
    .toMatchObject({ renderedAnchor: geometry.targetBoundary });
  await page.mouse.up();
  return geometry;
}

async function readAssemblyMapPrimerPreview(
  page: Page,
  geometry: AssemblyMapPrimerGestureGeometry,
  direction: PrimerDirection
): Promise<{
  renderedAnchor: number | null;
  genomeAnchor: number | null;
  genomeBases: string | null;
  canonicalBases: string | null;
  designVersion: number;
  renderedTextGlyphs: number;
  renderedGrip: { x: number; y: number } | null;
  pointerBoundary: number | null;
  genomeLength: number;
  viewOffset: number;
  zoom: number;
  pixelsPerBp: number;
}> {
  return page.evaluate(
    ({ primerId, renderId, fragmentIndex, requestedDirection, targetPoint }) => {
      interface PrimerHandleRecord {
        x: number;
        y: number;
        payload: { primerId: string; anchorBp: number };
      }
      interface RuntimePrimer {
        id: string;
        start: number;
        end: number;
        bases: string;
      }
      const runtime = window as unknown as {
        __webglRenderer?: {
          primerOverlay?: { handleHitCache?: PrimerHandleRecord[] };
          getPrimerDebugSnapshot?: () => { textGlyphs: number };
          screenToPrimerBoundaryBp?: (
            x: number,
            y: number,
            state: unknown,
            primerRenderId: number
          ) => number;
          _layout?: { pixelsPerBp?: number };
        };
        __webglGenome?: { length?: number; primers?: RuntimePrimer[] };
        __webglState?: { viewOffset?: number; zoom?: number };
      };
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const canonicalPair = design?.designPrimers.find(
        (pair: {
          fragmentIndex: number;
          forward: { id: string; sequence: string };
          reverse: { id: string; sequence: string };
        }) => pair.fragmentIndex === fragmentIndex
      );
      const canonicalPrimer =
        requestedDirection === 'forward' ? canonicalPair?.forward : canonicalPair?.reverse;
      const renderedHandle = runtime.__webglRenderer?.primerOverlay?.handleHitCache?.find(
        (candidate) =>
          candidate.payload.primerId === primerId ||
          candidate.payload.primerId === canonicalPrimer?.id
      );
      const genomePrimer = runtime.__webglGenome?.primers?.find(
        (candidate) => candidate.id === primerId || candidate.id === canonicalPrimer?.id
      );
      const genomeLength = runtime.__webglGenome?.length ?? 0;
      const normalizeBoundary = (boundary: number | undefined): number | null =>
        boundary === undefined || genomeLength <= 0
          ? null
          : ((boundary % genomeLength) + genomeLength) % genomeLength;
      return {
        renderedAnchor: normalizeBoundary(renderedHandle?.payload.anchorBp),
        genomeAnchor:
          requestedDirection === 'forward'
            ? normalizeBoundary(genomePrimer?.end)
            : normalizeBoundary(genomePrimer?.start),
        genomeBases: genomePrimer?.bases ?? null,
        canonicalBases: canonicalPrimer?.sequence ?? null,
        designVersion: design?.version ?? -1,
        renderedTextGlyphs: runtime.__webglRenderer?.getPrimerDebugSnapshot?.().textGlyphs ?? 0,
        renderedGrip: renderedHandle ? { x: renderedHandle.x, y: renderedHandle.y } : null,
        pointerBoundary:
          runtime.__webglRenderer?.screenToPrimerBoundaryBp?.(
            targetPoint.x,
            targetPoint.y,
            runtime.__webglState,
            renderId
          ) ?? null,
        genomeLength,
        viewOffset: runtime.__webglState?.viewOffset ?? 0,
        zoom: runtime.__webglState?.zoom ?? 0,
        pixelsPerBp: runtime.__webglRenderer?._layout?.pixelsPerBp ?? 0,
      };
    },
    {
      primerId: geometry.primerId,
      renderId: geometry.renderId,
      fragmentIndex: geometry.fragmentIndex,
      requestedDirection: direction,
      targetPoint: geometry.targetPoint,
    }
  );
}

async function zoomAssemblyJunctionToNucleotideDetail(page: Page): Promise<number> {
  await expect(page.getByTestId('sequence-minimap').locator('canvas').first()).toBeVisible();
  const junctionBp = await page.evaluate(() => {
    const store = window.__test?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    const runtime = window as unknown as {
      __webglRenderer?: {
        selectionHandleLineAt?: (bp: number) => unknown;
      };
    };
    const bp = design?.regions[0]?.sequence.length;
    if (typeof bp !== 'number' || !runtime.__webglRenderer?.selectionHandleLineAt?.(bp)) {
      throw new Error('Assembly junction is not drawable for nucleotide zoom.');
    }
    return bp as number;
  });
  for (let attempt = 0; attempt < 16; attempt++) {
    const sequenceVisible = await page.evaluate(async (bp) => {
      const runtime = window as unknown as {
        __webglState?: { zoom: number };
        __webglRenderer?: {
          getMaxZoom?: (state: unknown) => number;
          setViewCenterBp?: (bp: number, state: unknown) => void;
          getRendererDebugSnapshot?: () => { sequenceTrack?: { fwdVisible?: number } };
        };
        __webglSetZoom?: (zoom: number) => void;
        __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
        __webglRequestRender?: () => void;
        __webglRenderNowForTests?: () => void;
      };
      const state = runtime.__webglState;
      const renderer = runtime.__webglRenderer;
      if (!state || !renderer?.setViewCenterBp) {
        throw new Error('Assembly WebGL camera is unavailable.');
      }
      const maxZoom = renderer.getMaxZoom?.(state) ?? Number.POSITIVE_INFINITY;
      runtime.__webglSetZoom?.(Math.min(maxZoom, state.zoom * 2));
      renderer.setViewCenterBp(bp, state);
      runtime.__webglFireCameraChange?.('zoom');
      runtime.__webglRequestRender?.();
      runtime.__webglRenderNowForTests?.();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return (renderer.getRendererDebugSnapshot?.().sequenceTrack?.fwdVisible ?? 0) > 0;
    }, junctionBp);
    if (sequenceVisible) return junctionBp;
  }
  throw new Error('Zooming the WebGL map onto the junction did not reveal nucleotide glyphs.');
}

test.describe('assembly builder UI cleanup (Electron)', () => {
  test('selects and reverse-complements provenance parts while map reorder is paused', async ({
    page,
    electronApp,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as { __webglExposeForTests?: boolean };
      runtime.__webglExposeForTests = true;
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-crossover-editing-showcase');
    });

    const map = page.getByTestId('sequence-minimap');
    const canvas = map.locator('canvas').first();
    await expect(canvas).toBeVisible();
    await page.waitForFunction(
      () => {
        const snapshot = (
          window.__webglRenderer as
            | {
                getBackbonePartInteractionDebugSnapshot?: () => {
                  parts: ReadonlyArray<unknown>;
                };
              }
            | undefined
        )?.getBackbonePartInteractionDebugSnapshot?.();
        return snapshot?.parts.length === 4;
      },
      null,
      { timeout: 10_000 }
    );
    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('Assembly WebGL canvas has no screen geometry.');

    const drag = await page.evaluate(() => {
      type Point = { x: number; y: number };
      type PartRecord = {
        points: ReadonlyArray<Point>;
        payload: { regionId: string; rangeStart: number; rangeEnd: number };
      };
      const runtime = window as unknown as {
        __webglRenderer?: {
          getBackbonePartInteractionDebugSnapshot?: () => {
            parts: ReadonlyArray<PartRecord>;
            insertionBoundaryBp: number | null;
            selectedOutlineRegionId: string | null;
          };
          selectionHandleLineAt?: (bp: number) => {
            outer: Point;
            inner: Point;
          } | null;
          hitTestBackbonePart?: (
            x: number,
            y: number
          ) => { payload?: { regionId?: string } } | null;
        };
        __webglState?: { width: number; height: number; highlightRange?: [number, number] | null };
      };
      const snapshot = runtime.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.();
      const store = window.__test?.getDesignStore?.();
      const sequenceStore = window.__test?.getSequenceStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      if (!snapshot || !runtime.__webglState || !design || design.regions.length !== 4) {
        throw new Error('Four-part direct manipulation geometry is unavailable.');
      }
      const middleRegion = design.regions[1];
      const middlePart = snapshot.parts.find(
        (candidate) => candidate.payload.regionId === middleRegion.id
      );
      const from = middlePart?.points[Math.floor(middlePart.points.length / 3)];
      if (!middlePart || !from) {
        throw new Error('A provenance part has no drag path.');
      }
      const sourceLength =
        middleRegion.sourceLength ??
        middleRegion.sourceSequence?.length ??
        sequenceStore?.sequences[middleRegion.sourceSequenceId]?.sequence.length;
      if (typeof sourceLength !== 'number') {
        throw new Error('The moved part has no authoritative source length.');
      }
      const hoverTargets = snapshot.parts
        .filter((candidate) => candidate.payload.regionId !== snapshot.selectedOutlineRegionId)
        .slice(0, 2)
        .map((candidate) => ({
          regionId: candidate.payload.regionId,
          point: candidate.points[Math.floor(candidate.points.length / 3)],
        }));
      if (hoverTargets.length !== 2 || hoverTargets.some((target) => !target.point)) {
        throw new Error('Two unselected provenance parts have no hover path.');
      }
      return {
        from,
        hoverTargets,
        movedRegionId: middleRegion.id,
        before: {
          version: design.version,
          order: design.regions.map((region: { id: string }) => region.id),
          sequence: middleRegion.sequence,
          sourceStart: middleRegion.sourceStart,
          sourceEnd: middleRegion.sourceEnd,
          sourceLength,
          primerCount: design.designPrimers.length,
        },
        stateWidth: runtime.__webglState.width,
        stateHeight: runtime.__webglState.height,
      };
    });
    expect(drag.before.primerCount).toBeGreaterThan(0);
    const toPagePoint = (point: { x: number; y: number }) => ({
      x: canvasBox.x + (point.x / drag.stateWidth) * canvasBox.width,
      y: canvasBox.y + (point.y / drag.stateHeight) * canvasBox.height,
    });
    const from = toPagePoint(drag.from);
    const to = { x: from.x + 32, y: from.y + 18 };
    for (const target of drag.hoverTargets) {
      const targetPoint = toPagePoint(target.point);
      await page.mouse.move(targetPoint.x, targetPoint.y);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const canvas = document.querySelector(
              '[data-testid="sequence-minimap"] canvas'
            ) as HTMLCanvasElement | null;
            const snapshot = (
              window.__webglRenderer as
                | {
                    getBackbonePartInteractionDebugSnapshot?: () => {
                      hoveredRegionId: string | null;
                      hoverOutline: { regionId: string } | null;
                    };
                  }
                | undefined
            )?.getBackbonePartInteractionDebugSnapshot?.();
            return {
              hoveredRegionId: snapshot?.hoveredRegionId ?? null,
              outlineRegionId: snapshot?.hoverOutline?.regionId ?? null,
              cursor: canvas?.style.cursor ?? null,
              title: canvas?.title ?? null,
            };
          })
        )
        .toEqual({
          hoveredRegionId: target.regionId,
          outlineRegionId: target.regionId,
          cursor: 'pointer',
          title: 'Select part',
        });
    }
    await page.mouse.move(canvasBox.x - 10, canvasBox.y - 10);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const canvas = document.querySelector(
            '[data-testid="sequence-minimap"] canvas'
          ) as HTMLCanvasElement | null;
          const snapshot = (
            window.__webglRenderer as
              | {
                  getBackbonePartInteractionDebugSnapshot?: () => {
                    hoveredRegionId: string | null;
                    hoverOutline: { regionId: string } | null;
                  };
                }
              | undefined
          )?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            hoveredRegionId: snapshot?.hoveredRegionId ?? null,
            outlineRegionId: snapshot?.hoverOutline?.regionId ?? null,
            cursor: canvas?.style.cursor ?? null,
          };
        })
      )
      .toEqual({ hoveredRegionId: null, outlineRegionId: null, cursor: '' });

    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });

    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          const snapshot = (
            window.__webglRenderer as
              | {
                  getBackbonePartInteractionDebugSnapshot?: () => {
                    insertionBoundaryBp: number | null;
                    previewRegionOrder: ReadonlyArray<string> | null;
                  };
                }
              | undefined
          )?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            version: design?.version ?? null,
            order: design?.regions.map((region: { id: string }) => region.id) ?? [],
            insertionBoundaryBp: snapshot?.insertionBoundaryBp ?? null,
            previewRegionOrder: snapshot?.previewRegionOrder ?? null,
            highlightRange: window.__webglState?.highlightRange ?? null,
          };
        })
      )
      .toEqual({
        version: drag.before.version,
        order: drag.before.order,
        insertionBoundaryBp: null,
        previewRegionOrder: null,
        highlightRange: null,
      });

    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          const snapshot = (
            window.__webglRenderer as
              | {
                  getBackbonePartInteractionDebugSnapshot?: () => {
                    insertionBoundaryBp: number | null;
                    previewRegionOrder: ReadonlyArray<string> | null;
                  };
                }
              | undefined
          )?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            version: design?.version ?? null,
            order: design?.regions.map((region: { id: string }) => region.id) ?? [],
            primerCount: design?.designPrimers.length ?? null,
            insertionBoundaryBp: snapshot?.insertionBoundaryBp ?? null,
            previewRegionOrder: snapshot?.previewRegionOrder ?? null,
          };
        })
      )
      .toEqual({
        version: drag.before.version,
        order: drag.before.order,
        primerCount: drag.before.primerCount,
        insertionBoundaryBp: null,
        previewRegionOrder: null,
      });

    await page.getByTestId('map-pane-zoom-display').click();
    await expect(page.getByTestId('map-pane-zoom-display')).toHaveAttribute('data-at-rest', 'true');

    const activePartTargets = await page.evaluate(() => {
      const runtime = window as unknown as {
        __webglRenderer?: {
          getBackbonePartInteractionDebugSnapshot?: () => {
            parts: ReadonlyArray<{
              points: ReadonlyArray<{ x: number; y: number }>;
              payload: { regionId: string };
            }>;
          };
          hitTestBackbonePart?: (
            x: number,
            y: number
          ) => { payload?: { regionId?: string } } | null;
        };
        __webglState?: { width: number; height: number };
      };
      const renderer = runtime.__webglRenderer;
      const parts = renderer?.getBackbonePartInteractionDebugSnapshot?.().parts ?? [];
      const state = runtime.__webglState;
      const mapCanvas = document.querySelector(
        '[data-testid="sequence-minimap"] canvas'
      ) as HTMLCanvasElement | null;
      if (!state || !mapCanvas) return [];
      const rect = mapCanvas.getBoundingClientRect();
      return parts.flatMap((part) => {
        const visiblePoints = part.points.filter(
          (point) =>
            point.x >= 0 &&
            point.x <= state.width &&
            point.y >= 0 &&
            point.y <= state.height &&
            renderer?.hitTestBackbonePart?.(point.x, point.y)?.payload?.regionId ===
              part.payload.regionId
        );
        const point = visiblePoints[Math.floor(visiblePoints.length / 2)];
        return point
          ? [
              {
                regionId: part.payload.regionId,
                point: {
                  x: rect.left + (point.x / state.width) * rect.width,
                  y: rect.top + (point.y / state.height) * rect.height,
                },
              },
            ]
          : [];
      });
    });
    expect(activePartTargets).toHaveLength(4);
    for (const target of activePartTargets) {
      await page.mouse.move(target.point.x, target.point.y);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const snapshot = (
              window.__webglRenderer as
                | {
                    getBackbonePartInteractionDebugSnapshot?: () => {
                      hoveredRegionId: string | null;
                      hoverOutline: { color: number } | null;
                    };
                  }
                | undefined
            )?.getBackbonePartInteractionDebugSnapshot?.();
            return {
              hoveredRegionId: snapshot?.hoveredRegionId ?? null,
              outlineColor: snapshot?.hoverOutline?.color ?? null,
            };
          })
        )
        .toMatchObject({
          hoveredRegionId: target.regionId,
          outlineColor: expect.any(Number),
        });
      const active = await page.evaluate(() => {
        const snapshot = (
          window.__webglRenderer as
            | {
                getBackbonePartInteractionDebugSnapshot?: () => {
                  hoverOutline: { color: number } | null;
                };
              }
            | undefined
        )?.getBackbonePartInteractionDebugSnapshot?.();
        return { outlineColor: snapshot?.hoverOutline?.color ?? null };
      });
      expect(active.outlineColor).not.toBe(0x111827);
      expect(active.outlineColor).not.toBe(0xf8fafc);
    }
    const movedTarget = activePartTargets.find((target) => target.regionId === drag.movedRegionId);
    const previouslySelectedTarget = activePartTargets.find(
      (target) => target.regionId !== drag.movedRegionId
    );
    if (!movedTarget) throw new Error('Moved part did not expose post-drop part geometry.');
    if (!previouslySelectedTarget) {
      throw new Error('A second part did not expose geometry for right-click retargeting.');
    }
    await page.mouse.click(previouslySelectedTarget.point.x, previouslySelectedTarget.point.y);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.()
              .selectedOutlineRegionId ?? null
        )
      )
      .toBe(previouslySelectedTarget.regionId);
    await page.mouse.click(movedTarget.point.x, movedTarget.point.y, { button: 'right' });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.()
              .selectedOutlineRegionId ?? null
        )
      )
      .toBe(movedTarget.regionId);
    const componentOrientationAction = page.getByRole('menuitem', {
      name: 'Flip assembly part (reverse complement)',
    });
    const wholeSequenceViewAction = page.getByRole('menuitem', {
      name: 'Reverse complement viewing direction',
    });
    await expect(componentOrientationAction).toBeVisible();
    await expect(wholeSequenceViewAction).toBeVisible();
    await componentOrientationAction.click();

    await expect
      .poll(() =>
        page.evaluate((regionId) => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          const region = design?.regions.find(
            (candidate: { id: string }) => candidate.id === regionId
          );
          return region
            ? {
                version: design.version,
                sequence: region.sequence,
                sourceStart: region.sourceStart,
                sourceEnd: region.sourceEnd,
                primerCount: design.designPrimers.length,
              }
            : null;
        }, drag.movedRegionId)
      )
      .toEqual({
        version: drag.before.version + 1,
        sequence: reverseComplement(drag.before.sequence),
        sourceStart: drag.before.sourceLength - drag.before.sourceEnd,
        sourceEnd: drag.before.sourceLength - drag.before.sourceStart,
        primerCount: 0,
      });
    await expect(page.getByTestId('assembly-map-part-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('assembly-map-junction-toolbar')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('keeps provenance hover stable and geometrically exact across part actions', async ({
    page,
    electronApp,
  }) => {
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as { __webglExposeForTests?: boolean };
      runtime.__webglExposeForTests = true;
      return (
        window.__scenarios as {
          applyDevScenarioPreset: (presetId: string) => Promise<void>;
        }
      ).applyDevScenarioPreset('assembly-crossover-editing-showcase');
    });

    const canvas = page.getByTestId('sequence-minimap').locator('canvas').first();
    await expect(canvas).toBeVisible();
    await page.waitForFunction(
      () => window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().parts.length === 4,
      null,
      { timeout: 10_000 }
    );

    const geometry = await page.evaluate(() => {
      type Point = { x: number; y: number };
      type Part = {
        points: ReadonlyArray<Point>;
        payload: { regionId: string; rangeStart: number; rangeEnd: number };
      };
      const runtime = window as unknown as {
        __webglRenderer?: {
          getBackbonePartInteractionDebugSnapshot?: () => {
            parts: ReadonlyArray<Part>;
            selectedOutlineRegionId: string | null;
          };
          hitTestBackbonePart?: (
            x: number,
            y: number
          ) => { payload?: { regionId?: string } } | null;
        };
        __webglState?: {
          width: number;
          height: number;
          backboneSegments?: ReadonlyArray<{
            regionId?: string;
            strokeWidth?: number;
          }>;
        };
      };
      const mapCanvas = document.querySelector(
        '[data-testid="sequence-minimap"] canvas'
      ) as HTMLCanvasElement | null;
      const renderer = runtime.__webglRenderer;
      const state = runtime.__webglState;
      const snapshot = renderer?.getBackbonePartInteractionDebugSnapshot?.();
      if (!mapCanvas || !renderer || !state || !snapshot) return null;
      const part = snapshot.parts.find(
        (candidate) => candidate.payload.regionId !== snapshot.selectedOutlineRegionId
      );
      if (!part || part.points.length < 8) return null;
      const rect = mapCanvas.getBoundingClientRect();
      const toPage = (point: Point): Point => ({
        x: rect.left + (point.x / state.width) * rect.width,
        y: rect.top + (point.y / state.height) * rect.height,
      });
      const interiorNearBoundary = part.points[part.points.length - 2];
      const directHit = renderer.hitTestBackbonePart?.(
        interiorNearBoundary.x,
        interiorNearBoundary.y
      );
      const middleIndex = Math.floor(part.points.length / 2);
      const middle = part.points[middleIndex];
      const radialIndex = Math.floor(part.points.length / 3);
      const radial = part.points[radialIndex];
      const radialNext = part.points[radialIndex + 1];
      const tangentLength = Math.hypot(radialNext.x - radial.x, radialNext.y - radial.y);
      const normal = {
        x: -(radialNext.y - radial.y) / tangentLength,
        y: (radialNext.x - radial.x) / tangentLength,
      };
      const strokeWidth =
        state.backboneSegments?.find((segment) => segment.regionId === part.payload.regionId)
          ?.strokeWidth ?? 6;
      const expectedRadius = strokeWidth / 2 + 2;
      return {
        regionId: part.payload.regionId,
        directHitRegionId: directHit?.payload?.regionId ?? null,
        middle: toPage(middle),
        radialInside: toPage({
          x: radial.x + normal.x * (expectedRadius - 0.25),
          y: radial.y + normal.y * (expectedRadius - 0.25),
        }),
        radialOutside: toPage({
          x: radial.x + normal.x * (expectedRadius + 0.25),
          y: radial.y + normal.y * (expectedRadius + 0.25),
        }),
      };
    });
    expect(geometry).not.toBeNull();
    if (!geometry) return;
    expect(geometry.directHitRegionId).toBe(geometry.regionId);

    await page.mouse.move(geometry.radialInside.x, geometry.radialInside.y);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().hoveredRegionId ??
            null
        )
      )
      .toBe(geometry.regionId);

    await page.mouse.move(geometry.radialOutside.x, geometry.radialOutside.y);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().hoveredRegionId ??
            null
        )
      )
      .toBeNull();

    await page.mouse.move(geometry.middle.x, geometry.middle.y);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().hoveredRegionId ??
            null
        )
      )
      .toBe(geometry.regionId);
    const hoverSamples: Array<{ hoveredRegionId: string | null; outlineRegionId: string | null }> =
      [];
    for (let step = 0; step < 8; step += 1) {
      await page.mouse.move(geometry.middle.x + (step % 2 === 0 ? -0.2 : 0.2), geometry.middle.y);
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      hoverSamples.push(
        await page.evaluate(() => {
          const snapshot = window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            hoveredRegionId: snapshot?.hoveredRegionId ?? null,
            outlineRegionId: snapshot?.hoverOutline?.regionId ?? null,
          };
        })
      );
    }
    expect(hoverSamples).toEqual(
      Array.from({ length: 8 }, () => ({
        hoveredRegionId: geometry.regionId,
        outlineRegionId: geometry.regionId,
      }))
    );
  });

  mocloCatalogTest(
    'keeps the CIDAR schema in the drawer while searching real kit parts',
    async ({ page, electronApp, workspace }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await electronApp.evaluate(async ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
      });
      await page.waitForFunction(
        () =>
          typeof (window.__scenarios as { getDevScenarioPresetById?: unknown } | undefined)
            ?.getDevScenarioPresetById === 'function' &&
          typeof (window.__scenarios as { applyScenarioDev?: unknown } | undefined)
            ?.applyScenarioDev === 'function' &&
          !!window.__test,
        null,
        { timeout: 10_000 }
      );
      await expect
        .poll(
          () =>
            page.evaluate(async (workspaceRoot) => {
              const rows = (await window.electronAPI.db.select(
                `SELECT COUNT(*) AS candidate_count,
                        SUM(CASE WHEN f.file_kind = 'waypoint-sequence' THEN 1 ELSE 0 END) AS package_count,
                        SUM(CASE WHEN f.file_kind IN ('genbank', 'fasta', 'fastq') THEN 1 ELSE 0 END) AS product_file_count,
                        SUM(CASE WHEN LOWER(e.name) GLOB '*.gb' OR LOWER(e.name) GLOB '*.gbk' OR LOWER(e.name) GLOB '*.gbff' OR LOWER(e.name) GLOB '*.genbank' THEN 1 ELSE 0 END) AS filename_label_count
               FROM catalog_entities e
               JOIN catalog_entity_files f ON f.entity_id = e.id
               WHERE (e.type = 'sequence' OR f.file_kind = 'waypoint-sequence')
                 AND e.status = 'active'
                 AND f.status = 'current'
                 AND f.path LIKE ?
               `,
                [`${workspaceRoot}/sequences/kits/moclo-cidar/%`]
              )) as Array<{
                candidate_count: number;
                package_count: number;
                product_file_count: number;
                filename_label_count: number;
              }>;
              return {
                candidates: Number(rows[0]?.candidate_count ?? 0),
                packages: Number(rows[0]?.package_count ?? 0),
                productFiles: Number(rows[0]?.product_file_count ?? 0),
                filenameLabels: Number(rows[0]?.filename_label_count ?? 0),
              };
            }, workspace.dir),
          { timeout: 30_000 }
        )
        .toEqual({ candidates: 91, packages: 91, productFiles: 0, filenameLabels: 0 });
      await page.evaluate(() => {
        const runtime = window as unknown as { __webglExposeForTests?: boolean };
        runtime.__webglExposeForTests = true;
        const scenarios = window.__scenarios as unknown as {
          getDevScenarioPresetById: (id: string) => {
            factory: () => { workspace?: unknown; files?: unknown };
          } | null;
          applyScenarioDev: (scenario: unknown) => Promise<void>;
        };
        const preset = scenarios.getDevScenarioPresetById('cidar-moclo-red-fluorescent-tu');
        if (!preset) throw new Error('CIDAR preset is unavailable');
        const scenario = preset.factory();
        delete scenario.workspace;
        delete scenario.files;
        return scenarios.applyScenarioDev(scenario);
      });
      await page.evaluate(async (workspaceRoot) => {
        const bridge = window.__test as typeof window.__test & {
          setCompatibilityWorkspacePathForTest: (path: string) => Promise<void>;
          setWorkspaceFoldersForTest: (paths: string[]) => Promise<void>;
        };
        await bridge.setCompatibilityWorkspacePathForTest(workspaceRoot);
        await bridge.setWorkspaceFoldersForTest([workspaceRoot]);
      }, workspace.dir);

      await ensureAssemblyDrawerOpen(page);
      const builder = page.getByTestId('design-drawer');
      await expect(builder).toBeVisible();
      await expect(page.getByTestId('moclo-assembly-workspace')).toHaveCount(0);
      await expect(builder.getByRole('combobox', { name: 'Assembly schema' })).toBeVisible();
      await expect(page.getByTestId('sequence-minimap').locator('canvas').first()).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().parts.length ?? 0
          )
        )
        .toBe(5);

      const immutableBefore = await page.evaluate(() => {
        const store = window.__test?.getDesignStore?.();
        const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
        return design
          ? {
              version: design.version,
              order: design.regions.map((region: { id: string }) => region.id),
            }
          : null;
      });
      expect(immutableBefore).not.toBeNull();

      expect(
        await builder
          .getByTestId('moclo-drawer-schema-junction')
          .evaluateAll((junctions) =>
            junctions.map((junction) => junction.children[0]?.textContent)
          )
      ).toEqual(['TACT', 'AATG', 'AGGT', 'GCTT', 'GGAG']);

      await builder.getByTestId('moclo-drawer-part-picker-1').click();
      const picker = page.getByTestId('moclo-part-picker-popover');
      const candidateRows = picker.locator('[data-testid^="moclo-candidate-"]');
      await expect(candidateRows).toHaveCount(7, { timeout: 30_000 });
      expect(
        await candidateRows.evaluateAll((rows) =>
          rows.map((row) => row.textContent ?? '').filter((text) => /\.gb(?:k|ff)?\b/i.test(text))
        )
      ).toEqual([]);
      await expect(candidateRows.filter({ hasText: 'B0034' }).first()).toContainText('CIDAR MoClo');
      await expect(picker.getByRole('combobox', { name: 'Filter by MoClo kit' })).toHaveCount(0);
      await expect(picker.getByRole('combobox', { name: 'Filter by part type' })).toHaveCount(0);

      const search = picker.getByRole('searchbox', { name: 'Search parts for RBS' });
      await expect(search).toBeVisible();
      await search.fill('B0034');
      await expect(picker.getByText(/B0034/).first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('sequence-minimap').locator('canvas').first()).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().parts.length ?? 0
          )
        )
        .toBe(5);

      const immutableAfter = await page.evaluate(() => {
        const store = window.__test?.getDesignStore?.();
        const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
        return design
          ? {
              version: design.version,
              order: design.regions.map((region: { id: string }) => region.id),
            }
          : null;
      });
      expect(immutableAfter).toEqual(immutableBefore);

      const b0034Candidate = picker
        .locator('[data-testid^="moclo-candidate-"]')
        .filter({ hasText: 'B0034' })
        .first();
      await b0034Candidate.click();
      await expect(picker).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            const region = design?.regions[1];
            return design && region
              ? {
                  version: design.version,
                  regionId: region.id,
                  name: region.sourceSequenceName,
                  sourceType: region.sourceType,
                  upstream: region.rdOverhangs?.upstream,
                  downstream: region.rdOverhangs?.downstream,
                }
              : null;
          })
        )
        .toEqual({
          version: (immutableBefore?.version ?? 0) + 1,
          regionId: 'cidar-b0034m-bc',
          name: expect.stringContaining('B0034'),
          sourceType: 'rd',
          upstream: 'TACT',
          downstream: 'AATG',
        });
      await expect(page.getByTestId('sequence-minimap').locator('canvas').first()).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().parts.length ?? 0
          )
        )
        .toBe(5);
      expect(pageErrors).toEqual([]);
    }
  );

  ytkFactoryTest(
    'populates every real YTK picker from the owning workspace in a multi-root project',
    async ({ page, electronApp, workspace, ytkWorkspace }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await electronApp.evaluate(async ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
      });
      await page.waitForFunction(
        () => {
          const scenarios = window.__scenarios as
            | {
                applyScenarioDev?: unknown;
                ytkMocloFactoryExpressionCassette?: unknown;
              }
            | undefined;
          return (
            typeof scenarios?.applyScenarioDev === 'function' &&
            typeof scenarios.ytkMocloFactoryExpressionCassette === 'function' &&
            typeof window.__test?.mountFolderInPlace === 'function'
          );
        },
        null,
        { timeout: 10_000 }
      );
      await page.evaluate(() => {
        const runtime = window as unknown as { __webglExposeForTests?: boolean };
        runtime.__webglExposeForTests = true;
        const scenarios = window.__scenarios as unknown as {
          applyScenarioDev: (scenario: unknown) => Promise<void>;
          ytkMocloFactoryExpressionCassette: () => {
            workspace?: unknown;
            files?: unknown;
          };
        };
        const scenario = scenarios.ytkMocloFactoryExpressionCassette();
        delete scenario.workspace;
        delete scenario.files;
        return scenarios.applyScenarioDev(scenario);
      });
      await page.evaluate(async (workspaceRoot) => {
        await window.__test!.mountFolderInPlace!(workspaceRoot);
      }, workspace.dir);
      await page.evaluate(async (workspaceRoot) => {
        await window.__test!.mountFolderInPlace!(workspaceRoot);
      }, ytkWorkspace.dir);
      await expect
        .poll(() => page.evaluate(() => window.__test!.getWorkspaceRootPaths!()))
        .toEqual([workspace.dir, ytkWorkspace.dir]);
      await expect
        .poll(
          () =>
            page.evaluate(async (workspaceRoot) => {
              const rows = (await window.electronAPI.db.select(
                `SELECT COUNT(*) AS candidate_count
                 FROM catalog_entities e
                 JOIN catalog_entity_files f ON f.entity_id = e.id
                 WHERE e.type = 'sequence'
                   AND e.status = 'active'
                   AND f.status = 'current'
                   AND f.path LIKE ?`,
                [`${workspaceRoot}/sequences/kits/moclo-ytk/%`]
              )) as Array<{ candidate_count: number }>;
              return Number(rows[0]?.candidate_count ?? 0);
            }, ytkWorkspace.dir),
          { timeout: 45_000, message: 'The real workspace catalog should index all 96 YTK parts.' }
        )
        .toBe(96);

      await ensureAssemblyDrawerOpen(page);
      const builder = page.getByTestId('design-drawer');
      await expect(builder).toBeVisible();
      await expect(page.getByTestId('moclo-assembly-workspace')).toHaveCount(0);
      await expect(builder.getByRole('combobox', { name: 'Assembly schema' })).toHaveValue(
        'ytk:ytk-multigene-device:expression-cassette'
      );
      const terminatorPicker = builder.getByTestId('moclo-drawer-part-picker-2');
      await expect(terminatorPicker).toContainText('pYTK051');
      await expect(terminatorPicker).not.toContainText('ENO1');
      await expect(terminatorPicker).not.toContainText('BsaI fragment');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().parts.length ?? 0
          )
        )
        .toBe(4);

      const expectedSlots = [
        { index: 0, overhangs: 'AACG → TATG' },
        { index: 1, overhangs: 'TATG → ATCC' },
        { index: 2, overhangs: 'ATCC → GCTG' },
        { index: 3, overhangs: 'GCTG → AACG' },
      ];
      for (const slot of expectedSlots) {
        await builder.getByTestId(`moclo-drawer-part-picker-${slot.index}`).click();
        const picker = page.getByTestId('moclo-part-picker-popover');
        const candidateRows = picker.locator('[data-testid^="moclo-candidate-"]');
        await expect(candidateRows.first()).toBeVisible({ timeout: 45_000 });
        await expect(picker.getByText('No matching parts', { exact: true })).toHaveCount(0);
        await expect(candidateRows.filter({ hasText: slot.overhangs }).first()).toBeVisible();
        expect((await candidateRows.allTextContents()).join('\n')).not.toMatch(/\.gb(?:k|ff)?\b/i);
        await picker.getByRole('button', { name: 'Close part picker' }).click();
      }

      await terminatorPicker.click();
      const picker = page.getByTestId('moclo-part-picker-popover');
      const candidateRows = picker.locator('[data-testid^="moclo-candidate-"]');
      await expect(candidateRows.first()).toBeVisible();
      const search = picker.getByRole('searchbox', {
        name: 'Search parts for Type 4 terminator',
      });
      await expect(search).toHaveAttribute('placeholder', 'Search parts…');
      await expect(picker.getByRole('combobox', { name: 'Filter by MoClo kit' })).toHaveCount(0);
      await expect(picker.getByRole('combobox', { name: 'Filter by part type' })).toHaveCount(0);
      await expect(picker.getByText('Different part type', { exact: false })).toHaveCount(0);
      await search.fill('pYTK052');
      const replacement = candidateRows.filter({ hasText: 'pYTK052' }).first();
      await expect(replacement).toBeVisible({ timeout: 45_000 });
      await expect(replacement).not.toContainText(/\.gb(?:k|ff)?\b/i);
      await expect(replacement).not.toContainText('Different part type');
      await replacement.click();
      await expect(terminatorPicker).toContainText('pYTK052');
      await expect(terminatorPicker).not.toContainText('BsaI fragment');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            return design?.regions[2]?.sourceSequenceName ?? null;
          })
        )
        .toBe('pYTK052');

      await terminatorPicker.click();
      await expect(candidateRows.first()).toBeVisible({ timeout: 45_000 });
      await expect(picker.getByText('No matching parts', { exact: true })).toHaveCount(0);
      await picker
        .getByRole('searchbox', { name: 'Search parts for Type 4 terminator' })
        .fill('pYTK051');
      const restored = candidateRows.filter({ hasText: 'pYTK051' }).first();
      await expect(restored).toBeVisible({ timeout: 45_000 });
      await restored.click();
      await expect(terminatorPicker).toContainText('pYTK051');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            return design?.regions[2]?.sourceSequenceName ?? null;
          })
        )
        .toBe('pYTK051');
      await expect(page.getByTestId('sequence-minimap').locator('canvas').first()).toBeVisible();
      expect(pageErrors).toEqual([]);
    }
  );

  test('keeps the real CIDAR digest assembly in its fixed fusion-site order', async ({
    page,
    electronApp,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as { __webglExposeForTests?: boolean };
      runtime.__webglExposeForTests = true;
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('cidar-moclo-red-fluorescent-tu');
    });

    await ensureAssemblyDrawerOpen(page);
    const partCards = page.getByTestId('assembly-part-card');
    await expect(partCards).toHaveCount(5);
    expect(
      await partCards.evaluateAll((cards) =>
        cards.every(
          (card) =>
            !card.textContent?.includes('Insert') &&
            !card.textContent?.includes('Backbone') &&
            !card.textContent?.includes('Overhangs:')
        )
      )
    ).toBe(true);
    const productPrimerOverlays = page.locator(
      '[data-testid="junction-row-product"] [data-workbench-primer-overlay="true"]'
    );
    await expect(productPrimerOverlays).toHaveCount(5);
    await expect
      .poll(() =>
        productPrimerOverlays.evaluateAll((overlays) =>
          overlays.flatMap((overlay) =>
            JSON.parse(overlay.getAttribute('data-workbench-primer-overlay-drawn-primers') ?? '[]')
          )
        )
      )
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sourcePrimerId: 'scar-marker-0', isScarMarkerOnly: true }),
          expect.objectContaining({ sourcePrimerId: 'scar-marker-1', isScarMarkerOnly: true }),
          expect.objectContaining({ sourcePrimerId: 'scar-marker-2', isScarMarkerOnly: true }),
          expect.objectContaining({ sourcePrimerId: 'scar-marker-3', isScarMarkerOnly: true }),
          expect.objectContaining({ sourcePrimerId: 'scar-marker-4', isScarMarkerOnly: true }),
        ])
      );
    await expect(
      page.locator('[data-testid^="junction-field-handle-goldenGateOverhang-"]')
    ).toHaveCount(0);
    await expect(page.getByTestId('registered-assembly-source-rows-toggle')).toHaveCount(0);

    const canvas = page.getByTestId('sequence-minimap').locator('canvas').first();
    await expect(canvas).toBeVisible();
    await page.waitForFunction(
      () => {
        const snapshot = (
          window.__webglRenderer as
            | {
                getBackbonePartInteractionDebugSnapshot?: () => {
                  parts: ReadonlyArray<unknown>;
                };
              }
            | undefined
        )?.getBackbonePartInteractionDebugSnapshot?.();
        return snapshot?.parts.length === 5;
      },
      null,
      { timeout: 10_000 }
    );
    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('CIDAR assembly WebGL canvas has no screen geometry.');

    const fusionSites = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      if (!design) throw new Error('CIDAR design is unavailable.');
      const sequence = design.regions
        .map((region: { sequence: string }) => region.sequence)
        .join('');
      const junctions = (design.goldenGateJunctions ?? []).map(
        (junction: { junctionIndex: number; overhangStart: number; overhang: string }) => ({
          junctionIndex: junction.junctionIndex,
          overhang: junction.overhang,
          start: ((junction.overhangStart % sequence.length) + sequence.length) % sequence.length,
          actual: Array.from(
            { length: junction.overhang.length },
            (_, offset) => sequence[(junction.overhangStart + offset) % sequence.length]
          ).join(''),
        })
      );
      const scarMarkers = (window.__webglGenome?.primers ?? [])
        .filter((primer) => primer.isScarMarkerOnly)
        .map((primer) => ({ id: primer.id, start: primer.start, end: primer.end }));
      const genericJunctionAnnotations = (window.__webglRenderer?.genome?.features ?? []).filter(
        (feature) => feature.type === 'enforced_overhang'
      ).length;
      return { junctions, scarMarkers, genericJunctionAnnotations };
    });
    expect(fusionSites.junctions).toEqual([
      { junctionIndex: 0, overhang: 'TACT', start: 39, actual: 'TACT' },
      { junctionIndex: 1, overhang: 'AATG', start: 64, actual: 'AATG' },
      { junctionIndex: 2, overhang: 'AGGT', start: 749, actual: 'AGGT' },
      { junctionIndex: 3, overhang: 'GCTT', start: 882, actual: 'GCTT' },
      { junctionIndex: 4, overhang: 'GGAG', start: 0, actual: 'GGAG' },
    ]);
    expect(fusionSites.scarMarkers.toSorted((left, right) => left.start - right.start)).toEqual([
      { id: 'scar-marker-4', start: 0, end: 4 },
      { id: 'scar-marker-0', start: 39, end: 43 },
      { id: 'scar-marker-1', start: 64, end: 68 },
      { id: 'scar-marker-2', start: 749, end: 753 },
      { id: 'scar-marker-3', start: 882, end: 886 },
    ]);
    expect(fusionSites.genericJunctionAnnotations).toBe(0);

    await zoomAssemblyJunctionToNucleotideDetail(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const snapshot = window.__webglRenderer?.getPrimerDebugSnapshot?.();
          const scarHandles =
            window.__webglRenderer?.primerOverlay?.handleHitCache?.filter((handle) =>
              handle.payload.primerId.startsWith('scar-marker-')
            ).length ?? -1;
          return {
            loadedPrimers: snapshot?.loadedPrimers ?? -1,
            hasDrawnScarMarker: (snapshot?.roleCounts?.['scar-marker'] ?? 0) > 0,
            hasProductScarHighlight: (snapshot?.junctionScarHighlights ?? 0) > 0,
            hasStaggeredCut: (snapshot?.junctionCutIndicators ?? 0) > 0,
            hasIdentityLabel:
              (snapshot?.junctionIdentityLabels ?? 0) > 0 &&
              snapshot?.firstJunction?.identityLabel?.startsWith('BsaI J') === true,
            pbsHandles: snapshot?.pbsHandles ?? -1,
            scarHandles,
            hitRecords: snapshot?.hitRecords ?? -1,
          };
        })
      )
      .toEqual({
        loadedPrimers: 5,
        hasDrawnScarMarker: false,
        hasProductScarHighlight: true,
        hasStaggeredCut: true,
        hasIdentityLabel: true,
        pbsHandles: 0,
        scarHandles: 0,
        hitRecords: 0,
      });
    await page.getByTestId('map-pane-zoom-display').click();
    await expect(page.getByTestId('map-pane-zoom-display')).toHaveAttribute('data-at-rest', 'true');

    const drag = await page.evaluate(() => {
      type Point = { x: number; y: number };
      type PartRecord = {
        points: ReadonlyArray<Point>;
        payload: { regionId: string; rangeStart: number; rangeEnd: number };
      };
      const runtime = window as unknown as {
        __webglRenderer?: {
          getBackbonePartInteractionDebugSnapshot?: () => {
            parts: ReadonlyArray<PartRecord>;
          };
          selectionHandleLineAt?: (bp: number) => { outer: Point; inner: Point } | null;
        };
        __webglState?: { width: number; height: number };
      };
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const snapshot = runtime.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.();
      if (!design || !snapshot || !runtime.__webglState || design.regions.length !== 5) {
        throw new Error('CIDAR five-fragment direct-manipulation geometry is unavailable.');
      }
      const movedRegion = design.regions[1];
      const targetRegion = design.regions[3];
      const movedPart = snapshot.parts.find(
        (candidate) => candidate.payload.regionId === movedRegion.id
      );
      const targetPart = snapshot.parts.find(
        (candidate) => candidate.payload.regionId === targetRegion.id
      );
      if (!movedPart || !targetPart) {
        throw new Error('CIDAR source or target provenance arc is unavailable.');
      }
      const from = movedPart.points[Math.floor(movedPart.points.length / 3)];
      const targetBoundary = Math.round(
        targetPart.payload.rangeStart +
          (targetPart.payload.rangeEnd - targetPart.payload.rangeStart) * 0.85
      );
      const targetLine = runtime.__webglRenderer?.selectionHandleLineAt?.(targetBoundary);
      const to = targetLine
        ? {
            x: (targetLine.outer.x + targetLine.inner.x) / 2,
            y: (targetLine.outer.y + targetLine.inner.y) / 2,
          }
        : null;
      if (!from || !to) throw new Error('CIDAR provenance drag path is unavailable.');
      return {
        from,
        to,
        before: {
          version: design.version,
          order: design.regions.map((region: { id: string }) => region.id),
          names: design.regions.map(
            (region: { sourceSequenceName: string }) => region.sourceSequenceName
          ),
          lengths: design.regions.map((region: { sequence: string }) => region.sequence.length),
          primerCount: design.designPrimers.length,
          backboneSequenceId: design.backboneSequenceId,
        },
        stateWidth: runtime.__webglState.width,
        stateHeight: runtime.__webglState.height,
      };
    });
    expect(drag.before.names).toEqual([
      'J23106_AB',
      'B0034m_BC',
      'E1010m_CD',
      'B0015_DE',
      'DVA_AE',
    ]);
    expect(new Set(drag.before.lengths).size).toBeGreaterThan(3);
    expect(drag.before.primerCount).toBe(0);
    expect(drag.before.backboneSequenceId).toBe('sample-84ad4efb');

    const toPagePoint = (point: { x: number; y: number }) => ({
      x: canvasBox.x + (point.x / drag.stateWidth) * canvasBox.width,
      y: canvasBox.y + (point.y / drag.stateHeight) * canvasBox.height,
    });
    const from = toPagePoint(drag.from);
    const to = toPagePoint(drag.to);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });

    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          const snapshot = (
            window.__webglRenderer as
              | {
                  getBackbonePartInteractionDebugSnapshot?: () => {
                    insertionBoundaryBp: number | null;
                    previewRegionOrder: ReadonlyArray<string> | null;
                  };
                }
              | undefined
          )?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            version: design?.version ?? null,
            order: design?.regions.map((region: { id: string }) => region.id) ?? [],
            insertionBoundaryBp: snapshot?.insertionBoundaryBp ?? null,
            previewRegionOrder: snapshot?.previewRegionOrder ?? null,
          };
        })
      )
      .toEqual({
        version: drag.before.version,
        order: drag.before.order,
        insertionBoundaryBp: null,
        previewRegionOrder: null,
      });

    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return {
            version: design?.version ?? null,
            order: design?.regions.map((region: { id: string }) => region.id) ?? [],
          };
        })
      )
      .toEqual({ version: drag.before.version, order: drag.before.order });
    expect(pageErrors).toEqual([]);
  });

  test('drags forward and reverse primer PBS endpoints on the real assembly map', async ({
    page,
    electronApp,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as {
        __webglExposeForTests?: boolean;
      };
      runtime.__webglExposeForTests = true;
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
    });
    await page.waitForFunction(
      () => {
        const runtime = window as unknown as {
          __webglRenderer?: { getPrimerDebugSnapshot?: () => { pbsHandles?: number } };
        };
        return (runtime.__webglRenderer?.getPrimerDebugSnapshot?.().pbsHandles ?? 0) >= 2;
      },
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as {
        __webglSetZoom?: (zoom: number) => void;
      };
      runtime.__webglSetZoom?.(2);
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __webglState?: { zoom?: number } }).__webglState?.zoom ?? null
        )
      )
      .toBe(2);
    await page.waitForFunction(
      () => {
        const runtime = window as unknown as {
          __webglRenderer?: { getPrimerDebugSnapshot?: () => { pbsHandles?: number } };
        };
        return (runtime.__webglRenderer?.getPrimerDebugSnapshot?.().pbsHandles ?? 0) >= 2;
      },
      null,
      { timeout: 10_000 }
    );

    const before = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      return design
        ? {
            version: design.version,
            regions: design.regions.map((region: { id: string; sequence: string }) => ({
              id: region.id,
              sequence: region.sequence,
            })),
            spacers: design.spacers.map((spacer: { junctionIndex: number; sequence: string }) => ({
              junctionIndex: spacer.junctionIndex,
              sequence: spacer.sequence,
            })),
            productSequence: design.assemblyResult?.productSequence ?? null,
            primers: design.designPrimers.flatMap(
              (pair: {
                fragmentIndex: number;
                forward: {
                  id: string;
                  sequence: string;
                  tm: number | null;
                  pbs: { start: number; end: number };
                };
                reverse: {
                  id: string;
                  sequence: string;
                  tm: number | null;
                  pbs: { start: number; end: number };
                };
              }) => [
                {
                  ...pair.forward,
                  fragmentIndex: pair.fragmentIndex,
                  direction: 'forward' as const,
                },
                {
                  ...pair.reverse,
                  fragmentIndex: pair.fragmentIndex,
                  direction: 'reverse' as const,
                },
              ]
            ),
          }
        : null;
    });
    expect(before).not.toBeNull();

    const forward = await dragAssemblyMapPrimerPbs(page, 'forward', 75);
    const forwardBefore = before?.primers.find(
      (primer) => primer.fragmentIndex === forward.fragmentIndex && primer.direction === 'forward'
    );
    expect(forwardBefore).toBeDefined();
    await expect
      .poll(() =>
        page.evaluate(
          ({ fragmentIndex, direction }) => {
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            const pair = design?.designPrimers.find(
              (candidate: { fragmentIndex: number }) => candidate.fragmentIndex === fragmentIndex
            );
            const primer = direction === 'forward' ? pair?.forward : pair?.reverse;
            return primer ? primer.pbs.end - primer.pbs.start : null;
          },
          {
            fragmentIndex: forwardBefore?.fragmentIndex ?? -1,
            direction: 'forward',
          }
        )
      )
      .toBe((forwardBefore?.pbs.end ?? 0) - (forwardBefore?.pbs.start ?? 0) + 75);
    await expect
      .poll(() => readAssemblyMapPrimerPreview(page, forward, 'forward'))
      .toMatchObject({
        renderedAnchor: forward.targetBoundary,
        genomeAnchor: forward.targetBoundary,
        designVersion: forward.designVersion + 1,
      });

    const reverse = await dragAssemblyMapPrimerPbs(page, 'reverse', 75);
    const reverseBefore = before?.primers.find(
      (primer) => primer.fragmentIndex === reverse.fragmentIndex && primer.direction === 'reverse'
    );
    expect(reverseBefore).toBeDefined();
    await expect
      .poll(() =>
        page.evaluate(
          ({ fragmentIndex, direction }) => {
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            const pair = design?.designPrimers.find(
              (candidate: { fragmentIndex: number }) => candidate.fragmentIndex === fragmentIndex
            );
            const primer = direction === 'forward' ? pair?.forward : pair?.reverse;
            return primer ? primer.pbs.end - primer.pbs.start : null;
          },
          {
            fragmentIndex: reverseBefore?.fragmentIndex ?? -1,
            direction: 'reverse',
          }
        )
      )
      .toBe((reverseBefore?.pbs.end ?? 0) - (reverseBefore?.pbs.start ?? 0) + 75);
    await expect
      .poll(() => readAssemblyMapPrimerPreview(page, reverse, 'reverse'))
      .toMatchObject({
        renderedAnchor: reverse.targetBoundary,
        genomeAnchor: reverse.targetBoundary,
        designVersion: reverse.designVersion + 1,
      });

    const after = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      return design
        ? {
            version: design.version,
            regions: design.regions.map((region: { id: string; sequence: string }) => ({
              id: region.id,
              sequence: region.sequence,
            })),
            spacers: design.spacers.map((spacer: { junctionIndex: number; sequence: string }) => ({
              junctionIndex: spacer.junctionIndex,
              sequence: spacer.sequence,
            })),
            productSequence: design.assemblyResult?.productSequence ?? null,
            primers: design.designPrimers.flatMap(
              (pair: {
                fragmentIndex: number;
                forward: {
                  id: string;
                  sequence: string;
                  tm: number | null;
                  pbs: { start: number; end: number };
                };
                reverse: {
                  id: string;
                  sequence: string;
                  tm: number | null;
                  pbs: { start: number; end: number };
                };
              }) => [
                {
                  ...pair.forward,
                  fragmentIndex: pair.fragmentIndex,
                  direction: 'forward' as const,
                },
                {
                  ...pair.reverse,
                  fragmentIndex: pair.fragmentIndex,
                  direction: 'reverse' as const,
                },
              ]
            ),
          }
        : null;
    });
    expect(after?.version).toBe((before?.version ?? 0) + 2);
    expect(after?.regions).toEqual(before?.regions);
    expect(after?.spacers).toEqual(before?.spacers);
    expect(after?.productSequence).toBe(before?.productSequence);
    const changedPrimerKeys = after?.primers
      .filter(
        (primer: { fragmentIndex: number; direction: PrimerDirection; sequence: string }) =>
          primer.sequence !==
          before?.primers.find(
            (candidate) =>
              candidate.fragmentIndex === primer.fragmentIndex &&
              candidate.direction === primer.direction
          )?.sequence
      )
      .map(
        (primer: { fragmentIndex: number; direction: PrimerDirection }) =>
          `${primer.fragmentIndex}:${primer.direction}`
      );
    expect(changedPrimerKeys?.sort()).toEqual(
      [`${forwardBefore?.fragmentIndex}:forward`, `${reverseBefore?.fragmentIndex}:reverse`].sort()
    );

    expect(pageErrors).toEqual([]);
  });

  test('previews and commits paired source crossovers on the selected provenance arc', async ({
    page,
    electronApp,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as { __webglExposeForTests?: boolean };
      runtime.__webglExposeForTests = true;
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-crossover-editing-showcase');
    });

    const map = page.getByTestId('sequence-minimap');
    const canvas = map.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('Assembly WebGL canvas has no screen geometry.');
    const middlePartPoint = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const runtime = window as unknown as {
        __webglRenderer?: {
          selectionHandleLineAt?: (bp: number) => {
            outer: { x: number; y: number };
            inner: { x: number; y: number };
          } | null;
        };
        __webglState?: { width: number; height: number };
      };
      if (!design || design.regions.length !== 4 || !runtime.__webglState) {
        throw new Error('Four-part crossover design is not active.');
      }
      const middleBp =
        design.regions[0].sequence.length + Math.floor(design.regions[1].sequence.length / 2);
      const line = runtime.__webglRenderer?.selectionHandleLineAt?.(middleBp);
      if (!line) throw new Error('Middle provenance arc is not drawable.');
      return {
        point: {
          x: line.inner.x + (line.outer.x - line.inner.x) * 0.1,
          y: line.inner.y + (line.outer.y - line.inner.y) * 0.1,
        },
        stateWidth: runtime.__webglState.width,
        stateHeight: runtime.__webglState.height,
      };
    });
    await page.mouse.click(
      canvasBox.x + (middlePartPoint.point.x / middlePartPoint.stateWidth) * canvasBox.width,
      canvasBox.y + (middlePartPoint.point.y / middlePartPoint.stateHeight) * canvasBox.height
    );

    await page.waitForFunction(
      () =>
        (
          window.__webglRenderer?.getBackboneBoundaryHandleDebugSnapshot?.() as
            | ReadonlyArray<unknown>
            | undefined
        )?.length === 2,
      null,
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('assembly-map-part-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('assembly-map-junction-toolbar')).toHaveCount(0);

    const drag = await page.evaluate(() => {
      type HandleRecord = {
        x: number;
        y: number;
        payload: {
          regionId: string;
          side: 'upstream' | 'downstream';
          boundaryBp: number;
        };
      };
      const runtime = window as unknown as {
        __webglRenderer?: {
          getBackboneBoundaryHandleDebugSnapshot?: () => ReadonlyArray<HandleRecord>;
          selectionHandleLineAt?: (bp: number) => {
            outer: { x: number; y: number };
            inner: { x: number; y: number };
          } | null;
        };
        __webglState?: { width: number; height: number; highlightRange?: [number, number] | null };
      };
      const handle = runtime.__webglRenderer
        ?.getBackboneBoundaryHandleDebugSnapshot?.()
        .find((candidate) => candidate.payload.side === 'downstream');
      const targetBoundary = (handle?.payload.boundaryBp ?? 0) + 3;
      const targetLine = runtime.__webglRenderer?.selectionHandleLineAt?.(targetBoundary);
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      if (!handle || !targetLine || !runtime.__webglState || !design) {
        throw new Error('Downstream crossover handle is not draggable.');
      }
      const assembledSequence = design.regions
        .map((region: { sequence: string }) => region.sequence)
        .join('');
      return {
        from: { x: handle.x, y: handle.y },
        to: {
          x: (targetLine.outer.x + targetLine.inner.x) / 2,
          y: (targetLine.outer.y + targetLine.inner.y) / 2,
        },
        targetBoundary,
        regionId: handle.payload.regionId,
        stateWidth: runtime.__webglState.width,
        stateHeight: runtime.__webglState.height,
        before: {
          version: design.version,
          sourceBoundaries: design.regions.map(
            (region: { id: string; sourceStart: number; sourceEnd: number }) => ({
              id: region.id,
              sourceStart: region.sourceStart,
              sourceEnd: region.sourceEnd,
            })
          ),
          assembledSequence,
        },
      };
    });
    const pagePoint = (point: { x: number; y: number }) => ({
      x: canvasBox.x + (point.x / drag.stateWidth) * canvasBox.width,
      y: canvasBox.y + (point.y / drag.stateHeight) * canvasBox.height,
    });
    const from = pagePoint(drag.from);
    const to = pagePoint(drag.to);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });

    await expect
      .poll(() =>
        page.evaluate(
          ({ regionId }) => {
            type HandleRecord = {
              payload: { regionId: string; side: string; boundaryBp: number };
            };
            const runtime = window as unknown as {
              __webglRenderer?: {
                getBackboneBoundaryHandleDebugSnapshot?: () => ReadonlyArray<HandleRecord>;
              };
              __webglState?: { highlightRange?: [number, number] | null };
            };
            const preview = runtime.__webglRenderer
              ?.getBackboneBoundaryHandleDebugSnapshot?.()
              .find(
                (candidate) =>
                  candidate.payload.regionId === regionId && candidate.payload.side === 'downstream'
              );
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            return {
              renderedBoundary: preview?.payload.boundaryBp ?? null,
              version: design?.version ?? null,
              sourceBoundaries: design?.regions.map(
                (region: { id: string; sourceStart: number; sourceEnd: number }) => ({
                  id: region.id,
                  sourceStart: region.sourceStart,
                  sourceEnd: region.sourceEnd,
                })
              ),
              highlightRange: runtime.__webglState?.highlightRange ?? null,
            };
          },
          { regionId: drag.regionId }
        )
      )
      .toEqual({
        renderedBoundary: drag.targetBoundary,
        version: drag.before.version,
        sourceBoundaries: drag.before.sourceBoundaries,
        highlightRange: null,
      });

    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return design
            ? {
                version: design.version,
                sourceBoundaries: design.regions.map(
                  (region: { id: string; sourceStart: number; sourceEnd: number }) => ({
                    id: region.id,
                    sourceStart: region.sourceStart,
                    sourceEnd: region.sourceEnd,
                  })
                ),
                assembledSequence: design.regions
                  .map((region: { sequence: string }) => region.sequence)
                  .join(''),
                highlightRange: window.__webglState?.highlightRange ?? null,
              }
            : null;
        })
      )
      .toEqual({
        version: drag.before.version + 2,
        sourceBoundaries: drag.before.sourceBoundaries.map((boundary, index) =>
          index === 1
            ? { ...boundary, sourceEnd: boundary.sourceEnd + 3 }
            : index === 2
              ? { ...boundary, sourceStart: boundary.sourceStart + 3 }
              : boundary
        ),
        assembledSequence: drag.before.assembledSequence,
        highlightRange: null,
      });

    expect(pageErrors).toEqual([]);
  });

  test('keeps cleared primers absent when a spacer is typed on the assembly map', async ({
    page,
    electronApp,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as { __webglExposeForTests?: boolean };
      runtime.__webglExposeForTests = true;
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
    });
    await page.waitForFunction(
      () => (window.__webglRenderer?.getPrimerDebugSnapshot?.().pbsHandles ?? 0) >= 2,
      null,
      { timeout: 10_000 }
    );
    await ensureAssemblyDrawerOpen(page);
    const initialGenomeLength = await page.evaluate(() => window.__webglGenome?.length ?? null);
    expect(initialGenomeLength).not.toBeNull();

    await page.getByTestId('clear-assembly-draft-button').click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return {
            primerCount: design?.designPrimers.length ?? null,
            junctionCount:
              design?.goldenGateJunctions?.length ?? design?.homologyRegions.length ?? null,
            assemblyState: design?.assemblyState ?? null,
            autoDraftPrimers: design?.assemblyWorkbench?.autoDraftPrimers ?? null,
            primerHandles: window.__webglRenderer?.getPrimerDebugSnapshot?.().pbsHandles ?? null,
          };
        })
      )
      .toEqual({
        primerCount: 0,
        junctionCount: 0,
        assemblyState: 'drafting',
        autoDraftPrimers: false,
        primerHandles: 0,
      });

    await clickAssemblyJunctionOnMap(page);
    await page.keyboard.type('aR');

    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return {
            spacer: design?.spacers[0]?.sequence ?? '',
            genomeLength: window.__webglGenome?.length ?? null,
            primerCount: design?.designPrimers.length ?? null,
            junctionCount:
              design?.goldenGateJunctions?.length ?? design?.homologyRegions.length ?? null,
            assemblyState: design?.assemblyState ?? null,
            autoDraftPrimers: design?.assemblyWorkbench?.autoDraftPrimers ?? null,
            primerHandles: window.__webglRenderer?.getPrimerDebugSnapshot?.().pbsHandles ?? null,
            primerEditIntents: design?.assemblyWorkbench?.primerEditIntents.length ?? 0,
          };
        })
      )
      .toEqual({
        spacer: 'aR',
        genomeLength: (initialGenomeLength ?? 0) + 2,
        primerCount: 0,
        junctionCount: 0,
        assemblyState: 'drafting',
        autoDraftPrimers: false,
        primerHandles: 0,
        primerEditIntents: 0,
      });
    expect(pageErrors).toEqual([]);
  });

  test('types spacers and drags primer handles directly on the assembly map', async ({
    page,
    electronApp,
  }) => {
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as { __webglExposeForTests?: boolean };
      runtime.__webglExposeForTests = true;
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
    });
    await page.waitForFunction(
      () => (window.__webglRenderer?.getPrimerDebugSnapshot?.().pbsHandles ?? 0) >= 2,
      null,
      { timeout: 10_000 }
    );

    await ensureAssemblyDrawerOpen(page);
    const productRow = page.getByTestId('registered-assembly-pan-surface-product').first();
    await productRow.hover();
    const drawerHandle = productRow.getByTestId('junction-field-handle-primerPbs-pbs-end').first();
    await expect(drawerHandle).toHaveAttribute(
      'data-handle-visual-contract',
      'assembly-primer-handle-v1'
    );
    const handleParity = await page.evaluate(() => {
      const drawerButton = document.querySelector<HTMLElement>(
        '[data-testid="registered-assembly-pan-surface-product"] [data-testid="junction-field-handle-primerPbs-pbs-end"]'
      );
      const drawerGrip = document.querySelector<HTMLElement>(
        '[data-testid="registered-assembly-pan-surface-product"] [data-testid="junction-field-handle-grip-primerPbs-pbs-end"]'
      );
      const drawerGuide = document.querySelector<HTMLElement>(
        '[data-testid="registered-assembly-pan-surface-product"] [data-testid="junction-field-handle-line-primerPbs-pbs-end"]'
      );
      const webglHandle = (
        window.__webglRenderer?.getPrimerDebugSnapshot?.() as
          | {
              firstDrawnPrimer?: {
                pbsHandle?: {
                  visual?: {
                    contractId: string;
                    hitWidthPx: number;
                    hitHeightPx: number;
                    gripWidthPx: number;
                    gripHeightPx: number;
                    gripRadiusPx: number;
                    gripBorderWidthPx: number;
                    guideWidthPx: number;
                    guideDashPx: number;
                    guideGapPx: number;
                  };
                } | null;
              } | null;
            }
          | undefined
      )?.firstDrawnPrimer?.pbsHandle;
      if (!drawerButton || !drawerGrip || !drawerGuide || !webglHandle?.visual) return null;
      const buttonRect = drawerButton.getBoundingClientRect();
      const gripRect = drawerGrip.getBoundingClientRect();
      const gripStyle = getComputedStyle(drawerGrip);
      const guideStyle = getComputedStyle(drawerGuide);
      return {
        drawer: {
          hitWidthPx: buttonRect.width,
          hitHeightPx: buttonRect.height,
          gripWidthPx: gripRect.width,
          gripHeightPx: gripRect.height,
          gripRadiusPx: Number.parseFloat(gripStyle.borderRadius),
          gripBorderWidthPx: Number.parseFloat(gripStyle.borderLeftWidth),
          guideWidthPx: Number.parseFloat(guideStyle.width),
          guidePatternPx: Number.parseFloat(guideStyle.backgroundSize.split(' ')[1] ?? ''),
        },
        webgl: webglHandle.visual,
      };
    });
    expect(handleParity).not.toBeNull();
    if (!handleParity) throw new Error('Assembly primer handle parity state was not rendered.');
    expect(handleParity?.webgl).toMatchObject({
      contractId: 'assembly-primer-handle-v1',
      hitWidthPx: handleParity.drawer.hitWidthPx,
      hitHeightPx: handleParity.drawer.hitHeightPx,
      gripWidthPx: handleParity.drawer.gripWidthPx,
      gripHeightPx: handleParity.drawer.gripHeightPx,
      gripRadiusPx: handleParity.drawer.gripRadiusPx,
      gripBorderWidthPx: handleParity.drawer.gripBorderWidthPx,
      guideWidthPx: handleParity.drawer.guideWidthPx,
      guideDashPx: 2,
      guideGapPx: 3,
    });
    expect(handleParity.drawer.guidePatternPx).toBe(
      handleParity.webgl.guideDashPx + handleParity.webgl.guideGapPx
    );

    const shapeControl = page.getByTestId('sequence-minimap-shape-control');
    await expect(shapeControl).toHaveAttribute('data-topology-mode', 'shape');
    await expect(shapeControl.locator('.sequence-map-topology-marker')).toHaveCount(3);
    const shapeSlider = page.getByTestId('sequence-map-topology-slider');
    await shapeSlider.focus();
    await page.keyboard.press('End');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return {
            viewMorph: window.__webglState?.morph ?? null,
            designTopology: design?.topology ?? null,
          };
        })
      )
      .toEqual({ viewMorph: 0, designTopology: 'circular' });
    await page.keyboard.press('Home');
    await expect.poll(() => page.evaluate(() => window.__webglState?.morph ?? null)).toBe(1);

    const initialGenomeLength = await page.evaluate(() => window.__webglGenome?.length ?? null);
    expect(initialGenomeLength).not.toBeNull();
    await clickAssemblyJunctionOnMap(page);
    const junctionBp = await zoomAssemblyJunctionToNucleotideDetail(page);
    await expect(page.getByTestId('assembly-map-part-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('assembly-map-junction-toolbar')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const renderer = window.__webglRenderer as
            | {
                getCursorDebugSnapshot?: () => {
                  position: number | null;
                  blinking: boolean;
                };
              }
            | undefined;
          const caret = renderer?.getCursorDebugSnapshot?.();
          return {
            statePosition: window.__webglState?.cursorPosition ?? null,
            stateBlinking: window.__webglState?.cursorBlinking ?? false,
            caret: caret ? { position: caret.position, blinking: caret.blinking } : null,
          };
        })
      )
      .toEqual({
        statePosition: junctionBp,
        stateBlinking: true,
        caret: { position: junctionBp, blinking: true },
      });
    const initialCaretVisibility = await page.evaluate(() => {
      const renderer = window.__webglRenderer as
        | { getCursorDebugSnapshot?: () => { visible: boolean } }
        | undefined;
      return renderer?.getCursorDebugSnapshot?.().visible ?? null;
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const renderer = window.__webglRenderer as
              | { getCursorDebugSnapshot?: () => { visible: boolean } }
              | undefined;
            return renderer?.getCursorDebugSnapshot?.().visible;
          }),
        { timeout: 1_500, intervals: [50] }
      )
      .not.toBe(initialCaretVisibility);

    for (const key of ['a', 'Shift+R', 'n', 'Shift+Y']) {
      await page.keyboard.press(key);
    }
    await expect
      .poll(() =>
        page.evaluate(
          ({ spacerStart }) => {
            const store = window.__test?.getDesignStore?.();
            const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
            const genomeLength = window.__webglGenome?.length ?? 0;
            const fwdMap = (
              window.__webglRenderer as
                | { sequenceTrack?: { fwdMap?: Map<number, { text?: string }> } }
                | undefined
            )?.sequenceTrack?.fwdMap;
            const renderedBases = Array.from({ length: 4 }, (_, offset) => {
              const targetBp = spacerStart + offset;
              return [...(fwdMap?.entries() ?? [])].find(
                ([renderBp]) =>
                  genomeLength > 0 &&
                  ((renderBp % genomeLength) + genomeLength) % genomeLength === targetBp
              )?.[1]?.text;
            });
            return {
              spacer: design?.spacers[0]?.sequence ?? '',
              genomeLength,
              renderedBases,
              cursorPosition: window.__webglState?.cursorPosition ?? null,
            };
          },
          { spacerStart: junctionBp }
        )
      )
      .toEqual({
        spacer: 'aRnY',
        genomeLength: (initialGenomeLength ?? 0) + 4,
        renderedBases: ['a', 'R', 'n', 'Y'],
        cursorPosition: junctionBp + 4,
      });

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('k');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Backspace');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return {
            spacer: design?.spacers[0]?.sequence ?? '',
            cursorPosition: window.__webglState?.cursorPosition ?? null,
            cursorBlinking: window.__webglState?.cursorBlinking ?? false,
            caret: (() => {
              const renderer = window.__webglRenderer as
                | {
                    getCursorDebugSnapshot?: () => {
                      position: number | null;
                      blinking: boolean;
                    };
                  }
                | undefined;
              const caret = renderer?.getCursorDebugSnapshot?.();
              return caret ? { position: caret.position, blinking: caret.blinking } : null;
            })(),
          };
        })
      )
      .toEqual({
        spacer: 'aRkY',
        cursorPosition: junctionBp + 3,
        cursorBlinking: true,
        caret: { position: junctionBp + 3, blinking: true },
      });

    await page.keyboard.press('x');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return design?.spacers[0]?.sequence ?? '';
        })
      )
      .toBe('aRkY');

    const designVersionBeforeNavigation = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      return design?.version ?? null;
    });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const designId = store?.activeDesignId ?? null;
          const design = designId ? store?.designs[designId] : null;
          const bridge = designId
            ? (
                window.__test as
                  | {
                      sequenceSelection?: Record<
                        string,
                        {
                          getSelection: () =>
                            | { kind: 'none' }
                            | { kind: 'cursor'; position: number }
                            | {
                                kind: 'range';
                                start: number;
                                end: number;
                                wraps?: boolean;
                              };
                        }
                      >;
                    }
                  | undefined
              )?.sequenceSelection?.[designId]
            : null;
          return {
            selection: bridge?.getSelection() ?? null,
            cursorPosition: window.__webglState?.cursorPosition ?? null,
            cursorBlinking: window.__webglState?.cursorBlinking ?? false,
            spacer: design?.spacers[0]?.sequence ?? '',
            version: design?.version ?? null,
          };
        })
      )
      .toEqual({
        selection: { kind: 'cursor', position: junctionBp + 5 },
        cursorPosition: junctionBp + 5,
        cursorBlinking: false,
        spacer: 'aRkY',
        version: designVersionBeforeNavigation,
      });

    await page.keyboard.press('ArrowLeft');
    await expect
      .poll(() =>
        page.evaluate(() => ({
          cursorPosition: window.__webglState?.cursorPosition ?? null,
          cursorBlinking: window.__webglState?.cursorBlinking ?? false,
        }))
      )
      .toEqual({ cursorPosition: junctionBp + 4, cursorBlinking: true });

    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowRight');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const designId = store?.activeDesignId ?? null;
          const design = designId ? store?.designs[designId] : null;
          const bridge = designId
            ? (
                window.__test as
                  | {
                      sequenceSelection?: Record<
                        string,
                        {
                          getSelection: () =>
                            | { kind: 'none' }
                            | { kind: 'cursor'; position: number }
                            | {
                                kind: 'range';
                                start: number;
                                end: number;
                                wraps?: boolean;
                              };
                        }
                      >;
                    }
                  | undefined
              )?.sequenceSelection?.[designId]
            : null;
          return {
            selection: bridge?.getSelection() ?? null,
            highlightRange: window.__webglState?.highlightRange ?? null,
            cursorPosition: window.__webglState?.cursorPosition ?? null,
            cursorBlinking: window.__webglState?.cursorBlinking ?? false,
            spacer: design?.spacers[0]?.sequence ?? '',
            version: design?.version ?? null,
          };
        })
      )
      .toEqual({
        selection: { kind: 'range', start: junctionBp + 3, end: junctionBp + 4 },
        highlightRange: [junctionBp + 3, junctionBp + 4],
        cursorPosition: null,
        cursorBlinking: false,
        spacer: 'aRkY',
        version: designVersionBeforeNavigation,
      });

    for (const direction of ['forward', 'reverse'] as const) {
      const gesture = await beginAssemblyMapPrimerPbsDrag(page, direction, 2);
      const committedAnchorBefore = direction === 'forward' ? gesture.end : gesture.start;
      await expect
        .poll(() => readAssemblyMapPrimerPreview(page, gesture, direction))
        .toMatchObject({
          renderedAnchor: gesture.targetBoundary,
          genomeAnchor: committedAnchorBefore,
          genomeBases: gesture.canonicalBases,
          canonicalBases: gesture.canonicalBases,
          designVersion: gesture.designVersion,
          renderedTextGlyphs: gesture.renderedTextGlyphs + 2,
        });
      await page.mouse.up();
      await expect
        .poll(() => readAssemblyMapPrimerPreview(page, gesture, direction))
        .toMatchObject({
          renderedAnchor: gesture.targetBoundary,
          genomeAnchor: gesture.targetBoundary,
          designVersion: gesture.designVersion + 1,
          renderedTextGlyphs: gesture.renderedTextGlyphs + 2,
        });
      const committedPreview = await readAssemblyMapPrimerPreview(page, gesture, direction);
      expect(committedPreview.genomeBases).toBe(committedPreview.canonicalBases);
      expect(committedPreview.genomeBases).toHaveLength(gesture.canonicalBases.length + 2);
    }
    await expect(page.getByTestId('assembly-map-part-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('assembly-map-junction-toolbar')).toHaveCount(0);
  });

  test('keeps editable parts and junction workbench cards in separate drawer steps', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('real-assembly-goldengate-pcr-pcr');
    });

    await ensureAssemblyDrawerOpen(page);
    const partsStep = page.getByTestId('assembly-drawer-step-parts');
    const assemblyStep = page.getByTestId('assembly-drawer-step-assembly');
    const story = partsStep.getByTestId('assembly-product-segment-list');
    await expect(story).toBeVisible();

    await expect(partsStep.getByTestId('assembly-part-card')).toHaveCount(2);
    await expect(partsStep.getByTestId('junction-workbench-card')).toHaveCount(0);
    await expect(partsStep.locator('[data-assembly-inline-story-kind]')).toHaveCount(0);
    await expect(partsStep.getByTestId('assembly-card-view-toggle')).toHaveCount(0);
    await expect(partsStep.getByTestId('assembly-pcr-product-list')).toHaveCount(0);

    const workbenchStory = assemblyStep.getByTestId('assembly-workbench-story');
    const firstJunction = workbenchStory.getByTestId('junction-workbench-card').nth(0);
    const closureJunction = workbenchStory.getByTestId('junction-workbench-card').nth(1);
    await expect(workbenchStory).toBeVisible();
    await expect(workbenchStory.getByTestId('junction-workbench-card')).toHaveCount(2);
    await expect(firstJunction).toHaveAttribute('data-closes-circle', 'false');
    await expect(closureJunction).toHaveAttribute('data-closes-circle', 'true');
    await expect(firstJunction).not.toContainText('Part 1 → Part 2');
    await expect(closureJunction).not.toContainText('Part 2 → Part 1');
    await expect(closureJunction).not.toContainText('Closes circle');
    await expect(firstJunction.getByText('J1', { exact: true })).toHaveCount(0);
    await expect(closureJunction.getByText('J2', { exact: true })).toHaveCount(0);
    await expect(assemblyStep.getByTestId('assembly-workbench-story-part-0')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('assembly-workbench-story-part-1')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('assembly-card-view-toggle')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('assembly-pcr-product-list')).toHaveCount(0);
    await assertCanvasHasContent(page, 'assembly-workbench-story', {
      canvasSelector: 'canvas',
      minNonBackground: 100,
    });

    const designBeforeRender = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      return design
        ? {
            version: design.version,
            regionSequences: design.regions.map((region: { sequence: string }) => region.sequence),
            primerSequences: design.designPrimers.flatMap(
              (pair: { forward: { sequence: string }; reverse: { sequence: string } }) => [
                pair.forward.sequence,
                pair.reverse.sequence,
              ]
            ),
          }
        : null;
    });

    const designAfterRender = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      return design
        ? {
            version: design.version,
            regionSequences: design.regions.map((region: { sequence: string }) => region.sequence),
            primerSequences: design.designPrimers.flatMap(
              (pair: { forward: { sequence: string }; reverse: { sequence: string } }) => [
                pair.forward.sequence,
                pair.reverse.sequence,
              ]
            ),
          }
        : null;
    });
    expect(designAfterRender).toEqual(designBeforeRender);
    expect(pageErrors).toEqual([]);
  });

  test('names the actual paste target without exposing paths or decorating empty parts as errors', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
    });

    await ensureAssemblyDrawerOpen(page);
    const drawer = page.getByTestId('design-drawer');

    await expect(drawer.getByTestId('assembly-paste-clipboard-summary')).toHaveCount(0);
    await expect(drawer.getByTestId('accepted-assembly-save-path')).toHaveCount(0);
    await expect(drawer.getByTestId('accepted-assembly-sidecar-path')).toHaveCount(0);
    await expect(drawer.getByTestId('accepted-assembly-primer-csv-path')).toHaveCount(0);
    await expect(drawer.getByTestId('accepted-assembly-primer-fasta-path')).toHaveCount(0);

    const settings = drawer.getByTestId('assembly-pcr-mix-settings');
    await expect(settings.locator('[data-icon="settings-gear"]')).toHaveCount(1);
    await settings.click();
    await expect(page.getByTestId('assembly-pcr-mix-settings-panel')).toHaveAttribute(
      'aria-label',
      'Polymerase mix settings'
    );

    await drawer
      .getByTestId('assembly-product-boundary')
      .first()
      .getByRole('button', { name: /Create new part/i })
      .click();

    const emptyCard = drawer.getByTestId('assembly-part-card').filter({ hasText: 'Empty part' });
    expect(await emptyCard.getAttribute('data-validation-severity')).toBeNull();
    await expect(emptyCard.locator('[data-testid^="assembly-part-validation-"]')).toHaveCount(0);
    await expect(drawer.getByTestId('accepted-assembly-finalize-card')).not.toContainText(
      'Empty assembly part'
    );

    const paste = drawer.locator('button[data-testid^="assembly-placeholder-paste-"]').first();
    await expect(paste.getByText('Paste', { exact: true })).toBeVisible();
    await expect(paste).toHaveAccessibleName('Paste pUC19 PCR fragment into this empty part');
    await expect(paste).toHaveAttribute('data-paste-source-kind', 'pcr');
    const pasteContext = paste.locator('[data-testid^="assembly-placeholder-paste-context-"]');
    await expect(pasteContext).toHaveText('pUC19 PCR fragment · 380 bp');
    await expect(
      drawer.getByTestId('assembly-part-card').nth(1).getByText('0 bp', { exact: true })
    ).toHaveCount(0);
    await expect(drawer.getByText('Draft Golden Gate assembly needed')).toHaveCount(0);
    await expect(drawer.getByTestId('assembly-workbench-global-issues')).toHaveCount(0);
    await expect(drawer.getByTestId('assembly-workbench-bottom-warning-summary')).toHaveCount(0);
    await expect(drawer.getByTestId('assembly-workbench-goldengate-offset-limit')).toHaveCount(0);
    await pasteContext.click();

    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return design?.regions.map(
            (region: { sourceSequenceName: string }) => region.sourceSequenceName
          );
        });
      })
      .toContain('pUC19 PCR fragment');
    await expect(emptyCard).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('drafts Gibson primers from saved PCR and overlap rules', async ({ page }) => {
    await page.waitForFunction(
      () => typeof window.__scenarios?.applyDevScenarioPreset === 'function'
    );
    await page.evaluate(() =>
      window.__scenarios?.applyDevScenarioPreset('assembly-ui-cleanup-showcase')
    );
    await ensureAssemblyDrawerOpen(page);
    const drawer = page.getByTestId('design-drawer');
    await drawer.getByTestId('assembly-method-select').click();
    await page.getByTestId('assembly-method-option-gibson').click();
    await drawer.getByTestId('assembly-pcr-mix-settings').click();
    const panel = page.getByTestId('assembly-pcr-mix-settings-panel');
    await panel.getByLabel('Use primer rules').check();
    await panel.getByLabel('PCR target (°C)').fill('');
    await panel.getByLabel('PCR target (°C)').pressSequentially('65');
    await panel.getByLabel('Overlap (bp)').fill('');
    await panel.getByLabel('Overlap (bp)').pressSequentially('40');
    await page.keyboard.press('Escape');
    await drawer.getByTestId('draft-assembly-button').click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.__test?.getDesignStore?.();
          const design = state?.activeDesignId ? state.designs[state.activeDesignId] : undefined;
          return {
            rules: design?.primerDesignConstraints,
            overlaps: design?.homologyRegions.map((region) => region.metadata?.sequence.length),
            primerCount: design?.designPrimers.length,
          };
        })
      )
      .toEqual({
        rules: { targetPcrTm: 65, overlapLength: 40 },
        overlaps: [40, 40],
        primerCount: 2,
      });
    await drawer.getByTestId('assembly-pcr-mix-settings').click();
    await expect(panel.getByLabel('PCR target (°C)')).toHaveValue('65');
    await expect(panel.getByLabel('Overlap (bp)')).toHaveValue('40');
    await expect(panel.getByTestId('assembly-primer-rules-status')).toContainText(
      'Local binding Tm'
    );
    await expect(panel.getByTestId('assembly-primer-rules-status')).toContainText('target 65°C');
  });

  test('restores primer annealing settings and the active design to canonical defaults', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
    });

    await ensureAssemblyDrawerOpen(page);
    const drawer = page.getByTestId('design-drawer');
    await drawer.getByTestId('tm-model-select').click();
    await page.getByTestId('tm-model-select-option-owczarzy').click();
    await drawer.getByTestId('assembly-pcr-mix-settings').click();

    const panel = page.getByTestId('assembly-pcr-mix-settings-panel');
    await panel.getByTestId('tm-primer-conc').fill('125');
    await panel.getByTestId('assembly-workbench-default-pcr-tm').fill('64');
    await panel.getByTestId('tm-monovalent').fill('75');
    await panel.getByTestId('tm-divalent').fill('2');
    await panel.getByTestId('tm-dntp').fill('0.8');
    await panel.getByRole('button', { name: 'Reset to defaults' }).click();

    await expect(drawer.getByTestId('tm-model-select')).toHaveAttribute('data-value', 'local');
    await expect(panel.getByTestId('tm-primer-conc')).toHaveValue('500');
    await expect(panel.getByTestId('assembly-workbench-default-pcr-tm')).toHaveValue('58');
    await expect(panel.getByTestId('tm-owczarzy-conditions')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const bridge = window.__test;
          const primerTm = bridge?.getPrimerTmModel?.();
          const designs = bridge?.getDesignStore?.();
          const active = designs?.activeDesignId
            ? designs.designs[designs.activeDesignId]
            : undefined;
          return {
            model: primerTm?.model ?? null,
            explicit: primerTm?.explicit ?? null,
            polymerase: active?.pcrPolymerase ?? null,
          };
        })
      )
      .toEqual({
        model: { kind: 'local', algorithm: 'santalucia98' },
        explicit: false,
        polymerase: null,
      });
    expect(pageErrors).toEqual([]);
  });

  test('opens a digest fragment in the real materialized pUC19 source', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('real-assembly-goldengate-pcr-rd-pcr');
    });

    await ensureAssemblyDrawerOpen(page);
    const digestPart = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const region = design?.regions.find(
        (candidate: { sourceType?: string }) => candidate.sourceType === 'rd'
      );
      return region
        ? {
            id: region.id,
            sourceSequenceId: region.sourceSequenceId,
          }
        : null;
    });
    expect(digestPart).not.toBeNull();
    if (!digestPart) throw new Error('Expected a restriction digest fragment in the scenario.');
    expect(digestPart.sourceSequenceId).not.toBe('test-sequence:real-assembly-pipeline:pUC19');
    expect(digestPart.sourceSequenceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    expect(digestPart.sourceSequenceId).not.toMatch(/[\\/]|\.gb(?:k|ff)?$/i);

    await page.getByTestId(`assembly-part-open-source-${digestPart.id}`).click();

    await expect
      .poll(async () => {
        return page.evaluate((sourceId) => {
          const bridge = window.__test;
          const canvas = bridge?.getCanvasStore?.();
          const sourceTab = Object.values(canvas?.panels ?? {})
            .flatMap(
              (panel: {
                tabs: Array<{
                  type: string;
                  entityId: string;
                  viewState?: { sequenceRendererVisibility?: string };
                }>;
              }) => panel.tabs
            )
            .find((tab) => tab.type === 'sequence' && tab.entityId === sourceId);
          const sequence = bridge?.getSequenceStore?.().sequences[sourceId];
          return {
            sourceTabOpen: Boolean(sourceTab),
            sourceLength: sequence?.length ?? 0,
            rendererVisibility: sourceTab?.viewState?.sequenceRendererVisibility ?? null,
          };
        }, digestPart.sourceSequenceId);
      })
      .toEqual({ sourceTabOpen: true, sourceLength: 2_686, rendererVisibility: 'map' });

    const loadedSource = page.getByTestId('sequence-loaded');
    await expect(loadedSource.getByTestId('sequence-minimap')).toBeVisible();
    await expect(loadedSource.getByTestId('sequence-viewer-container')).toHaveCSS('width', '0px');
    await expect(loadedSource.getByTestId('sequence-viewer-container')).toHaveCSS('height', '0px');

    await expect(page.getByText(/Failed to access pUC19\.gb/i)).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('renders one scar grammar across a valid mixed PCR and digest Golden Gate assembly', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('cidar-moclo-mixed-route-red-fluorescent-tu');
    });

    await ensureAssemblyDrawerOpen(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          if (!design) return null;
          const sequence = design.regions
            .map((region: { sequence: string }) => region.sequence)
            .join('');
          const fusionSites = (window.__webglRenderer?.genome?.features ?? [])
            .filter((feature) => feature.type === 'enforced_overhang')
            .map((feature) => ({ start: feature.start, end: feature.end }))
            .toSorted((left, right) => left.start - right.start);
          return {
            sourceTypes: design.regions.map(
              (region: { sourceType?: string }) => region.sourceType ?? 'pcr'
            ),
            cardKinds: Array.from(
              document.querySelectorAll('[data-testid="assembly-part-card"]')
            ).map((card) => ({
              pcr: card.textContent?.includes('PCR amplified') ?? false,
              rd: card.textContent?.toLowerCase().includes('digest') ?? false,
              clutter:
                card.textContent?.includes('Insert') ||
                card.textContent?.includes('Backbone') ||
                card.textContent?.includes('Overhangs:'),
            })),
            actualPrimerCount: (window.__webglGenome?.primers ?? []).filter(
              (primer) => !primer.isScarMarkerOnly
            ).length,
            syntheticScarCount: (window.__webglGenome?.primers ?? []).filter(
              (primer) => primer.isScarMarkerOnly
            ).length,
            fusionSites,
            junctionBasesMatch: (design.goldenGateJunctions ?? []).every(
              (junction: { overhangStart: number; overhang: string }) => {
                const start =
                  ((junction.overhangStart % sequence.length) + sequence.length) % sequence.length;
                const actual = Array.from(
                  { length: junction.overhang.length },
                  (_, offset) => sequence[(start + offset) % sequence.length]
                ).join('');
                return actual === junction.overhang;
              }
            ),
          };
        })
      )
      .toEqual({
        sourceTypes: ['pcr', 'rd', 'pcr', 'rd', 'rd'],
        cardKinds: [
          { pcr: true, rd: false, clutter: false },
          { pcr: false, rd: true, clutter: false },
          { pcr: true, rd: false, clutter: false },
          { pcr: false, rd: true, clutter: false },
          { pcr: false, rd: true, clutter: false },
        ],
        actualPrimerCount: 4,
        syntheticScarCount: 3,
        fusionSites: [],
        junctionBasesMatch: true,
      });

    const mapVisibility = page.getByTestId('sequence-renderer-visibility-map');
    if ((await mapVisibility.getAttribute('aria-pressed')) !== 'true') {
      await mapVisibility.click();
    }
    await expect
      .poll(() =>
        page.evaluate(() => {
          const renderer = window.__webglRenderer;
          const state = window.__webglState;
          const maxZoom = renderer?.getMaxZoom?.(state);
          if (typeof maxZoom === 'number' && Number.isFinite(maxZoom)) {
            window.__webglSetZoom?.(maxZoom);
            // The hook only sets the camera; the primer snapshot is refreshed by the next frame.
            window.__webglRequestRender?.();
          }
          const snapshot = renderer?.getPrimerDebugSnapshot?.();
          return {
            sequenceVisible: snapshot?.sequenceVisible ?? false,
            loadedPrimers: snapshot?.loadedPrimers ?? 0,
            markerPrimerVisualRoles: snapshot?.roleCounts?.['scar-marker'] ?? 0,
          };
        })
      )
      .toEqual({
        sequenceVisible: true,
        loadedPrimers: 7,
        markerPrimerVisualRoles: 0,
      });

    const partsStep = page.getByTestId('assembly-drawer-step-parts');
    const assemblyStep = page.getByTestId('assembly-drawer-step-assembly');
    const story = partsStep.getByTestId('assembly-product-segment-list');
    await expect(story.getByTestId('assembly-part-card')).toHaveCount(5);
    await expect(story.getByTestId('junction-workbench-card')).toHaveCount(0);
    await expect(story.locator('[data-product-index]')).toHaveCount(0);
    await expect(partsStep.getByTestId('assembly-card-view-toggle')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('assembly-card-view-toggle')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('assembly-pcr-product-list')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('junction-workbench-card')).toHaveCount(5);
    expect(pageErrors).toEqual([]);
  });

  test('double-clicks one WebGL assembly part and copies its restriction-digest provenance', async ({
    electronApp,
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });
    const previousClipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
    await electronApp.evaluate(({ clipboard }) => clipboard.writeText('assembly-copy-sentinel'));

    try {
      await page.waitForFunction(
        () =>
          typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
            ?.applyDevScenarioPreset === 'function' && !!window.__test,
        null,
        { timeout: 10_000 }
      );
      await page.evaluate(() => {
        const runtime = window as unknown as { __webglExposeForTests?: boolean };
        runtime.__webglExposeForTests = true;
        const scenarios = window.__scenarios as {
          applyDevScenarioPreset: (presetId: string) => Promise<void>;
        };
        return scenarios.applyDevScenarioPreset('cidar-moclo-mixed-route-red-fluorescent-tu');
      });

      const map = page.getByTestId('sequence-minimap');
      const canvas = map.locator('canvas').first();
      await expect(canvas).toBeVisible();
      await page.waitForFunction(
        () =>
          window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().parts.length === 5,
        null,
        { timeout: 10_000 }
      );
      const canvasBox = await canvas.boundingBox();
      if (!canvasBox) throw new Error('Assembly WebGL canvas has no screen geometry.');

      const target = await page.evaluate(() => {
        type Point = { x: number; y: number };
        type Part = {
          points: ReadonlyArray<Point>;
          payload: { regionId: string; rangeStart: number; rangeEnd: number };
        };
        const runtime = window as unknown as {
          __webglRenderer?: {
            getBackbonePartInteractionDebugSnapshot?: () => {
              parts: ReadonlyArray<Part>;
            };
            hitTestBackbonePart?: (
              x: number,
              y: number
            ) => { payload?: { regionId?: string } } | null;
          };
          __webglState?: { width: number; height: number };
        };
        const store = window.__test?.getDesignStore?.();
        const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
        const digestRegions =
          design?.regions.filter(
            (candidate: { sourceType?: string; rdOverhangs?: unknown; rdEnds?: unknown }) =>
              candidate.sourceType === 'rd' &&
              candidate.rdOverhangs !== undefined &&
              candidate.rdEnds !== undefined
          ) ?? [];
        const region = digestRegions.reduce<(typeof digestRegions)[number] | undefined>(
          (longest, candidate) =>
            !longest || candidate.sequence.length > longest.sequence.length ? candidate : longest,
          undefined
        );
        const renderer = runtime.__webglRenderer;
        const state = runtime.__webglState;
        const part = renderer
          ?.getBackbonePartInteractionDebugSnapshot?.()
          .parts.find((candidate) => candidate.payload.regionId === region?.id);
        const hittablePoints =
          part?.points.filter(
            (candidate) =>
              candidate.x >= 0 &&
              candidate.x <= (state?.width ?? 0) &&
              candidate.y >= 0 &&
              candidate.y <= (state?.height ?? 0) &&
              renderer?.hitTestBackbonePart?.(candidate.x, candidate.y)?.payload?.regionId ===
                region?.id
          ) ?? [];
        const point = hittablePoints[Math.floor(hittablePoints.length / 3)];
        if (!design || !region || !part || !point || !state) {
          throw new Error('A drawable restriction-digest assembly part is unavailable.');
        }
        if (part.payload.rangeEnd - part.payload.rangeStart !== region.sequence.length) {
          throw new Error('The drawable provenance range does not match its assembly part.');
        }

        return {
          stateWidth: state.width,
          stateHeight: state.height,
          point,
          rangeStart: part.payload.rangeStart,
          rangeEnd: part.payload.rangeEnd,
          expectedCopiedRegion: {
            sequence: region.sequence,
            sourceSequence: region.sourceSequence,
            sourceId: region.sourceSequenceId,
            sourceName: region.sourceSequenceName,
            start: region.sourceStart,
            end: region.sourceEnd,
            annotations: region.annotations,
            sourceAnnotations: region.sourceAnnotations,
            sourceIsCircular: region.sourceIsCircular,
            sourceType: 'rd',
            ggType: region.ggType,
            rdOverhangs: region.rdOverhangs,
            rdSourceEnzyme: region.rdSourceEnzyme,
            rdSourceEnzymeName: region.rdSourceEnzymeName,
            rdEnds: region.rdEnds,
            rdSiblingOverhangs: region.rdSiblingOverhangs,
          },
        };
      });
      const pagePoint = {
        x: canvasBox.x + (target.point.x / target.stateWidth) * canvasBox.width,
        y: canvasBox.y + (target.point.y / target.stateHeight) * canvasBox.height,
      };

      await page.mouse.dblclick(pagePoint.x, pagePoint.y);

      await expect
        .poll(() => page.evaluate(() => window.__webglState?.highlightRange ?? null))
        .toEqual([target.rangeStart, target.rangeEnd - 1]);
      await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+C`);

      await expect
        .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
        .toBe(target.expectedCopiedRegion.sequence);
      await expect
        .poll(() => page.evaluate(() => window.__test?.getRichSequenceClipboard?.() ?? null))
        .toEqual({
          ...target.expectedCopiedRegion,
          format: 'dnaforge.rich-sequence-fragment',
          version: 2,
          primerBindings: [],
        });
      expect(pageErrors).toEqual([]);
    } finally {
      await electronApp.evaluate(
        ({ clipboard }, value) => clipboard.writeText(value),
        previousClipboard
      );
    }
  });

  test('locates a complete assembly part in the WebGL map without a second zoom jump', async ({
    page,
  }) => {
    await page.waitForFunction(
      () =>
        typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
          ?.applyDevScenarioPreset === 'function' && !!window.__test,
      null,
      { timeout: 10_000 }
    );
    await page.evaluate(() => {
      const scenarios = window.__scenarios as {
        applyDevScenarioPreset: (presetId: string) => Promise<void>;
      };
      return scenarios.applyDevScenarioPreset('real-assembly-goldengate-pcr-rd-pcr');
    });

    await ensureAssemblyDrawerOpen(page);
    await page.waitForFunction(() => {
      const target = window as unknown as { __webglReady?: boolean };
      return target.__webglReady === true;
    });
    await page.evaluate(() => {
      const target = window as unknown as {
        __webglState?: unknown;
        __webglRenderer?: { getMaxZoom?: (state: unknown) => number };
        __webglSetZoom?: (zoom: number) => void;
      };
      const maxZoom =
        target.__webglState && target.__webglRenderer?.getMaxZoom
          ? target.__webglRenderer.getMaxZoom(target.__webglState)
          : null;
      if (typeof maxZoom !== 'number' || !Number.isFinite(maxZoom)) {
        throw new Error('Expected a readable maximum zoom from the real WebGL renderer.');
      }
      target.__webglSetZoom?.(maxZoom);
    });
    const part = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const region = design?.regions[0];
      const state = (window as unknown as { __webglState?: { zoom?: number } }).__webglState;
      const snapshot = (
        window as unknown as {
          __webglStateSnapshot?: () => { instances?: Array<{ frameCount?: number }> };
        }
      ).__webglStateSnapshot?.();
      return region
        ? {
            id: region.id,
            length: region.sequence.length,
            zoomBefore: state?.zoom ?? null,
            frameBefore: snapshot?.instances?.[0]?.frameCount ?? null,
          }
        : null;
    });
    expect(part).not.toBeNull();
    if (!part) throw new Error('Expected the first PCR part in the real assembly scenario.');
    expect(part.length).toBe(380);

    await page.getByTestId(`assembly-part-locate-${part.id}`).click();

    await expect
      .poll(async () => {
        return page.evaluate((frameBefore) => {
          const target = window as unknown as {
            __webglState?: { zoom?: number; highlightRange?: [number, number] | null };
            __webglGenome?: { length?: number };
            __webglRenderer?: {
              getViewCenterBp?: (state: unknown) => number;
            };
            __webglStateSnapshot?: () => { instances?: Array<{ frameCount?: number }> };
          };
          const zoom = target.__webglState?.zoom ?? null;
          const genomeLength = target.__webglGenome?.length ?? null;
          const frameCount = target.__webglStateSnapshot?.().instances?.[0]?.frameCount ?? null;
          const visibleBp =
            typeof zoom === 'number' && typeof genomeLength === 'number'
              ? genomeLength / zoom
              : null;
          const centerBp =
            target.__webglState && target.__webglRenderer?.getViewCenterBp
              ? target.__webglRenderer.getViewCenterBp(target.__webglState)
              : null;
          return {
            highlightRange: target.__webglState?.highlightRange ?? null,
            visibleBp,
            centerBp,
            fitted: typeof visibleBp === 'number' && Math.abs(visibleBp - 475) < 0.01,
            centered: typeof centerBp === 'number' && Math.abs(centerBp - 189) < 0.01,
            frameCount,
            presented:
              typeof frameCount === 'number' &&
              typeof frameBefore === 'number' &&
              frameCount > frameBefore,
          };
        }, part.frameBefore);
      })
      .toMatchObject({
        highlightRange: [0, 379],
        fitted: true,
        centered: true,
        presented: true,
      });

    const frameAfter = await page.evaluate(() => {
      const target = window as unknown as {
        __webglStateSnapshot?: () => { instances?: Array<{ frameCount?: number }> };
      };
      return target.__webglStateSnapshot?.().instances?.[0]?.frameCount ?? null;
    });
    expect(frameAfter).toBeGreaterThan(part.frameBefore ?? -1);
    expect(part.zoomBefore).toBeGreaterThan(802 / 475);
  });
});

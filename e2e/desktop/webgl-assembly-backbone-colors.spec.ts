import { test, expect } from './scenario-fixtures';
import type { Page } from './base-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type { DesignRegion, SequenceDesign } from '../../apps/desktop/src/features/design/types';

const DESIGN_ID = 'webgl-assembly-backbone-colors-design';
const MINIMAP_CANVAS_SELECTOR =
  '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas';

type BackbonePixelEvidence = {
  label: string;
  color: string;
  point: { x: number; y: number; angle: number };
  sampledBp: number;
  sampledCandidateCount: number;
  closestDistance: number;
  closestPixel: { r: number; g: number; b: number; a: number; x: number; y: number };
  expectedLikeCount: number;
  coloredCount: number;
};

test.describe('WebGL assembly backbone colors', () => {
  test('renders assembly source colors as visible pixels on the ruler backbone path', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.setViewportSize({ width: 1400, height: 900 });
    await desktopPage.evaluate(() => {
      (window as typeof window & { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });

    await applyScenario(createBackboneColorScenario());

    await desktopPage.waitForSelector(MINIMAP_CANVAS_SELECTOR, { timeout: 20000 });
    await desktopPage.waitForFunction(
      () => (window as typeof window & { __webglReady?: boolean }).__webglReady === true,
      null,
      { timeout: 20000 }
    );
    await expect
      .poll(
        async () => {
          const evidence = await sampleBackboneColorEvidence(desktopPage);
          if (evidence.length !== 3) return `count=${evidence.length}`;
          for (const segment of evidence) {
            if (segment.closestDistance >= 35) {
              return `${segment.label} distance=${segment.closestDistance}`;
            }
            if (segment.expectedLikeCount < 20) {
              return `${segment.label} expectedLike=${segment.expectedLikeCount}`;
            }
            if (segment.coloredCount < 20) {
              return `${segment.label} colored=${segment.coloredCount}`;
            }
          }
          return 'ok';
        },
        { timeout: 15_000 }
      )
      .toBe('ok');
  });

  test('keeps colored part hover and selection while WebGL reorder is paused', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.setViewportSize({ width: 1800, height: 1000 });
    await desktopPage.evaluate(() => {
      (window as typeof window & { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await applyScenario(createBackboneColorScenario());
    await desktopPage.waitForSelector(MINIMAP_CANVAS_SELECTOR, { timeout: 20_000 });
    await desktopPage.waitForFunction(
      () => (window as typeof window & { __webglReady?: boolean }).__webglReady === true,
      null,
      { timeout: 20_000 }
    );

    const drag = await desktopPage.evaluate(() => {
      const renderer = window.__webglRenderer;
      const state = window.__webglState;
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const snapshot = renderer?.getBackbonePartInteractionDebugSnapshot?.();
      const canvas = document.querySelector(
        '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
      ) as HTMLCanvasElement | null;
      if (!renderer || !state || !design || !snapshot || !canvas || snapshot.parts.length !== 3) {
        return null;
      }
      const moved = design.regions[1];
      const movedPart = snapshot.parts.find((part) => part.payload.regionId === moved.id);
      const fromPoint = movedPart?.points[Math.floor((movedPart?.points.length ?? 0) / 3)];
      if (!fromPoint) return null;
      const rect = canvas.getBoundingClientRect();
      const toPage = (point: { x: number; y: number }): { x: number; y: number } => ({
        x: rect.left + (point.x / state.width) * rect.width,
        y: rect.top + (point.y / state.height) * rect.height,
      });
      return {
        from: toPage(fromPoint),
        version: design.version,
        order: design.regions.map((region) => region.id),
      };
    });
    expect(drag).not.toBeNull();
    if (!drag) return;
    await desktopPage.mouse.move(drag.from.x, drag.from.y);
    await expect
      .poll(() =>
        desktopPage.evaluate(() => {
          const canvas = document.querySelector(
            '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
          ) as HTMLCanvasElement | null;
          return { cursor: canvas?.style.cursor ?? null, title: canvas?.title ?? null };
        })
      )
      .toEqual({ cursor: 'pointer', title: 'Select part' });
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(drag.from.x + 32, drag.from.y + 18, { steps: 10 });
    await expect
      .poll(() =>
        desktopPage.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          const snapshot = window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            version: design?.version ?? null,
            order: design?.regions.map((region: { id: string }) => region.id) ?? [],
            previewOrder: snapshot?.previewRegionOrder ?? null,
            insertionBoundaryBp: snapshot?.insertionBoundaryBp ?? null,
          };
        })
      )
      .toEqual({
        version: drag.version,
        order: drag.order,
        previewOrder: null,
        insertionBoundaryBp: null,
      });

    await desktopPage.mouse.up();
    await expect
      .poll(() =>
        desktopPage.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          const snapshot = window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.();
          return {
            version: design?.version ?? null,
            order: design?.regions.map((region: { id: string }) => region.id) ?? [],
            previewOrder: snapshot?.previewRegionOrder ?? null,
            insertionBoundaryBp: snapshot?.insertionBoundaryBp ?? null,
          };
        })
      )
      .toEqual({
        version: drag.version,
        order: drag.order,
        previewOrder: null,
        insertionBoundaryBp: null,
      });

    await desktopPage.getByTestId('map-pane-zoom-display').click();
    await expect(desktopPage.getByTestId('map-pane-zoom-display')).toHaveAttribute(
      'data-at-rest',
      'true'
    );

    const partTargets = await desktopPage.evaluate(() => {
      const renderer = window.__webglRenderer;
      const snapshot = renderer?.getBackbonePartInteractionDebugSnapshot?.();
      const state = window.__webglState;
      const canvas = document.querySelector(
        '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
      ) as HTMLCanvasElement | null;
      if (!snapshot || !state || !canvas) return [];
      const rect = canvas.getBoundingClientRect();
      return snapshot.parts.flatMap((part) => {
        const visiblePoints = part.points.filter(
          (point) =>
            point.x >= 0 &&
            point.x <= state.width &&
            point.y >= 0 &&
            point.y <= state.height &&
            renderer?.hitTestBackbonePart?.(point.x, point.y)?.payload.regionId ===
              part.payload.regionId
        );
        const point = visiblePoints[Math.floor(visiblePoints.length / 2)];
        return point
          ? [
              {
                regionId: part.payload.regionId,
                x: rect.left + (point.x / state.width) * rect.width,
                y: rect.top + (point.y / state.height) * rect.height,
              },
            ]
          : [];
      });
    });
    expect(partTargets).toHaveLength(3);
    const outlineColors: number[] = [];
    for (const target of partTargets) {
      await desktopPage.mouse.move(target.x, target.y);
      await expect
        .poll(() =>
          desktopPage.evaluate(() => {
            const snapshot = window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.();
            return {
              hoveredRegionId: snapshot?.hoveredRegionId ?? null,
              outlineRegionId: snapshot?.hoverOutline?.regionId ?? null,
              outlineColor: snapshot?.hoverOutline?.color ?? null,
            };
          })
        )
        .toMatchObject({
          hoveredRegionId: target.regionId,
          outlineRegionId: target.regionId,
          outlineColor: expect.any(Number),
        });
      const outlineColor = await desktopPage.evaluate(
        () =>
          window.__webglRenderer?.getBackbonePartInteractionDebugSnapshot?.().hoverOutline?.color
      );
      expect(outlineColor).toEqual(expect.any(Number));
      outlineColors.push(outlineColor as number);
    }
    expect(new Set(outlineColors).size).toBe(partTargets.length);
  });
});

function createBackboneColorScenario(): AppScenario {
  const sequence = 'ACGT'.repeat(900);
  return {
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'WebGL Backbone Colors' }],
    },
    designs: {
      designs: { [DESIGN_ID]: createDesign(sequence) },
      activeDesignId: DESIGN_ID,
    },
  };
}

function createDesign(sequence: string): SequenceDesign {
  const now = new Date('2026-05-10T00:00:00.000Z');
  return {
    id: DESIGN_ID,
    name: 'WebGL Backbone Colors',
    topology: 'circular',
    regions: [
      createRegion('region-green', 'Green source', sequence.slice(0, 1200), '#22c55e'),
      createRegion('region-purple', 'Purple source', sequence.slice(1200, 2400), '#a855f7'),
      createRegion('region-amber', 'Amber source', sequence.slice(2400, 3600), '#f59e0b'),
    ],
    spacers: [],
    version: 1,
    assemblyState: 'drafting',
    validationErrors: [],
    proposedPlans: [],
    status: 'draft',
    assemblyMethod: 'gibson',
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    homologyRegions: [],
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };
}

function createRegion(
  id: string,
  sourceName: string,
  sequence: string,
  color: string
): DesignRegion {
  return {
    id,
    sourceSequenceId: `${id}-source`,
    sourceSequenceName: sourceName,
    sourceStart: 0,
    sourceEnd: sequence.length,
    sequence,
    color,
    annotations: [],
    sourceType: 'pcr',
  };
}

async function sampleBackboneColorEvidence(page: Page): Promise<BackbonePixelEvidence[]> {
  return page.evaluate(() => {
    type ExposedWindow = typeof window & {
      __webglRenderer?: {
        getCurrentPathMapper?: () => {
          rulerAt: (bp: number) => { x: number; y: number; angle: number };
        } | null;
      };
      __webglState?: {
        backboneSegments?: Array<{
          start: number;
          end: number;
          color: number;
          label?: string;
        }>;
      };
    };
    const exposed = window as ExposedWindow;
    const renderer = exposed.__webglRenderer;
    const state = exposed.__webglState;
    const path = renderer?.getCurrentPathMapper?.();
    const canvas = document.querySelector(
      '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
    ) as HTMLCanvasElement | null;
    if (!canvas || !path || !state?.backboneSegments) {
      throw new Error('WebGL test hooks did not expose canvas, path mapper, and backbone segments');
    }

    const scratch = document.createElement('canvas');
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not allocate scratch canvas for pixel sampling');
    ctx.drawImage(canvas, 0, 0, scratch.width, scratch.height);

    const rgbFromHex = (hex: number) => ({
      r: (hex >> 16) & 255,
      g: (hex >> 8) & 255,
      b: hex & 255,
    });
    const colorDistance = (
      a: { r: number; g: number; b: number },
      b: { r: number; g: number; b: number }
    ) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);

    return state.backboneSegments.map((segment) => {
      const expected = rgbFromHex(segment.color);
      const span = Math.max(1, segment.end - segment.start);
      const sampledBps = [0.18, 0.32, 0.5, 0.68, 0.82].map((fraction) =>
        Math.floor(segment.start + span * fraction)
      );
      const radius = 8;
      const samples = sampledBps.map((bp) => {
        const point = path.rulerAt(bp);
        let closestPixel = { r: 0, g: 0, b: 0, a: 0, x: 0, y: 0 };
        let closestDistance = Number.POSITIVE_INFINITY;
        let expectedLikeCount = 0;
        let coloredCount = 0;

        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            const x = Math.round(point.x + dx);
            const y = Math.round(point.y + dy);
            if (x < 0 || y < 0 || x >= scratch.width || y >= scratch.height) continue;
            const data = ctx.getImageData(x, y, 1, 1).data;
            const pixel = { r: data[0], g: data[1], b: data[2], a: data[3], x, y };
            const distance = colorDistance(pixel, expected);
            if (distance < closestDistance) {
              closestDistance = distance;
              closestPixel = pixel;
            }
            const saturation =
              Math.max(pixel.r, pixel.g, pixel.b) - Math.min(pixel.r, pixel.g, pixel.b);
            if (pixel.a > 0 && saturation > 20) coloredCount += 1;
            if (distance < 50) expectedLikeCount += 1;
          }
        }

        return { bp, point, closestDistance, closestPixel, expectedLikeCount, coloredCount };
      });
      const best = samples.sort((a, b) => {
        if (b.expectedLikeCount !== a.expectedLikeCount) {
          return b.expectedLikeCount - a.expectedLikeCount;
        }
        return a.closestDistance - b.closestDistance;
      })[0];

      return {
        label: segment.label ?? `${segment.start}-${segment.end}`,
        color: segment.color.toString(16).padStart(6, '0'),
        point: best.point,
        sampledBp: best.bp,
        sampledCandidateCount: samples.length,
        closestDistance: best.closestDistance,
        closestPixel: best.closestPixel,
        expectedLikeCount: best.expectedLikeCount,
        coloredCount: best.coloredCount,
      };
    });
  });
}

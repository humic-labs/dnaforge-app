import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Container, Graphics } from 'pixi.js';
import { webglThemeForMode } from '../shared/theme';
import type { TrackMountArgs, TrackPaintArgs } from './types';
import type { SequenceReadTrackData } from './sequence-read-track-renderer';

type ReadData = Extract<SequenceReadTrackData, { kind: 'sanger' }>;
type PaintReceipt = Readonly<{
  paintCount: number;
  traceVisible: boolean;
  qualityVisible: boolean;
  basesVisible: boolean;
}>;
type ReadRenderer = InstanceType<
  (typeof import('./sequence-read-track-renderer'))['PixiSequenceReadTrackRenderer']
>;

let rendererModule: typeof import('./sequence-read-track-renderer');
const originalGetContext = HTMLCanvasElement.prototype.getContext;
const originalContextType = globalThis.CanvasRenderingContext2D;

beforeAll(async () => {
  if (typeof CanvasRenderingContext2D === 'undefined') {
    Object.assign(globalThis, { CanvasRenderingContext2D: class CanvasRenderingContext2D {} });
  }
  HTMLCanvasElement.prototype.getContext = ((contextId: string) => {
    if (contextId !== '2d') return null;
    return {
      font: '',
      fillStyle: '',
      textBaseline: '',
      scale: () => undefined,
      measureText: (text: string) => ({ width: text.length * 6 }),
      fillText: () => undefined,
      clearRect: () => undefined,
    } as unknown as CanvasRenderingContext2D;
  }) as typeof HTMLCanvasElement.prototype.getContext;
  rendererModule = await import('./sequence-read-track-renderer');
});

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  Object.assign(globalThis, { CanvasRenderingContext2D: originalContextType });
});

const chromosome = { id: 'owned-read', displayName: 'Owned read', length: 6, cytobands: [] };
const mountArgs = { chromosome, theme: { mode: 'light' } } as unknown as TrackMountArgs;

function readData(quality: readonly number[] | undefined = [30, 31, 32, 33, 34, 35]): ReadData {
  return {
    kind: 'sanger',
    label: 'synthetic-only-read',
    trace: {
      channels: {
        A: [0, 10, 20, 10, 0, 10, 20, 10, 0, 10, 20, 10, 0, 10, 20, 10],
        C: [10, 0, 10, 20, 10, 0, 10, 20, 10, 0, 10, 20, 10, 0, 10, 20],
        G: [20, 10, 0, 10, 20, 10, 0, 10, 20, 10, 0, 10, 20, 10, 0, 10],
        T: [10, 20, 10, 0, 10, 20, 10, 0, 10, 20, 10, 0, 10, 20, 10, 0],
      },
      peakPositions: [1, 3, 5, 7, 9, 11],
      baseOrder: 'ACGT',
      maxValue: 20,
    },
    sequence: 'ACGTAC',
    quality,
    baseToColumn: [0, 1, 2, 3, 4, 5],
    mutationColumns: [],
    deletionColumns: [],
  };
}

function paintArgs(container: Container, data: SequenceReadTrackData | null) {
  return {
    container,
    data,
    chromosome,
    pathMapper: { pixelsPerBp: 10, bpLeftX: (bp: number) => bp * 10 },
    viewportBpRange: { start: 0, end: 6 },
    viewportWidthPx: 60,
    viewportHeightPx: 200,
    layoutEntry: { id: 'owned-lane', top: 0, height: 138, contentClipped: false, hidden: false },
    containerTopPx: 0,
    presentation: { visible: true },
    theme: { mode: 'light' },
  } as unknown as TrackPaintArgs<SequenceReadTrackData>;
}

function receipt(
  renderer: ReadRenderer,
  container: Container,
  expectedData: SequenceReadTrackData
) {
  const getter: unknown = Reflect.get(renderer, 'getPaintReceipt');
  expect(typeof getter, 'CURRENT_READ_PAINT_IDENTITY_RECEIPT_MISSING').toBe('function');
  return Reflect.apply(
    getter as (container: Container, expectedData: SequenceReadTrackData) => PaintReceipt | null,
    renderer,
    [container, expectedData]
  ) as PaintReceipt | null;
}

describe.each(['light', 'dark'] as const)('%s track highlights', (mode) => {
  it.each(['sanger', 'alignment', 'consensus'] as const)(
    'paints a neutral hover preview on the %s row, then restores the committed color',
    (kind) => {
      const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
      const theme = webglThemeForMode(mode);
      const container = renderer.mount({ chromosome, theme });
      const fill = vi.spyOn(container.children[0] as Graphics, 'fill');
      const data: SequenceReadTrackData =
        kind === 'sanger'
          ? readData()
          : {
              kind: 'alignment',
              isConsensus: kind === 'consensus',
              label: kind,
              alignedReference: 'ACGTAC',
              alignedQuery: 'ACGTAC',
            };
      const args = { ...paintArgs(container, data), theme, selectionSegments: [[1, 4]] as const };
      try {
        renderer.paint({ ...args, selectionPreview: true });
        const gray = theme.selectionPreviewFill.color;
        expect(gray >> 16).toBe((gray >> 8) & 255);
        expect(gray >> 16).toBe(gray & 255);
        expect(fill).toHaveBeenCalledWith(theme.selectionPreviewFill);
        fill.mockClear();
        renderer.paint({ ...args, selectionPreview: false });
        expect(fill).toHaveBeenCalledWith({
          color: theme.selectionFill,
          alpha: theme.selectionFillAlpha,
        });
      } finally {
        renderer.unmount(container);
      }
    }
  );
});

it('marks covered consensus differences at subpixel zoom while leaving ambiguous matches and uncovered ends clear', () => {
  const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
  const container = renderer.mount(mountArgs);
  const data: SequenceReadTrackData = {
    kind: 'alignment',
    label: 'Consensus',
    isConsensus: true,
    alignedReference: 'AACGTACGTA',
    alignedQuery: '---ATRC---',
    coveredColumns: [{ start: 3, end: 7 }],
  };
  const args = paintArgs(container, data);
  const rect = vi.spyOn(container.children[1] as Graphics, 'rect');
  try {
    renderer.paint({
      ...args,
      pathMapper: { ...args.pathMapper, pixelsPerBp: 0.5, bpLeftX: (bp) => bp * 0.5 },
      viewportBpRange: { start: 0, end: 10 },
    });
    expect(rect.mock.calls).toEqual([[3.5 * 0.5 - 0.75, 59, 1.5, 19]]);
  } finally {
    renderer.unmount(container);
  }
});

it.each(['alignment', 'sanger'] as const)(
  'keeps one mutation mark attached to its base during the %s reveal',
  (kind) => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data: SequenceReadTrackData =
      kind === 'sanger'
        ? { ...readData(), mutationColumns: [2] }
        : {
            kind,
            label: 'Consensus',
            isConsensus: true,
            alignedReference: 'ACGTAC',
            alignedQuery: 'ACTTAC',
          };
    const args = paintArgs(container, data);
    const rect = vi.spyOn(container.children[1] as Graphics, 'rect');
    try {
      const fill = vi.spyOn(container.children[1] as Graphics, 'fill');
      for (const [scale, progress] of [[0.5, 0], [3.5, 0.5], [10, 1], [3.5, 0.5], [0.5, 0]]) {
        rect.mockClear();
        fill.mockClear();
        renderer.paint({
          ...args,
          pathMapper: { ...args.pathMapper, pixelsPerBp: scale, bpLeftX: bp => bp * scale, sequenceOpacity: progress },
        });
        const width = Math.max(1.5, scale);
        const columns = rect.mock.calls.filter(([x, , w, h]) =>
          x === 2.5 * scale - width / 2 && w === width && h >= (kind === 'sanger' ? 90 : 19)
        );
        expect(columns).toHaveLength(1);
        const highlights = fill.mock.calls.map(([style]) => style).filter(
          style => typeof style === 'object' && style !== null && 'color' in style && style.color === 0xef4444
        );
        expect(highlights).toHaveLength(1);
        expect(highlights[0]).toMatchObject({
          alpha: expect.closeTo(0.32 * (1 - progress) + (kind === 'sanger' ? 0.16 : 0.20) * progress),
        });
        expect(renderer.getDiagnostics(container)?.baseGlyphs).toBe(progress > 0 ? 6 : 0);
      }
    } finally {
      renderer.unmount(container);
    }
  }
);

it.each(['alignment', 'sanger'] as const)(
  'paints a contiguous deletion once across fractional zooms on the %s row',
  (kind) => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data: SequenceReadTrackData =
      kind === 'sanger'
        ? { ...readData(), deletionColumns: [1, 2, 3, 4] }
        : { kind, label: 'Consensus', alignedReference: 'ACTGAC', alignedQuery: 'A----C' };
    const args = paintArgs(container, data);
    const rect = vi.spyOn(container.children[1] as Graphics, 'rect');
    try {
      for (const scale of [1.36, 1.04, 0.8, 0.48]) {
        rect.mockClear();
        renderer.paint({
          ...args,
          pathMapper: {
            ...args.pathMapper,
            pixelsPerBp: scale,
            bpLeftX: (bp) => bp * scale,
            sequenceOpacity: 0,
          },
        });
        const highlights = rect.mock.calls.filter(([, , , height]) => height >= 19);
        expect(highlights).toHaveLength(1);
        expect(highlights[0][0]).toBeCloseTo(scale);
        expect(highlights[0][2]).toBeCloseTo(4 * scale);
      }
    } finally {
      renderer.unmount(container);
    }
  }
);

it.each(['sanger', 'alignment'] as const)(
  'updates changed base ink with the theme on a mounted %s row',
  (kind) => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data: SequenceReadTrackData =
      kind === 'sanger'
        ? { ...readData(), mutationColumns: [2] }
        : { kind, label: 'Consensus', alignedReference: 'ACATAC', alignedQuery: 'ACGTAC' };
    const args = paintArgs(container, data);
    try {
      for (const [mode, ink] of [
        ['light', 0x991b28],
        ['dark', 0xffb4ac],
        ['light', 0x991b28],
      ] as const) {
        renderer.paint({
          ...args,
          theme: webglThemeForMode(mode),
          pathMapper: { ...args.pathMapper, sequenceOpacity: 1 },
        });
        expect(container.children.some((child) => 'text' in child && child.tint === ink)).toBe(
          true
        );
      }
    } finally {
      renderer.unmount(container);
    }
  }
);

it.each([1, 2, 3])(
  'narrows all four waveform strokes as peaks get closer at display scale %s',
  (resolution) => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const args = paintArgs(container, readData());
    const strokes = vi.spyOn(container.children[2] as Graphics, 'stroke');
    try {
      let previousInkWidth = 2;
      for (const scale of [8, 4, 2, 1, 0.5, 0.25]) {
        strokes.mockClear();
        renderer.paint({
          ...args,
          renderer: { resolution } as TrackPaintArgs['renderer'],
          pathMapper: { ...args.pathMapper, pixelsPerBp: scale, bpLeftX: (bp) => scale * bp },
        });
        expect(strokes).toHaveBeenCalledTimes(4);
        const style = strokes.mock.calls[0][0] as { width: number; alpha: number };
        expect(style.width).toBeGreaterThanOrEqual(1 / resolution);
        const inkWidth = style.width * style.alpha;
        expect(inkWidth).toBeGreaterThan(0);
        expect(inkWidth).toBeLessThan(previousInkWidth);
        if (scale === 8) expect(inkWidth).toBe(1.25);
        if (scale <= 0.5) expect(inkWidth).toBeLessThan(0.2);
        previousInkWidth = inkWidth;
      }
    } finally {
      renderer.unmount(container);
    }
  }
);

describe('Sanger read paint ownership', () => {
  it('attests only the exact successfully painted Sanger data', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data = readData();
    try {
      renderer.paint(paintArgs(container, data));
      expect(renderer.getDiagnostics(container)).toMatchObject({
        kind: 'sanger',
        channelStrokes: 4,
        qualityBars: 6,
        baseGlyphs: 6,
      });
      const painted = receipt(renderer, container, data);
      expect(painted).toEqual({
        paintCount: 1,
        traceVisible: true,
        qualityVisible: true,
        basesVisible: true,
      });
      expect(receipt(renderer, container, { ...data })).toBeNull();
      expect(Object.keys(painted!).sort()).toEqual([
        'basesVisible',
        'paintCount',
        'qualityVisible',
        'traceVisible',
      ]);
    } finally {
      renderer.unmount(container);
    }
  });

  it('refuses unpainted, replaced, non-Sanger and unmounted data', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const first = readData();
    const second = readData();
    try {
      expect(receipt(renderer, container, first)).toBeNull();
      renderer.paint(paintArgs(container, first));
      renderer.paint(paintArgs(container, second));
      expect(receipt(renderer, container, first)).toBeNull();
      expect(receipt(renderer, container, second)?.paintCount).toBe(2);
      const alignment: SequenceReadTrackData = {
        kind: 'alignment',
        label: 'synthetic-alignment',
        alignedReference: 'ACGTAC',
        alignedQuery: 'ACGTAC',
      };
      renderer.paint(paintArgs(container, alignment));
      expect(receipt(renderer, container, alignment)).toBeNull();
      expect(receipt(renderer, container, second)).toBeNull();
    } finally {
      renderer.unmount(container);
    }
    expect(receipt(renderer, container, second)).toBeNull();
  });

  it('refuses hidden and fully offscreen lanes without reusing old paint', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data = readData();
    try {
      renderer.paint(paintArgs(container, data));
      container.visible = false;
      expect(receipt(renderer, container, data)).toBeNull();
      container.visible = true;
      const offscreen = paintArgs(container, data);
      renderer.paint({ ...offscreen, containerTopPx: offscreen.viewportHeightPx + 1 });
      expect(receipt(renderer, container, data)).toBeNull();
      renderer.paint({
        ...offscreen,
        layoutEntry: { ...offscreen.layoutEntry, hidden: true },
      });
      expect(receipt(renderer, container, data)).toBeNull();
      renderer.paint(paintArgs(container, null));
      expect(receipt(renderer, container, data)).toBeNull();
    } finally {
      renderer.unmount(container);
    }
  });

  it('invalidates an earlier eligible receipt when a later paint throws', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data = readData();
    try {
      renderer.paint(paintArgs(container, data));
      const prior = receipt(renderer, container, data);
      const failure = { ownedPaintFailure: true };
      const failed = paintArgs(container, data);
      let thrown: unknown;
      try {
        renderer.paint({
          ...failed,
          pathMapper: {
            ...failed.pathMapper,
            bpLeftX: () => {
              throw failure;
            },
          },
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(failure);
      expect(receipt(renderer, container, data)).toBeNull();
      renderer.paint(paintArgs(container, data));
      expect(receipt(renderer, container, data)!.paintCount).toBeGreaterThan(prior!.paintCount);
    } finally {
      renderer.unmount(container);
    }
  });

  it('advances paint identity only on a new paint and keeps containers independent', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const first = renderer.mount(mountArgs);
    const second = renderer.mount(mountArgs);
    const data = readData();
    try {
      renderer.paint(paintArgs(first, data));
      const before = receipt(renderer, first, data);
      expect(receipt(renderer, first, data)).toEqual(before);
      expect(receipt(renderer, second, data)).toBeNull();
      renderer.paint(paintArgs(second, data));
      expect(receipt(renderer, first, data)).toEqual(before);
      renderer.paint(paintArgs(first, data));
      expect(receipt(renderer, first, data)!.paintCount).toBeGreaterThan(before!.paintCount);
    } finally {
      renderer.unmount(first);
      renderer.unmount(second);
    }
  });

  it('keeps quality admission distinct from physically visible positive-quality bars', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data = readData([0, 0, 0, 0, 0, 0]);
    try {
      renderer.paint(paintArgs(container, data));
      expect(renderer.getDiagnostics(container)).toMatchObject({
        channelStrokes: 4,
        qualityBars: 0,
        baseGlyphs: 6,
      });
      expect(receipt(renderer, container, data)).toMatchObject({
        traceVisible: true,
        qualityVisible: false,
        basesVisible: true,
      });
      expect(data.sequence).toBe('ACGTAC');
      expect(data.quality).toEqual([0, 0, 0, 0, 0, 0]);
    } finally {
      renderer.unmount(container);
    }
  });

  it('reports only read bands intersecting a partially clipped viewport', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data = readData();
    const args = paintArgs(container, data);
    try {
      container.position.set(0, 194);
      renderer.paint({ ...args, containerTopPx: 194 });
      const labelOnly = receipt(renderer, container, data);
      expect(labelOnly?.traceVisible ?? false).toBe(false);
      expect(labelOnly?.qualityVisible ?? false).toBe(false);
      expect(labelOnly?.basesVisible ?? false).toBe(false);

      container.position.set(0, -50);
      renderer.paint({ ...args, containerTopPx: -50 });
      expect(receipt(renderer, container, data)).toMatchObject({
        traceVisible: true,
        qualityVisible: false,
        basesVisible: false,
      });

      container.position.set(0, 150);
      renderer.paint({ ...args, containerTopPx: 150 });
      expect(receipt(renderer, container, data)).toMatchObject({
        traceVisible: false,
        qualityVisible: true,
        basesVisible: true,
      });
    } finally {
      renderer.unmount(container);
    }
  });

  it('respects the real scrolling-parent clip top for each read band', () => {
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const container = renderer.mount(mountArgs);
    const data = readData();
    const args = paintArgs(container, data);
    try {
      const masked = { ...args, contentClipTopPx: 100 };
      renderer.paint(masked);
      expect(receipt(renderer, container, data)).toMatchObject({
        traceVisible: true,
        qualityVisible: false,
        basesVisible: false,
      });
      const fullyMasked = { ...args, contentClipTopPx: args.viewportHeightPx };
      renderer.paint(fullyMasked);
      const hidden = receipt(renderer, container, data);
      expect(hidden?.traceVisible ?? false).toBe(false);
      expect(hidden?.qualityVisible ?? false).toBe(false);
      expect(hidden?.basesVisible ?? false).toBe(false);
    } finally {
      renderer.unmount(container);
    }
  });
});

describe('sample annotation translation', () => {
  it.each(['sanger', 'consensus'] as const)(
    'keeps the sample stop glyph on its gapped columns while panning the %s row',
    async (kind) => {
      const { LinearPathMapper } = await import('../shared/path-mapper');
      const { sampleAnnotationHeight } = await import('./sample-annotation-band');
      const { Text, Graphics } = await import('pixi.js');
      const renderer = new rendererModule.PixiSequenceReadTrackRenderer('sequence-read', 'gutter');
      const theme = webglThemeForMode('light');
      const container = renderer.mount({ chromosome, theme });
      const data: SequenceReadTrackData = {
        ...(kind === 'sanger'
          ? readData()
          : {
              kind: 'alignment' as const,
              isConsensus: true,
              label: 'sample',
              alignedReference: 'ATG-AG',
              alignedQuery: 'ATTGAG',
            }),
        sampleAnnotations: [
          {
            feature: {
              id: 1,
              start: 0,
              end: 6,
              type: 'CDS',
              direction: 'forward',
              color: 0x008800,
              lane: 0,
              displayName: 'CDS',
              segments: [
                { start: 1, end: 1 },
                { start: 3, end: 6 },
              ],
            },
            codons: [
              {
                startBp: 2,
                endBp: 5,
                aa: '*',
                codon: 'TGA',
                isStop: true,
                isStart: false,
                mutation: {
                  kind: 'substitution',
                  referenceCodons: [],
                  queryCodon: 'TGA',
                  queryAa: '*',
                  queryResidueIndex: 1,
                  prematureStop: true,
                  frameShifted: false,
                  stopLost: false,
                },
              },
            ],
          },
        ],
      };
      const bodyHeight = kind === 'sanger' ? 80 : 20;
      const bandHeight = sampleAnnotationHeight(data.sampleAnnotations);
      const args = paintArgs(container, data);
      const paint = (first: number, showTranslation: boolean, detailProgress = 1) => {
        const pathMapper = new LinearPathMapper({
          viewportWidth: 120,
          viewportHeight: 250,
          bpPerPixel: 1 / 20,
          viewStartBp: first,
          viewEndBp: first + 6,
          annotationLanes: 1,
          translationLanes: 1,
          hasSequence: true,
        });
        renderer.paint({
          ...args,
          data: { ...data, sampleShowTranslation: showTranslation },
          theme,
          viewportWidthPx: 120,
          viewportBpRange: { start: first, end: first + 6 },
          layoutEntry: {
            ...args.layoutEntry,
            height: bodyHeight + sampleAnnotationHeight(data.sampleAnnotations, showTranslation),
          },
          pathMapper,
          cdsRendering: {
            genome: { length: chromosome.length, circular: false },
            state: {
              morph: 0,
              viewOffset: 0,
              zoom: 20,
              width: 120,
              height: 250,
              selectedIds: new Set(),
              hoveredId: null,
              highlightRange: null,
              cursorPosition: null,
              hoveredCutSiteId: null,
              perfPanelVisible: false,
            },
            detailProgress,
          },
        });
      };
      function stopPosition(children: Container): { x: number; y: number } | null {
        for (const child of children.children) {
          if (!child.visible) continue;
          if (child instanceof Text && child.text === '*') return child.getGlobalPosition();
          const nested = stopPosition(child);
          if (nested) return nested;
        }
        return null;
      }
      paint(0, true);
      const stop = stopPosition(container);
      expect(stop).not.toBeNull();
      expect(stop!.y).toBeGreaterThan(bodyHeight);
      expect(stop!.y).toBeLessThan(bodyHeight + bandHeight);
      expect(stop!.x).toBeGreaterThanOrEqual(40);
      expect(stop!.x).toBeLessThan(100);
      expect(renderer.hitTestSampleCodon(container, stop!.x, stop!.y)).toMatchObject({
        start: 2,
        end: 4,
        mutation: { queryCodon: 'TGA', queryAa: '*', prematureStop: true },
      });
      paint(1, true);
      expect(stopPosition(container)?.x).toBeCloseTo(stop!.x - 20);
      expect(renderer.hitTestSampleCodon(container, stop!.x - 20, stop!.y)?.start).toBe(2);
      const rectangles = vi.spyOn(Graphics.prototype, 'rect');
      const polygons = vi.spyOn(Graphics.prototype, 'poly');
      paint(0, true, 0);
      const codonBoxes = rectangles.mock.calls.filter(
        ([, y, , height]) => y === 16 && height === 14
      );
      expect(codonBoxes.map(([x, , width]) => [x, width])).toEqual([[40, 60]]);
      const blocks = polygons.mock.calls.flatMap(([points]) => {
        if (!Array.isArray(points) || points.length !== 12 || points[1] !== 0 || points[7] !== 14)
          return [];
        return [[points[10], points[4]]];
      });
      expect(blocks).toEqual([
        [0, 20],
        [40, 120],
      ]);
      polygons.mockRestore();
      rectangles.mockRestore();
      paint(0, false);
      expect(stopPosition(container)).toBeNull();
      expect(sampleAnnotationHeight(data.sampleAnnotations, false)).toBeLessThan(bandHeight);
      renderer.unmount(container);
    }
  );
});

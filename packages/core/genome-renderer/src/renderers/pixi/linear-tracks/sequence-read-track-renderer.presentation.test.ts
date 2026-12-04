import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Buffer as PixiBuffer, Container, Renderer } from 'pixi.js';
import { SEQUENCE_FONT_FAMILY } from '@waypoint/platform';
import { unpackBpCoordinate } from '../overview/bp-coordinate-packing';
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
const mountArgs = { chromosome, theme: { mode: 'light' } } as TrackMountArgs;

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
    pathMapper: {
      pixelsPerBp: 10,
      sequenceFontSize: 11,
      rowHeight: 14,
      sequenceOpacity: 1,
      sequenceVisible: true,
      bpLeftX: (bp: number) => bp * 10,
    },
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

      container.position.set(0, -100);
      renderer.paint({ ...args, containerTopPx: -100 });
      expect(receipt(renderer, container, data)).toMatchObject({
        traceVisible: false,
        qualityVisible: true,
        basesVisible: true,
      });

      container.position.set(0, 150);
      renderer.paint({ ...args, containerTopPx: 150 });
      expect(receipt(renderer, container, data)).toMatchObject({
        traceVisible: true,
        qualityVisible: false,
        basesVisible: false,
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
        traceVisible: false,
        qualityVisible: true,
        basesVisible: true,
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

describe('Sanger track geometry', () => {
  beforeAll(async () => {
    const atlas = await import('../tracks/retained-linear-nucleotide-layer');
    const { Texture } = await import('pixi.js');
    const glyph = {
      localLeft: -3,
      localTop: -7,
      localRight: 3,
      localBottom: 7,
      uvLeft: 0,
      uvTop: 0,
      uvRight: 1,
      uvBottom: 1,
    };
    vi.spyOn(atlas, 'createLinearNucleotideGlyphAtlas').mockImplementation(() => ({
      source: Texture.WHITE.source,
      fontFamily: SEQUENCE_FONT_FAMILY,
      glyphs: new Map(Array.from('ACGTNacgtn-', (base) => [base, glyph])),
      glyphCoordinateScale: 1,
      glyphGeometryFontSizePx: 16,
      atlasMeasurementFontSizePx: 16,
      verticalMetrics: () => ({ top: -7, bottom: 7, strikeY: 0 }),
      dispose() {},
    }));
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  async function mounted(data: ReadData, length = 200) {
    const { Mesh, RendererType } = await import('pixi.js');
    const renderer = new rendererModule.PixiSequenceReadTrackRenderer();
    const chr = { ...chromosome, length };
    const container = renderer.mount({ ...mountArgs, chromosome: chr });
    const webgl = {
      type: RendererType.WEBGL,
      resolution: 2,
      buffer: { updateBuffer: vi.fn() },
      texture: { initSource: vi.fn() },
    } as unknown as Renderer;
    const args = paintArgs(container, data);
    function paint(start: number, end: number, scale = 10, options: Partial<typeof args> = {}) {
      renderer.paint({
        ...args,
        renderer: webgl,
        chromosome: chr,
        viewportBpRange: { start, end },
        viewportWidthPx: (end - start) * scale,
        pathMapper: {
          ...args.pathMapper,
          pixelsPerBp: scale,
          sequenceVisible: scale >= 4,
          bpLeftX: (bp) => (bp - start) * scale,
        },
        ...options,
      });
    }
    function meshes(node: Container = container): InstanceType<typeof Mesh>[] {
      return node.children.flatMap((child) => [
        ...(child instanceof Mesh ? [child] : []),
        ...meshes(child),
      ]);
    }
    function bufferVersions() {
      return new Map<PixiBuffer, number>(
        meshes().flatMap(({ geometry }) =>
          geometry.buffers.map((buffer) => [buffer, buffer._updateID] as const)
        )
      );
    }
    return {
      renderer,
      container,
      args,
      paint,
      bufferVersions,
      meshes,
      geometryCounts() {
        const d = renderer.getDiagnostics(container);
        if (!d || !('waveformGeometryBuilds' in d)) throw new Error('Expected GPU read geometry');
        return [
          d.waveformGeometryBuilds,
          d.waveformBufferUploads,
          d.callGeometryBuilds,
          d.callBufferUploads,
        ];
      },
    };
  }

  it('keeps waveform and call buffers through horizontal pan, zoom, height changes and amplitude adjustment', async () => {
    const data = { ...readData(), baseToColumn: [18, 19, 21, 23, 24, 25], gapped: true };
    const f = await mounted(data);
    try {
      f.paint(14, 32);
      const initial = f.bufferVersions();
      expect(initial.size).toBeGreaterThan(0);
      const counts = f.geometryCounts();
      for (const count of counts) expect(count).toBeGreaterThan(0);
      for (const [start, scale] of [
        [14.5, 10],
        [11.25, 10],
        [16, 6],
        [17, 2],
        [17.5, 0.8],
        [14.5, 9],
        [14, 10],
      ]) {
        f.paint(start, start + 18, scale);
        const waveform = f.meshes().find((mesh) => mesh.geometry.attributes.aSignal);
        const camera = waveform?.shader?.resources.waveform.uniforms.uCamera;
        expect(camera).toBeDefined();
        const [chunk, delta, pixelsPerBp, offset] = camera;
        expect((21 - unpackBpCoordinate(chunk, delta)) * pixelsPerBp + offset).toBeCloseTo(
          (21 - start) * scale
        );
        const next = f.bufferVersions();
        expect([...next.keys()]).toHaveLength(initial.size);
        for (const [buffer, version] of initial) expect(next.get(buffer)).toBe(version);
      }
      const higher = { ...data, gain: 3 };
      f.paint(14, 32, 10, { data: higher, layoutEntry: { ...f.args.layoutEntry, height: 200 } });
      const changed = f.bufferVersions();
      for (const [buffer, version] of initial) expect(changed.get(buffer)).toBe(version);
      expect(f.geometryCounts()).toEqual(counts);
      expect(f.renderer.getPaintReceipt(f.container, data)).toBeNull();
      expect(f.renderer.getPaintReceipt(f.container, higher)?.traceVisible).toBe(true);
    } finally {
      f.renderer.unmount(f.container);
    }
  });

  it('preserves measured peaks and alignment breaks when reducing a dense waveform', async () => {
    const bases = 200;
    const columns = Array.from({ length: bases }, (_, i) => (i < 100 ? i : i + 8));
    const peaks = columns.map((_, i) => 4 + i * 12);
    const channel = Array<number>(bases * 12).fill(2);
    channel[peaks[39]] = 100;
    channel[peaks[162]] = 91;
    const data = {
      ...readData(),
      trace: {
        ...readData().trace,
        channels: { A: channel, C: [], G: [], T: [] },
        peakPositions: peaks,
        maxValue: 100,
      },
      sequence: 'A'.repeat(bases),
      baseToColumn: columns,
    };
    const f = await mounted(data, 208);
    try {
      let fullCount = 0;
      for (const scale of [16, 0.08]) {
        f.paint(0, 208, scale);
        const maxima = new Set<number>();
        let count = 0;
        for (const mesh of f.meshes().filter((m) => m.visible && m.geometry.attributes.aSignal)) {
          const geom = mesh.geometry;
          const range = geom.attributes.aRange;
          const packed = geom.getBuffer('aRange').data as Float32Array;
          const stride = range.stride! / Float32Array.BYTES_PER_ELEMENT;
          for (let n = 0; n < geom.instanceCount; n++) {
            const j = range.offset! / Float32Array.BYTES_PER_ELEMENT + n * stride;
            const start = unpackBpCoordinate(packed[j], packed[j + 1]);
            const end = start + packed[j + 2];
            expect(
              end <= 100.0001 || start >= 107.9999,
              `Segment ${start}–${end} at ${scale} px/bp`
            ).toBe(true);
            if (packed[j + 3] > 0.9) maxima.add(Number(start.toFixed(3)));
            if (packed[j + 4] > 0.9) maxima.add(Number(end.toFixed(3)));
            count++;
          }
        }
        expect([...maxima].sort((a, b) => a - b)).toEqual([39.5, 170.5]);
        if (scale === 16) fullCount = count;
        else expect(count).toBeLessThan(fullCount / 4);
      }
    } finally {
      f.renderer.unmount(f.container);
    }
  });

  it('updates geometry for replacement trace data and frees owned buffers on unmount', async () => {
    const data = readData();
    const f = await mounted(data);
    try {
      f.paint(0, 6);
      const first = f.geometryCounts();
      const replacement = {
        ...readData(),
        sequence: 'CTTGGA',
        baseToColumn: [12, 13, 14, 16, 17, 18],
      };
      f.paint(12, 19, 10, { data: replacement });
      expect(f.renderer.getPaintReceipt(f.container, data)).toBeNull();
      expect(f.renderer.getPaintReceipt(f.container, replacement)).toMatchObject({
        traceVisible: true,
        basesVisible: true,
      });
      for (const [i, count] of f.geometryCounts().entries())
        expect(count).toBeGreaterThan(first[i]);
      const buffers = [...f.bufferVersions().keys()];
      expect(buffers.length).toBeGreaterThan(0);
      f.renderer.unmount(f.container);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      if (!f.container.destroyed) f.renderer.unmount(f.container);
    }
  });

  it('reports only visible peaks, quality bars and gap glyphs across the circular origin', async () => {
    const data = {
      ...readData(),
      baseToColumn: [18, 19, 21, 25, 26, 27],
      cycleLength: 20,
      gapped: true,
      deletionColumns: [3],
    };
    const f = await mounted(data, 20);
    try {
      for (const [start, end, trace, bases] of [
        [0, 4, true, true],
        [3, 4, false, true],
        [10, 12, false, false],
        [18, 20, true, true],
      ] as const) {
        f.paint(start, end);
        const observed = f.renderer.getPaintReceipt(f.container, data);
        expect(observed?.traceVisible ?? false).toBe(trace);
        expect(observed?.basesVisible ?? false).toBe(bases);
        expect(observed?.qualityVisible ?? false).toBe(trace);
      }
      f.paint(18, 20, 10, { contentClipTopPx: 110 });
      expect(f.renderer.getPaintReceipt(f.container, data)).toMatchObject({
        traceVisible: false,
        basesVisible: true,
        qualityVisible: true,
      });
      f.paint(18, 20, 10, { data: null });
      expect(f.renderer.getPaintReceipt(f.container, data)).toBeNull();
    } finally {
      f.renderer.unmount(f.container);
    }
  });
});

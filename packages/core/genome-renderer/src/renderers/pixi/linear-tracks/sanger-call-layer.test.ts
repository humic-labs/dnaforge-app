import observations from '../../../../../../../test-fixtures/alignments/sanger-frameshifts/observations.json';
import { Mesh, RendererType, Texture, type Renderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  PixiSequenceReadTrackRenderer,
  type SequenceReadTrackData,
} from './sequence-read-track-renderer';
import { SangerCallLayer } from './sanger-call-layer';
import type { TrackPaintArgs } from './types';

vi.mock('../tracks/retained-linear-nucleotide-layer', () => ({
  createLinearNucleotideGlyphAtlas: () => ({
    source: Texture.WHITE.source,
    glyphCoordinateScale: 1,
    glyphGeometryFontSizePx: 16,
    glyphs: new Map(
      ['a', 'C', '-', 'n'].map((c, i) => [
        c,
        {
          localLeft: -4,
          localTop: -6,
          localRight: 4,
          localBottom: 6,
          uvLeft: i / 4,
          uvTop: 0,
          uvRight: (i + 1) / 4,
          uvBottom: 1,
        },
      ])
    ),
    dispose: vi.fn(),
  }),
}));

describe('Sanger call geometry', () => {
  it('retains consensus calls, mutation marks and coverage on WebGL pans and zooms, then rebuilds for new data or distant bases', () => {
    const renderer = new PixiSequenceReadTrackRenderer();
    const container = renderer.mount({} as never);
    const sequence = 'C'.repeat(4000);
    const data: SequenceReadTrackData = {
      kind: 'alignment',
      label: 'Paired consensus',
      isConsensus: true,
      alignedReference: sequence,
      alignedQuery: sequence.slice(0, 125) + 'a-' + sequence.slice(127),
      coveredColumns: [{ start: 50, end: 3000 }],
    };
    const webgl = { type: RendererType.WEBGL } as Renderer;
    const paint = (start: number, pixelsPerBp = 10, opacity = 1, lane = data, muted = false) => {
      renderer.paint({
        container,
        data: lane,
        presentation: muted ? { consensusEmphasis: 'muted' } : {},
        renderer: webgl,
        viewportWidthPx: 640,
        viewportHeightPx: 100,
        viewportBpRange: { start, end: start + 640 / pixelsPerBp },
        pathMapper: {
          pixelsPerBp,
          bpLeftX: (column: number) => (column - start) * pixelsPerBp,
          sequenceOpacity: opacity,
          sequenceFontSize: 16,
        },
        layoutEntry: { height: 24 },
        containerTopPx: 0,
        chromosome: { length: 4000 },
        theme: { mode: 'light' },
      } as unknown as TrackPaintArgs<SequenceReadTrackData>);
      return renderer.getDiagnostics(container);
    };
    expect(paint(120)).toMatchObject({ baseGlyphs: 64, mutationColumns: 2, callBufferUploads: 1 });
    const mesh = container.getChildByLabel('sanger-call-quads', true) as Mesh;
    const buffer = mesh.geometry.getBuffer('aCall').data;
    expect(paint(120, 10, 1, data, true)).toMatchObject({ baseGlyphs: 64, mutationColumns: 2, callBufferUploads: 1 });
    const wash = container.getChildByLabel('muted-consensus');
    expect(wash).toMatchObject({ width: 640, height: 24, visible: true, eventMode: 'none' });
    expect(wash!.alpha).toBeCloseTo(0.55);
    expect(container.children.at(-1)).toBe(wash);
    expect(mesh.geometry.getBuffer('aCall').data).toBe(buffer);
    expect(paint(120)).toMatchObject({ baseGlyphs: 64, mutationColumns: 2, callBufferUploads: 1 });
    expect(wash?.visible).toBe(false);
    const values = Array.from({ length: mesh.geometry.instanceCount }, (_, i) =>
      buffer.slice(13 * i, 13 * (i + 1))
    );
    expect(values.filter((v) => v[2] === 5 && v[12] === 2).map((v) => v[1])).toEqual([125, 126]);
    expect(values.find((v) => v[2] === 2)?.slice(1, 4)).toEqual(new Float32Array([50, 2, 2950]));
    for (let tick = 1; tick <= 120; tick++) {
      expect(paint(120 + tick / 4)).toMatchObject({ callBufferUploads: 1 });
    }
    expect(paint(150, 0.1, 0)).toMatchObject({ baseGlyphs: 0, callBufferUploads: 1 });
    expect(paint(150, 16)).toMatchObject({ baseGlyphs: 40, callBufferUploads: 1 });
    expect(mesh.geometry.getBuffer('aCall').data).toBe(buffer);
    expect(paint(1000)).toMatchObject({ baseGlyphs: 64, callBufferUploads: 2 });
    expect(paint(1000, 10, 1, { ...data, alignedQuery: sequence })).toMatchObject({
      callBufferUploads: 3,
      mutationColumns: 0,
    });
    expect(paint(1000, 10, 1, { ...data, coveredColumns: [{ start: 0, end: 60 }] })).toMatchObject({
      callBufferUploads: 4,
      baseGlyphs: 0,
    });
    renderer.unmount(container);
  });
  it.each(observations.reads)(
    'keeps the GPU glyph tint and indel span in the same alignment cell for $file',
    (read) => {
      const renderer = new PixiSequenceReadTrackRenderer();
      const container = renderer.mount({} as never);
      const { alignedReference, alignedQuery } = read;
      try {
        for (const scale of [3.75, 17.125]) {
          const start = 0.25;
          renderer.paint({
            container,
            renderer: { type: RendererType.WEBGL } as Renderer,
            data: { kind: 'alignment', label: read.file, alignedReference, alignedQuery },
            viewportWidthPx: alignedQuery.length * scale,
            viewportHeightPx: 100,
            viewportBpRange: { start, end: alignedQuery.length },
            pathMapper: {
              pixelsPerBp: scale,
              bpLeftX: (c: number) => (c - start) * scale,
              sequenceOpacity: 1,
              sequenceFontSize: 16,
            },
            theme: { mode: 'light' },
            layoutEntry: { height: 32 },
            chromosome: { length: alignedQuery.length },
          } as unknown as Parameters<typeof renderer.paint>[0]);
          const geometry = (container.getChildByLabel('sanger-call-quads', true) as Mesh).geometry;
          const buffer = geometry.getBuffer('aCall').data;
          const changed = new Set<number>(),
            tinted = new Set<number>(),
            gaps = new Set<number>();
          for (let i = 0; i < geometry.instanceCount; i++) {
            const [, col, kind, span] = buffer.slice(i * 13, i * 13 + 4);
            if (kind === 0 || kind === 1) {
              for (let c = col; c < col + span; c++) {
                changed.add(c);
                if (kind === 1) gaps.add(c);
              }
            }
            if (kind === 5 && buffer[i * 13 + 12] === 2) tinted.add(col);
          }
          expect(tinted).toEqual(changed);
          const first = alignedQuery.search(/[^-]/),
            last = alignedQuery.replace(/-+$/, '').length;
          const expected = new Set<number>();
          for (let c = first; c < last; c++) {
            if ((alignedQuery[c] === '-') !== (alignedReference[c] === '-')) expected.add(c);
          }
          expect(gaps).toEqual(expected);
        }
      } finally {
        renderer.unmount(container);
      }
    }
  );

  it('keeps a measured deletion when the display origin crosses it, and rebinds a changed length verdict', () => {
    const read = observations.reads.find((row) => row.file === 'AB1041.ab1')!;
    const deletion = read.alignedQuery.indexOf('-------', 200);
    expect(deletion).toBeGreaterThan(200);
    const origin = deletion + 3;
    const rotate = (text: string) => text.slice(origin) + text.slice(0, origin);
    const alignedQuery = rotate(read.alignedQuery);
    const alignedReference = rotate(read.alignedReference);
    const length = alignedQuery.length;
    const renderer = new PixiSequenceReadTrackRenderer();
    const container = renderer.mount({} as never);
    const webgl = { type: RendererType.WEBGL } as Renderer;
    const spans = [
      { start: 0, end: 10 },
      { start: length - 9, end: length },
    ];
    const lane = {
      kind: 'alignment' as const,
      label: read.file,
      alignedReference,
      alignedQuery,
      coveredColumns: spans,
      variantCoveredColumns: spans,
    };
    function paint(data: SequenceReadTrackData) {
      renderer.paint({
        container,
        data,
        renderer: webgl,
        viewportWidthPx: length * 16,
        viewportHeightPx: 100,
        viewportBpRange: { start: 0, end: length },
        pathMapper: {
          pixelsPerBp: 16,
          bpLeftX: (c: number) => c * 16,
          sequenceOpacity: 1,
          sequenceFontSize: 16,
        },
        theme: { mode: 'light' },
        layoutEntry: { height: 32 },
        chromosome: { length },
      } as unknown as Parameters<typeof renderer.paint>[0]);
      const geometry = (container.getChildByLabel('sanger-call-quads', true) as Mesh).geometry;
      const buffer = geometry.getBuffer('aCall').data;
      const gaps = new Set<number>();
      for (let i = 0; i < geometry.instanceCount; i++) {
        const [, start, kind, span] = buffer.slice(i * 13, i * 13 + 4);
        if (kind === 1) for (let c = start; c < start + span; c++) gaps.add(c);
      }
      return gaps;
    }
    try {
      expect(paint(lane)).toEqual(new Set([length - 3, length - 2, length - 1, 0, 1, 2, 3]));
      const unresolved = {
        ...lane,
        alignedReference: '-' + alignedReference.slice(1),
        alignedQuery: 'N' + alignedQuery.slice(1),
      };
      expect(paint(unresolved).has(0)).toBe(true);
      expect(paint({ ...unresolved, uncertainLengthColumns: new Set([0]) }).has(0)).toBe(false);
    } finally {
      renderer.unmount(container);
    }
  });

  it('keeps the short padding dash distinct from seven measured deletion hyphens in consensus and Sanger geometry', () => {
    const renderer = new PixiSequenceReadTrackRenderer();
    const ref = 'AACCTCAC-C';
    const query = 'A--------C';
    const args = {
      renderer: { type: RendererType.WEBGL } as Renderer,
      containerTopPx: 0, viewportWidthPx: 160, viewportHeightPx: 160, viewportBpRange: { start: 0, end: ref.length },
      pathMapper: { pixelsPerBp: 16, bpLeftX: (bp: number) => bp * 16, sequenceOpacity: 1, sequenceFontSize: 16 },
      theme: { mode: 'light' }, layoutEntry: { height: 100 }, chromosome: { length: ref.length },
    };
    const deletionColumns = [1, 2, 3, 4, 5, 6, 7];
    const rows: SequenceReadTrackData[] = [
      { kind: 'alignment', isConsensus: true, label: '', alignedReference: ref, alignedQuery: query },
      {
        kind: 'sanger', label: '', sequence: 'AC', gapped: true, baseToColumn: [0, 9],
        deletionColumns, paddingColumns: [8], mutationColumns: [],
        trace: { channels: { A: [], C: [], G: [], T: [] }, peakPositions: [], baseOrder: 'ACGT', maxValue: 1 },
      },
    ];
    for (const data of rows) {
      const container = renderer.mount({} as never);
      try {
        renderer.paint({ ...args, container, data } as unknown as TrackPaintArgs<SequenceReadTrackData>);
        const geometry = (container.getChildByLabel('sanger-call-quads', true) as Mesh).geometry;
        const values = geometry.getBuffer('aCall').data;
        const hyphens: number[] = [];
        const padding: number[] = [];
        const highlights: number[] = [];
        for (let i = 0; i < geometry.instanceCount; i++) {
          const [, column, kind, length] = values.slice(i * 13, i * 13 + 4);
          if (kind === 1) {
            for (let offset = 0; offset < length; offset++) highlights.push(column + offset);
          }
          if (kind === 6 || (kind === 5 && values[13 * i + 8] === 0.5)) {
            const tint = values[13 * i + 12];
            const width = values[13 * i + 6] - values[13 * i + 4];
            expect(width).toBeCloseTo(tint === 3 ? 5.6 : 8);
            expect([2, 3]).toContain(tint);
            const columns = tint === 3 ? padding : hyphens;
            for (let offset = 0; offset < length; offset++) columns.push(column + offset);
          }
        }
        expect(hyphens).toEqual(deletionColumns);
        expect(padding).toEqual([8]);
        expect(highlights).toEqual(deletionColumns);
        expect(renderer.getDiagnostics(container)?.baseGlyphs).toBe(10);
      } finally {
        renderer.unmount(container);
      }
    }
  });

  it('draws the called sequence and only interior gap hyphens across a circular origin', () => {
    const layer = new SangerCallLayer({} as Renderer, new Float32Array(4));
    const data: Extract<SequenceReadTrackData, { kind: 'sanger' }> = {
      kind: 'sanger',
      label: 'read',
      sequence: 'aC',
      gapped: true,
      cycleLength: 10,
      quality: [40, 0],
      mutationColumns: [10],
      insertionColumns: [11],
      deletionColumns: [9, 10],
      mixedCalls: new Map([[1, 'M']]),
      baseToColumn: [8, 11],
      trace: {
        channels: { A: [], C: [], G: [], T: [] },
        peakPositions: [],
        maxValue: 1,
        baseOrder: 'ACGT',
      },
    };
    const args = {
      viewportBpRange: { start: 0, end: 10 },
      viewportWidthPx: 100,
      viewportHeightPx: 100,
      containerTopPx: 0,
      chromosome: { length: 10 },
      layoutEntry: { height: 100 },
      pathMapper: { pixelsPerBp: 10, bpLeftX: (bp: number) => bp * 10, sequenceFontSize: 16 },
      theme: { mode: 'light' },
    } as unknown as TrackPaintArgs;
    layer.paint(args, data, {
      traceTop: 2,
      traceHeight: 55,
      baseline: 58,
      lettersTop: 80,
      letterHeight: 16,
      letterOpacity: 1,
    });
    const geometry = (layer.container.getChildByLabel('sanger-call-quads') as Mesh).geometry;
    const values = geometry.getBuffer('aCall').data;
    const glyphs = Array.from({ length: geometry.instanceCount }, (_, i) =>
      Array.from(values.slice(i * 13, (i + 1) * 13))
    )
      .filter((record) => record[2] >= 5)
      .map((record) => ({
        column: record[1],
        kind: record[2],
        count: record[3],
        uv: record[8],
        tint: record[12],
      }));
    expect(glyphs).toEqual([
      { column: 1, kind: 5, count: 1, uv: 0.25, tint: 2 },
      { column: 8, kind: 5, count: 1, uv: 0, tint: 0 },
      { column: 0, kind: 6, count: 1, uv: 0.5, tint: 2 },
      { column: 9, kind: 6, count: 1, uv: 0.5, tint: 2 },
    ]);
    expect(layer.getDiagnostics(args)).toMatchObject({
      baseGlyphs: 4,
      qualityBars: 1,
      mutationColumns: 3,
      deletionColumns: 2,
      mixedCalls: 1,
    });
    expect(layer.callVisibility({ ...args, contentClipTopPx: 80 })).toEqual({
      basesVisible: true,
      qualityVisible: false,
    });
    const zoomedOut = {
      ...args,
      pathMapper: { ...args.pathMapper, pixelsPerBp: 0.4 },
    };
    layer.paint(zoomedOut, data, {
      traceTop: 2,
      traceHeight: 55,
      baseline: 58,
      lettersTop: 80,
      letterHeight: 16,
      letterOpacity: 0,
    });
    expect(geometry.instanceCount).toBe(2);
    expect(
      Array.from({ length: geometry.instanceCount }, (_, i) => [
        values[13 * i + 2],
        values[13 * i + 1],
        values[13 * i + 3],
      ])
    ).toEqual([
      [1, 0, 2],
      [1, 9, 1],
    ]);
    expect(layer.getDiagnostics(zoomedOut)).toMatchObject({
      baseGlyphs: 0,
      qualityBars: 0,
      mutationColumns: 3,
      deletionColumns: 2,
      geometryBuildCount: 1,
      bufferUploadCount: 1,
    });
    layer.destroy();
  });
});

import { Mesh, Texture, type Renderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import type { SequenceReadTrackData } from './sequence-read-track-renderer';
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
      { column: 1, kind: 5, count: 1, uv: 0.25, tint: 1 },
      { column: 8, kind: 5, count: 1, uv: 0, tint: 0 },
      { column: 0, kind: 6, count: 1, uv: 0.5, tint: 2 },
      { column: 9, kind: 6, count: 1, uv: 0.5, tint: 0 },
    ]);
    expect(layer.getDiagnostics(args)).toMatchObject({
      baseGlyphs: 4,
      qualityBars: 1,
      mutationColumns: 1,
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
      mutationColumns: 1,
      deletionColumns: 2,
      geometryBuildCount: 1,
      bufferUploadCount: 1,
    });
    layer.destroy();
  });
});

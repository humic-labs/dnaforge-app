import { describe, expect, it } from 'vitest';
import {
  TileCache,
  visibleTiles,
  type Assembly,
  type TileData,
} from '@waypoint/genome-renderer';

import { composeMultiLodViewport } from './multi-lod-tile-compositor';

const ASSEMBLY: Assembly = {
  id: 'lod-test',
  displayName: 'LOD Test',
  totalLengthBp: 4096,
  chromosomes: [
    {
      chromosome: { id: 'chr1', displayName: 'chr1', length: 4096, cytobands: [] },
      globalStartBp: 0,
      globalEndBp: 4096,
      order: 0,
    },
  ],
};

function putQuantitativeTile(
  cache: TileCache,
  sourceId: string,
  level: number,
  index: number,
  records: ReadonlyArray<{ chrom: string; start: number; end: number; value: number }>
): void {
  const key = { sourceId, level, index };
  const data: TileData = {
    key,
    state: 'ready',
    count: records.length,
    byteSize: Math.max(64, records.length * 48),
    payload: { records },
  };
  cache.set({ key, state: 'ready', epoch: 1, byteSize: data.byteSize, data });
}

describe('composeMultiLodViewport', () => {
  it('clips coarser ancestor fallback tiles to the active core slot while exact tiles stream', () => {
    const cache = new TileCache({ maxEntries: 64, maxBytes: 1024 * 1024 });
    putQuantitativeTile(cache, 'src', 2, 0, [
      { chrom: 'chr1', start: 0, end: 512, value: 1 },
      { chrom: 'chr1', start: 512, end: 1024, value: 2 },
      { chrom: 'chr1', start: 1024, end: 2048, value: 3 },
      { chrom: 'chr1', start: 2048, end: 4096, value: 4 },
    ]);

    const coreTiles = visibleTiles(
      { globalStart: 0, globalEnd: 1024, viewportPx: 1024 },
      0,
      ASSEMBLY,
      0
    );
    const result = composeMultiLodViewport({
      assembly: ASSEMBLY,
      cache,
      sourceId: 'src',
      scientificKind: 'quantitative',
      targetLevel: 0,
      maxLevel: 2,
      coreTiles,
      haloTiles: [],
    });

    expect(result.coverage).toBe('coarse-fallback');
    expect(result.exactCoreReady).toBe(false);
    expect(result.hasDisplayableData).toBe(true);
    expect(result.pendingIntervals).toEqual([{ startBp: 0, endBp: 1024, state: 'pending' }]);
    expect(result.records).toEqual([
      { chrom: 'chr1', start: 0, end: 512, value: 1 },
      { chrom: 'chr1', start: 512, end: 1024, value: 2 },
    ]);
  });

  it('stitches finer child fallback tiles when zooming out before coarser tiles arrive', () => {
    const cache = new TileCache({ maxEntries: 64, maxBytes: 1024 * 1024 });
    putQuantitativeTile(cache, 'src', 0, 0, [{ chrom: 'chr1', start: 10, end: 20, value: 5 }]);
    putQuantitativeTile(cache, 'src', 0, 1, [{ chrom: 'chr1', start: 1030, end: 1040, value: 6 }]);

    const coreTiles = visibleTiles(
      { globalStart: 0, globalEnd: 2048, viewportPx: 512 },
      1,
      ASSEMBLY,
      0
    );
    const result = composeMultiLodViewport({
      assembly: ASSEMBLY,
      cache,
      sourceId: 'src',
      scientificKind: 'quantitative',
      targetLevel: 1,
      maxLevel: 2,
      coreTiles,
      haloTiles: [],
    });

    expect(result.coverage).toBe('coarse-fallback');
    expect(result.exactCoreReady).toBe(false);
    expect(result.records).toEqual([
      { chrom: 'chr1', start: 10, end: 20, value: 5 },
      { chrom: 'chr1', start: 1030, end: 1040, value: 6 },
    ]);
  });

  it('renders exact core immediately without waiting on pending or errored halos, then refines when halos resolve', () => {
    const cache = new TileCache({ maxEntries: 64, maxBytes: 1024 * 1024 });
    putQuantitativeTile(cache, 'src', 0, 1, [{ chrom: 'chr1', start: 1100, end: 1200, value: 10 }]);
    cache.set({
      key: { sourceId: 'src', level: 0, index: 0 },
      state: 'error',
      epoch: 1,
      byteSize: 0,
      data: {
        key: { sourceId: 'src', level: 0, index: 0 },
        state: 'error',
        count: 0,
        byteSize: 0,
        errorReason: 'halo error',
      },
    });

    const tiles = visibleTiles(
      { globalStart: 1024, globalEnd: 2048, viewportPx: 1024 },
      0,
      ASSEMBLY,
      1
    );
    const coreTiles = tiles.filter((tile) => tile.core);
    const haloTiles = tiles.filter((tile) => !tile.core);

    const beforeHalo = composeMultiLodViewport({
      assembly: ASSEMBLY,
      cache,
      sourceId: 'src',
      scientificKind: 'quantitative',
      targetLevel: 0,
      maxLevel: 2,
      coreTiles,
      haloTiles,
    });

    expect(beforeHalo.coverage).toBe('exact');
    expect(beforeHalo.exactCoreReady).toBe(true);
    expect(beforeHalo.pendingIntervals).toEqual([]);
    expect(beforeHalo.records).toEqual([{ chrom: 'chr1', start: 1100, end: 1200, value: 10 }]);

    putQuantitativeTile(cache, 'src', 0, 0, [{ chrom: 'chr1', start: 900, end: 1000, value: 9 }]);
    putQuantitativeTile(cache, 'src', 0, 2, [{ chrom: 'chr1', start: 2100, end: 2200, value: 11 }]);

    const afterHalo = composeMultiLodViewport({
      assembly: ASSEMBLY,
      cache,
      sourceId: 'src',
      scientificKind: 'quantitative',
      targetLevel: 0,
      maxLevel: 2,
      coreTiles,
      haloTiles,
    });

    expect(afterHalo.signature).not.toBe(beforeHalo.signature);
    expect(afterHalo.records).toEqual([
      { chrom: 'chr1', start: 900, end: 1000, value: 9 },
      { chrom: 'chr1', start: 1100, end: 1200, value: 10 },
      { chrom: 'chr1', start: 2100, end: 2200, value: 11 },
    ]);
  });

  it('reports partial coverage and pending intervals only for unready core slots', () => {
    const cache = new TileCache({ maxEntries: 64, maxBytes: 1024 * 1024 });
    putQuantitativeTile(cache, 'src', 0, 0, [{ chrom: 'chr1', start: 10, end: 20, value: 1 }]);

    const coreTiles = visibleTiles(
      { globalStart: 0, globalEnd: 2048, viewportPx: 2048 },
      0,
      ASSEMBLY,
      0
    );
    const result = composeMultiLodViewport({
      assembly: ASSEMBLY,
      cache,
      sourceId: 'src',
      scientificKind: 'quantitative',
      targetLevel: 0,
      maxLevel: 2,
      coreTiles,
      haloTiles: [],
    });

    expect(result.coverage).toBe('partial');
    expect(result.exactCoreReady).toBe(false);
    expect(result.hasDisplayableData).toBe(true);
    expect(result.pendingIntervals).toEqual([{ startBp: 1024, endBp: 2048, state: 'pending' }]);
    expect(result.records).toEqual([{ chrom: 'chr1', start: 10, end: 20, value: 1 }]);
  });
});

import { describe, it, expect } from 'vitest';
import { alignmentColumnRuns, visibleReferenceRuns, projectSignalBins } from './projected-signal';

describe('BigWig bins on alignment columns', () => {
  const axis = {
    length: 10,
    biologicalLength: 6,
    bioToColumn: (n: number) => [0, 1, 4, 5, 6, 9][n] ?? null,
    columnToBio: (n: number) => [0, 1, null, null, 2, 3, 4, null, null, 5][n] ?? null,
  };
  it('splits signed and measured zero bins at insertions and leaves absent coverage empty', () => {
    const runs = visibleReferenceRuns(alignmentColumnRuns(axis), 1, 10);
    expect(
      projectSignalBins(
        runs,
        [
          { chrom: 'x', start: 0, end: 3, value: -4 },
          { chrom: 'x', start: 3, end: 4, value: NaN },
          { chrom: 'x', start: 4, end: 6, value: 0 },
          { chrom: 'other', start: 0, end: 6, value: 8 },
        ],
        'x'
      )
    ).toEqual(
      [
        [1, 2, -4],
        [4, 5, -4],
        [6, 7, 0],
        [9, 10, 0],
      ].map(([start, end, value]) => ({ chrom: 'x', start, end, value }))
    );
    expect(visibleReferenceRuns(alignmentColumnRuns(axis), 2, 4)).toEqual([]);
  });
  it('rejects an ambiguous or reversed axis', () => {
    expect(() => alignmentColumnRuns({ ...axis, bioToColumn: () => 0 })).toThrow('mapping');
  });
});

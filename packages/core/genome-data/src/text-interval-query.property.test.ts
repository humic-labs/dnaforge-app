import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AnnotationRecord } from './records';
import {
  buildTextIntervalQueryIndex,
  queryTextIntervalRegions,
  type TextIntervalQueryRegion,
} from './text-interval-query';

const CHROMS = ['chr1', 'chr2', 'chr3'] as const;

const recordArb: fc.Arbitrary<AnnotationRecord> = fc
  .record({
    chrom: fc.constantFrom(...CHROMS),
    start: fc.integer({ min: 0, max: 200 }),
    width: fc.integer({ min: 1, max: 40 }),
    id: fc.integer({ min: 0, max: 9999 }),
  })
  .map(({ chrom, start, width, id }) => ({
    chrom,
    start,
    end: start + width,
    name: `f-${id}`,
  }));

const regionArb: fc.Arbitrary<TextIntervalQueryRegion> = fc
  .record({
    refName: fc.constantFrom(...CHROMS, 'chrMissing'),
    start: fc.integer({ min: 0, max: 180 }),
    span: fc.integer({ min: 1, max: 120 }),
  })
  .map(({ refName, start, span }) => ({
    refName,
    start,
    end: start + span,
  }));

function bruteForceMatches(
  records: ReadonlyArray<AnnotationRecord>,
  region: TextIntervalQueryRegion
): AnnotationRecord[] {
  return records
    .filter(
      (record) =>
        record.chrom === region.refName && record.start < region.end && record.end > region.start
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function bruteForceMaxOverlap(records: ReadonlyArray<AnnotationRecord>): number {
  const events: Array<{ pos: number; delta: number }> = [];
  for (const r of records) {
    events.push({ pos: r.start, delta: 1 }, { pos: r.end, delta: -1 });
  }
  events.sort((a, b) => a.pos - b.pos || a.delta - b.delta);
  let active = 0;
  let peak = 0;
  for (const e of events) {
    active += e.delta;
    if (active > peak) peak = active;
  }
  return peak;
}

describe('text interval query properties', () => {
  it('matches brute-force interval overlap, mode switching, and exact bin counts across arbitrary regions and bin counts', () => {
    fc.assert(
      fc.property(
        fc.array(recordArb, { minLength: 0, maxLength: 60 }),
        fc.array(regionArb, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 37 }),
        (records, regions, maxRecords, maxOverlap, densityBinCount) => {
          const index = buildTextIntervalQueryIndex(records);
          const results = queryTextIntervalRegions(index, regions, {
            maxRecords,
            maxOverlap,
            densityBinCount,
          });
          expect(results).toHaveLength(regions.length);

          for (let i = 0; i < regions.length; i += 1) {
            const region = regions[i];
            const result = results[i];
            const expected = bruteForceMatches(records, region);
            const expectedPeak = bruteForceMaxOverlap(expected);
            const expectRecords = expected.length <= maxRecords && expectedPeak <= maxOverlap;

            expect(result.totalRecords).toBe(expected.length);
            if (expectRecords) {
              expect(result.kind).toBe('records');
              if (result.kind !== 'records') continue;
              expect(result.records.map((r) => [r.chrom, r.start, r.end])).toEqual(
                expected.map((r) => [r.chrom, r.start, r.end])
              );
            } else {
              expect(result.kind).toBe('density');
              if (result.kind !== 'density') continue;
              const span = region.end - region.start;
              expect(result.bins).toHaveLength(Math.max(1, Math.min(densityBinCount, span)));
              expect(result.bins[0].start).toBe(region.start);
              expect(result.bins[result.bins.length - 1].end).toBe(region.end);
              for (let b = 0; b < result.bins.length; b += 1) {
                const bin = result.bins[b];
                expect(bin.end).toBeGreaterThan(bin.start);
                if (b > 0) expect(bin.start).toBe(result.bins[b - 1].end);
                const oracleCount = expected.filter(
                  (record) => record.start < bin.end && record.end > bin.start
                ).length;
                expect(bin.count).toBe(oracleCount);
              }
            }
          }
        }
      )
    );
  });

  it('places every single-base interval into the exact emitted bin when binCount does not divide span', () => {
    fc.assert(
      fc.property(
        fc
          .record({
            start: fc.integer({ min: 0, max: 500 }),
            span: fc.integer({ min: 3, max: 150 }),
            requestedBins: fc.integer({ min: 2, max: 41 }),
          })
          .filter(({ span, requestedBins }) => span % Math.min(requestedBins, span) !== 0)
          .chain(({ start, span, requestedBins }) =>
            fc.record({
              start: fc.constant(start),
              span: fc.constant(span),
              binCount: fc.constant(Math.min(requestedBins, span)),
              probeOffset: fc.integer({ min: 0, max: span - 1 }),
            })
          ),
        ({ start, span, binCount, probeOffset }) => {
          const end = start + span;
          const x = start + probeOffset;
          const pair: AnnotationRecord[] = [
            { chrom: 'chr1', start: x, end: x + 1, name: 'a' },
            { chrom: 'chr1', start: x, end: x + 1, name: 'b' },
          ];
          const [result] = queryTextIntervalRegions(
            buildTextIntervalQueryIndex(pair),
            [{ refName: 'chr1', start, end }],
            { maxRecords: 1, maxOverlap: 1, densityBinCount: binCount }
          );
          expect(result.kind).toBe('density');
          if (result.kind !== 'density') return;
          expect(result.bins.map((bin) => bin.count)).toEqual(
            result.bins.map((bin) => (x >= bin.start && x < bin.end ? 2 : 0))
          );
        }
      )
    );
  });

  it('produces identical results regardless of input record ordering', () => {
    fc.assert(
      fc.property(
        fc.array(recordArb, { minLength: 1, maxLength: 40 }).chain((records) =>
          fc.record({
            records: fc.constant(records),
            shuffled: fc.shuffledSubarray(records, {
              minLength: records.length,
              maxLength: records.length,
            }),
            region: regionArb,
            maxRecords: fc.integer({ min: 1, max: 20 }),
            maxOverlap: fc.integer({ min: 1, max: 6 }),
            densityBinCount: fc.integer({ min: 1, max: 23 }),
          })
        ),
        ({ records, shuffled, region, maxRecords, maxOverlap, densityBinCount }) => {
          const opts = { maxRecords, maxOverlap, densityBinCount };
          const [a] = queryTextIntervalRegions(buildTextIntervalQueryIndex(records), [region], opts);
          const [b] = queryTextIntervalRegions(buildTextIntervalQueryIndex(shuffled), [region], opts);
          expect(b.kind).toBe(a.kind);
          expect(b.totalRecords).toBe(a.totalRecords);
          if (a.kind === 'density' && b.kind === 'density') {
            expect(b.bins).toEqual(a.bins);
          } else if (a.kind === 'records' && b.kind === 'records') {
            expect(b.records.map((r) => [r.chrom, r.start, r.end])).toEqual(
              a.records.map((r) => [r.chrom, r.start, r.end])
            );
          }
        }
      )
    );
  });
});

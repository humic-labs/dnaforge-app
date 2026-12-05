import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  bpToCodonIndex,
  codonIndexToResidue,
  codonToBpRange,
  residueToCodonIndex,
  type CdsBounds,
} from './codon-residue-mapping';

const strandArb = fc.constantFrom<1 | -1>(1, -1);

const singleExonBoundsArb: fc.Arbitrary<{ bounds: CdsBounds; cdsLen: number }> = fc
  .record({
    cdsStart: fc.integer({ min: 0, max: 50_000 }),
    cdsLen: fc.integer({ min: 3, max: 300 }),
    strand: strandArb,
  })
  .map(({ cdsStart, cdsLen, strand }) => ({
    bounds: { cdsStart, cdsEnd: cdsStart + cdsLen - 1, strand },
    cdsLen,
  }));

const splicedBoundsArb: fc.Arbitrary<{
  bounds: CdsBounds;
  segments: Array<{ start: number; end: number }>;
  totalLen: number;
  introns: Array<{ start: number; end: number }>;
}> = fc
  .record({
    origin: fc.integer({ min: 0, max: 20_000 }),
    exonLens: fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 2, maxLength: 6 }),
    intronGaps: fc.array(fc.integer({ min: 1, max: 60 }), { minLength: 5, maxLength: 5 }),
    strand: strandArb,
  })
  .filter(({ exonLens }) => exonLens.reduce((sum, len) => sum + len, 0) >= 3)
  .map(({ origin, exonLens, intronGaps, strand }) => {
    const segments: Array<{ start: number; end: number }> = [];
    const introns: Array<{ start: number; end: number }> = [];
    let cursor = origin;
    for (let i = 0; i < exonLens.length; i++) {
      const start = cursor;
      const end = cursor + exonLens[i] - 1;
      segments.push({ start, end });
      cursor = end + 1;
      if (i < exonLens.length - 1) {
        const gap = intronGaps[i];
        introns.push({ start: cursor, end: cursor + gap - 1 });
        cursor += gap;
      }
    }
    const totalLen = exonLens.reduce((sum, len) => sum + len, 0);
    return {
      bounds: {
        cdsStart: segments[0].start,
        cdsEnd: segments[segments.length - 1].end,
        strand,
        segments,
      },
      segments,
      totalLen,
      introns,
    };
  });

describe('codon-residue-mapping properties', () => {
  it('maintains single-exon codonToBpRange <-> bpToCodonIndex bijection on forward and reverse strands', () => {
    fc.assert(
      fc.property(singleExonBoundsArb, ({ bounds, cdsLen }) => {
        const codonCount = Math.floor(cdsLen / 3);
        for (let k = 0; k < codonCount; k++) {
          const range = codonToBpRange(k, bounds);
          expect(range).not.toBeNull();
          expect(range!.end - range!.start).toBe(2);
          expect(range!.start).toBeGreaterThanOrEqual(bounds.cdsStart);
          expect(range!.end).toBeLessThanOrEqual(bounds.cdsEnd);

          for (let bp = range!.start; bp <= range!.end; bp++) {
            expect(bpToCodonIndex(bp, bounds)).toBe(k);
          }

          if (k > 0) {
            const prev = codonToBpRange(k - 1, bounds)!;
            if (bounds.strand === 1) {
              expect(range!.start).toBe(prev.end + 1);
            } else {
              expect(range!.end).toBe(prev.start - 1);
            }
          }
        }

        expect(codonToBpRange(-1, bounds)).toBeNull();
        expect(codonToBpRange(codonCount, bounds)).toBeNull();
        expect(codonToBpRange(codonCount + 5, bounds)).toBeNull();
        expect(bpToCodonIndex(bounds.cdsStart - 1, bounds)).toBeNull();
        expect(bpToCodonIndex(bounds.cdsEnd + 1, bounds)).toBeNull();
      }),
      { numRuns: 120 }
    );
  });

  it('maintains multi-exon spliced CDS bijection and returns null in introns and out-of-bounds', () => {
    fc.assert(
      fc.property(splicedBoundsArb, ({ bounds, segments, totalLen, introns }) => {
        const codonCount = Math.floor(totalLen / 3);
        const exonicPositions = new Set<number>();
        for (const seg of segments) {
          for (let bp = seg.start; bp <= seg.end; bp++) {
            exonicPositions.add(bp);
          }
        }

        const coveredExonicBps = new Set<number>();
        for (let k = 0; k < codonCount; k++) {
          const range = codonToBpRange(k, bounds);
          expect(range).not.toBeNull();
          expect(range!.start).toBeLessThanOrEqual(range!.end);
          expect(range!.start).toBeGreaterThanOrEqual(bounds.cdsStart);
          expect(range!.end).toBeLessThanOrEqual(bounds.cdsEnd);
          expect(bpToCodonIndex(range!.start, bounds)).toBe(k);
          expect(bpToCodonIndex(range!.end, bounds)).toBe(k);

          let exonicInCodon = 0;
          for (let bp = range!.start; bp <= range!.end; bp++) {
            if (exonicPositions.has(bp)) {
              expect(bpToCodonIndex(bp, bounds)).toBe(k);
              expect(coveredExonicBps.has(bp)).toBe(false);
              coveredExonicBps.add(bp);
              exonicInCodon += 1;
            } else {
              expect(bpToCodonIndex(bp, bounds)).toBeNull();
            }
          }
          expect(exonicInCodon).toBe(3);
        }

        expect(coveredExonicBps.size).toBe(codonCount * 3);
        expect(codonToBpRange(-1, bounds)).toBeNull();
        expect(codonToBpRange(codonCount, bounds)).toBeNull();
        expect(bpToCodonIndex(bounds.cdsStart - 1, bounds)).toBeNull();
        expect(bpToCodonIndex(bounds.cdsEnd + 1, bounds)).toBeNull();

        for (const intron of introns) {
          expect(bpToCodonIndex(intron.start, bounds)).toBeNull();
          expect(bpToCodonIndex(intron.end, bounds)).toBeNull();
          const mid = Math.floor((intron.start + intron.end) / 2);
          expect(bpToCodonIndex(mid, bounds)).toBeNull();
        }
      }),
      { numRuns: 120 }
    );
  });

  it('maintains residueToCodonIndex <-> codonIndexToResidue bijection and rejects invalid residues', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.string({ minLength: 1, maxLength: 4 }),
        (codonIndex, chain) => {
          const residue = codonIndexToResidue(codonIndex, chain);
          expect(residue.chain).toBe(chain);
          expect(residue.position).toBe(codonIndex + 1);
          expect(residueToCodonIndex(residue)).toBe(codonIndex);
        }
      ),
      { numRuns: 120 }
    );

    fc.assert(
      fc.property(
        fc.integer({ min: -10_000, max: 0 }),
        fc.string({ minLength: 1, maxLength: 4 }),
        (nonPositivePos, chain) => {
          expect(residueToCodonIndex({ chain, position: nonPositivePos })).toBeNull();
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.string({ minLength: 1, maxLength: 4 }),
        fc.string({ minLength: 1, maxLength: 5 }),
        (position, chain, compId) => {
          expect(residueToCodonIndex({ chain, position, compId })).toBeNull();
        }
      ),
      { numRuns: 80 }
    );
  });
});

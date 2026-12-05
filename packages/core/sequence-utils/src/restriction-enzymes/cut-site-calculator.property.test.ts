import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  countCutSites,
  cutSiteRecognitionSelection,
  filterCutSitesByCutterType,
  findAllCutSites,
  findCutSites,
  getActiveEnzymeData,
  groupCutSitesByEnzyme,
  isInRecognitionSite,
  isPalindrome,
  reverseComplement,
  sortCutSitesByPosition,
} from './cut-site-calculator';
import type { CutSite, CutterFilter, RestrictionEnzyme } from './types';

const mod = (value: number, n: number) => ((value % n) + n) % n;

function makeEnzyme(
  partial: Partial<RestrictionEnzyme> & { name: string; recognition_sequence: string }
): RestrictionEnzyme {
  return {
    name: partial.name,
    recognition_sequence: partial.recognition_sequence,
    recognition_sequence_length:
      partial.recognition_sequence_length ?? partial.recognition_sequence.length,
    cut_position_top: partial.cut_position_top ?? 1,
    cut_position_bottom: partial.cut_position_bottom ?? partial.recognition_sequence.length - 1,
    overhang_type: null,
    overhang_length: null,
    enzyme_type: partial.enzyme_type ?? 'Type_II',
    prototype: null,
    source_organism: null,
    methylation_site: null,
    methylation_sensitivity: null,
    optimal_temperature: null,
    heat_inactivation: null,
    suppliers: [],
    rebase_id: null,
    isoschizomers: [],
    neoschizomers: [],
  };
}

const PALINDROMIC_ENZYMES: readonly RestrictionEnzyme[] = [
  makeEnzyme({ name: 'EcoRI', recognition_sequence: 'GAATTC', cut_position_top: 1, cut_position_bottom: 5 }),
  makeEnzyme({ name: 'BamHI', recognition_sequence: 'GGATCC', cut_position_top: 1, cut_position_bottom: 5 }),
  makeEnzyme({ name: 'SmaI', recognition_sequence: 'CCCGGG', cut_position_top: 3, cut_position_bottom: 3 }),
  makeEnzyme({ name: 'ApeKI', recognition_sequence: 'GCWGC', cut_position_top: 1, cut_position_bottom: 4 }),
];

const ASYMMETRIC_ENZYMES: readonly RestrictionEnzyme[] = [
  makeEnzyme({
    name: 'BsaI',
    recognition_sequence: 'GGTCTC',
    cut_position_top: 7,
    cut_position_bottom: 11,
    enzyme_type: 'Type_IIS',
  }),
  makeEnzyme({
    name: 'BbsI',
    recognition_sequence: 'GAAGAC',
    cut_position_top: 8,
    cut_position_bottom: 12,
    enzyme_type: 'Type_IIS',
  }),
  makeEnzyme({
    name: 'HphI',
    recognition_sequence: 'GGTGA',
    cut_position_top: 13,
    cut_position_bottom: 12,
    enzyme_type: 'Type_IIS',
  }),
  makeEnzyme({
    name: 'MboII',
    recognition_sequence: 'GAAGA',
    cut_position_top: 13,
    cut_position_bottom: 12,
    enzyme_type: 'Type_IIS',
  }),
  makeEnzyme({
    name: 'AsymInternal',
    recognition_sequence: 'GACGTC'.slice(0, 5),
    cut_position_top: 1,
    cut_position_bottom: 3,
  }),
];

const ALL_ENZYMES: readonly RestrictionEnzyme[] = [...PALINDROMIC_ENZYMES, ...ASYMMETRIC_ENZYMES];

const enzymeArb = fc.constantFrom(...ALL_ENZYMES);
const palindromicEnzymeArb = fc.constantFrom(...PALINDROMIC_ENZYMES);
const asymmetricEnzymeArb = fc.constantFrom(...ASYMMETRIC_ENZYMES);

const dnaArb = (minLength: number, maxLength: number) =>
  fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T'), { minLength, maxLength });

function rotateSequence(sequence: string, shift: number): string {
  const n = sequence.length;
  if (n === 0) return sequence;
  const k = mod(shift, n);
  return sequence.slice(n - k) + sequence.slice(0, n - k);
}

function siteSignature(site: CutSite): string {
  return `${site.strand}:${site.recognitionStart}:${site.recognitionEnd}:${site.cutPositionTop}:${site.cutPositionBottom}`;
}

function concreteMatch(motif: string): string {
  const pick: Record<string, string> = {
    A: 'A',
    C: 'C',
    G: 'G',
    T: 'T',
    W: 'A',
    S: 'C',
    R: 'A',
    Y: 'C',
    K: 'G',
    M: 'A',
    N: 'A',
  };
  return [...motif].map((c) => pick[c] ?? c).join('');
}

function buildSeededSequence(
  flanks: string[],
  enzyme: RestrictionEnzyme,
  useReverse: boolean
): string {
  const motif = concreteMatch(enzyme.recognition_sequence);
  const inserted = useReverse ? reverseComplement(motif) : motif;
  return flanks.join(inserted);
}

function circularSitePositions(start: number, recLen: number, seqLen: number): Set<number> {
  const covered = new Set<number>();
  for (let offset = 0; offset < recLen; offset += 1) {
    covered.add(mod(start + offset, seqLen));
  }
  return covered;
}

describe('cut-site-calculator properties', () => {
  it('is rotation-invariant on circular sequences for all enzymes', () => {
    fc.assert(
      fc.property(
        enzymeArb,
        fc.array(dnaArb(0, 12), { minLength: 2, maxLength: 5 }),
        fc.boolean(),
        fc.integer({ min: 0, max: 200 }),
        (enzyme, flanks, useReverse, rawShift) => {
          const seq = buildSeededSequence(flanks, enzyme, useReverse);
          fc.pre(seq.length >= enzyme.recognition_sequence_length);
          const shift = mod(rawShift, seq.length);
          const rotated = rotateSequence(seq, shift);

          const original = findCutSites(seq, enzyme, { circular: true });
          const shifted = findCutSites(rotated, enzyme, { circular: true });

          const expected = original
            .map((site) =>
              siteSignature({
                ...site,
                recognitionStart: mod(site.recognitionStart + shift, seq.length),
                recognitionEnd: mod(site.recognitionEnd + shift, seq.length),
                cutPositionTop: mod(site.cutPositionTop + shift, seq.length),
                cutPositionBottom: mod(site.cutPositionBottom + shift, seq.length),
              })
            )
            .sort();
          const actual = shifted.map(siteSignature).sort();
          expect(actual).toEqual(expected);
          expect(countCutSites(rotated, enzyme, { circular: true })).toBe(shifted.length);
        }
      )
    );
  });

  it('satisfies strand duality under reverseComplement for non-palindromic enzymes', () => {
    fc.assert(
      fc.property(
        asymmetricEnzymeArb,
        fc.array(dnaArb(0, 14), { minLength: 2, maxLength: 4 }),
        fc.boolean(),
        (enzyme, flanks, circular) => {
          const seq = buildSeededSequence(flanks, enzyme, false);
          fc.pre(seq.length >= enzyme.recognition_sequence_length);
          expect(isPalindrome(enzyme.recognition_sequence)).toBe(false);
          const rc = reverseComplement(seq);
          const len = seq.length;
          const norm = (v: number) => (circular ? mod(v, len) : v);

          const origSites = findCutSites(seq, enzyme, { circular });
          const rcSites = findCutSites(rc, enzyme, { circular });

          const mirrored = origSites
            .map((site) => {
              const rawStart = site.recognitionStart;
              const rawEnd = rawStart + enzyme.recognition_sequence_length;
              const newStart = norm(len - rawEnd);
              const newEnd = norm(len - rawStart);
              const cutTop = circular
                ? norm(len - (site.cutPositionBottomUnwrapped ?? site.cutPositionBottom))
                : len - site.cutPositionBottom;
              const cutBottom = circular
                ? norm(len - (site.cutPositionTopUnwrapped ?? site.cutPositionTop))
                : len - site.cutPositionTop;
              return `${site.strand === 'forward' ? 'reverse' : 'forward'}:${newStart}:${newEnd}:${cutTop}:${cutBottom}`;
            })
            .sort();

          expect(rcSites.map(siteSignature).sort()).toEqual(mirrored);
        }
      )
    );
  });

  it('deduplicates palindromic enzymes to forward strand only and matches countCutSites', () => {
    fc.assert(
      fc.property(
        palindromicEnzymeArb,
        fc.array(dnaArb(0, 12), { minLength: 2, maxLength: 5 }),
        fc.boolean(),
        (enzyme, flanks, circular) => {
          const seq = buildSeededSequence(flanks, enzyme, false);
          expect(isPalindrome(enzyme.recognition_sequence)).toBe(true);
          const sites = findCutSites(seq, enzyme, { circular });
          expect(sites.every((site) => site.strand === 'forward')).toBe(true);
          const uniqueStarts = new Set(sites.map((site) => site.recognitionStart));
          expect(uniqueStarts.size).toBe(sites.length);
          expect(countCutSites(seq, enzyme, { circular })).toBe(sites.length);
        }
      )
    );
  });

  it('matches brute-force covered bases in isInRecognitionSite across wrapped, flush-origin, full-sequence, and negative positions', () => {
    fc.assert(
      fc.property(
        enzymeArb,
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 0, max: 60 }),
        fc.boolean(),
        fc.boolean(),
        (enzyme, padLen, rawShift, circular, useReverse) => {
          const motif = concreteMatch(enzyme.recognition_sequence);
          const inserted = useReverse ? reverseComplement(motif) : motif;
          const base = inserted + 'A'.repeat(padLen);
          const shift = mod(rawShift, base.length);
          const seq = rotateSequence(base, shift);
          const sites = findCutSites(seq, enzyme, { circular });

          for (const neg of [-10, -1]) {
            expect(isInRecognitionSite(neg, sites)).toBeNull();
          }

          const coveredUnion = new Set<number>();
          for (const site of sites) {
            const siteCovered = circularSitePositions(
              site.recognitionStart,
              enzyme.recognition_sequence_length,
              seq.length
            );
            for (const pos of siteCovered) coveredUnion.add(pos);

            if (!(site.recognitionStart > 0 && site.recognitionStart === site.recognitionEnd)) {
              const sel = cutSiteRecognitionSelection(site, seq.length);
              const selCovered = new Set<number>();
              if (sel.wraps) {
                for (let p = sel.start; p < seq.length; p += 1) selCovered.add(p);
                for (let p = 0; p <= sel.end; p += 1) selCovered.add(p);
              } else {
                for (let p = sel.start; p <= sel.end; p += 1) selCovered.add(p);
              }
              expect(selCovered).toEqual(siteCovered);
            }
          }

          for (let pos = 0; pos < seq.length; pos += 1) {
            const hit = isInRecognitionSite(pos, sites);
            expect(hit !== null).toBe(coveredUnion.has(pos));
          }
        }
      )
    );
  });

  it('matches linear and circular scans on non-wrapping interior regions and honors maxHits and grouping', () => {
    fc.assert(
      fc.property(
        enzymeArb,
        dnaArb(0, 40),
        fc.integer({ min: 0, max: 5 }),
        (enzyme, core, maxHits) => {
          const pad = 'T'.repeat(20);
          const seq = pad + core + pad;
          const linear = findCutSites(seq, enzyme, { circular: false });
          const circular = findCutSites(seq, enzyme, { circular: true });

          const interiorCircular = circular.filter(
            (site) =>
              site.recognitionStart >= 15 &&
              site.recognitionStart + enzyme.recognition_sequence_length <= seq.length - 15
          );
          const interiorLinear = linear.filter(
            (site) =>
              site.recognitionStart >= 15 &&
              site.recognitionStart + enzyme.recognition_sequence_length <= seq.length - 15
          );
          expect(interiorCircular.map(siteSignature).sort()).toEqual(
            interiorLinear.map(siteSignature).sort()
          );

          const capped = findCutSites(seq, enzyme, { circular: true, maxHits });
          expect(capped.length).toBe(Math.min(circular.length, maxHits));
          expect(countCutSites(seq, enzyme, { circular: true, maxHits })).toBe(capped.length);

          const activeData = getActiveEnzymeData(seq, enzyme, { circular: true });
          expect(activeData.cutCount).toBe(circular.length);
          expect(activeData.cutSites).toEqual(circular);

          const sorted = sortCutSitesByPosition(circular);
          for (let i = 1; i < sorted.length; i += 1) {
            expect(sorted[i].cutPositionTop).toBeGreaterThanOrEqual(sorted[i - 1].cutPositionTop);
          }

          const all = findAllCutSites(seq, [enzyme, PALINDROMIC_ENZYMES[0]], { circular: true });
          const grouped = groupCutSitesByEnzyme(all);
          let groupedTotal = 0;
          for (const [name, list] of grouped) {
            expect(list.every((s) => s.enzyme.name === name)).toBe(true);
            groupedTotal += list.length;
          }
          expect(groupedTotal).toBe(all.length);
        }
      )
    );
  });

  it('filters cut sites strictly by cutter cardinality and active set across all filter modes', () => {
    const enzymeNames = ['A', 'B', 'C', 'D', 'E'] as const;
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.constantFrom(...enzymeNames),
            pos: fc.integer({ min: 0, max: 500 }),
          }),
          { minLength: 0, maxLength: 15 }
        ),
        fc.subarray([...enzymeNames]),
        fc.constantFrom<CutterFilter>('single', 'double', 'single-double', 'both', 'none'),
        (entries, activeNames, filter) => {
          const sites: CutSite[] = entries.map(({ name, pos }) => ({
            enzyme: makeEnzyme({ name, recognition_sequence: 'GAATTC' }),
            cutPositionTop: pos,
            cutPositionBottom: pos + 4,
            recognitionStart: pos,
            recognitionEnd: pos + 6,
            strand: 'forward',
          }));
          const active = new Set<string>(activeNames);
          const filtered = filterCutSitesByCutterType(sites, filter, active);
          const counts = new Map<string, number>();
          for (const s of sites) counts.set(s.enzyme.name, (counts.get(s.enzyme.name) ?? 0) + 1);
          const expected = sites.filter((s) => {
            const c = counts.get(s.enzyme.name) ?? 0;
            if (filter === 'both') return true;
            if (filter === 'none') return active.has(s.enzyme.name);
            if (filter === 'single') return c === 1;
            if (filter === 'double') return c === 2;
            return c === 1 || c === 2;
          });
          expect(filtered).toHaveLength(expected.length);
          expect(filtered.map(siteSignature).sort()).toEqual(expected.map(siteSignature).sort());
        }
      )
    );
  });
});

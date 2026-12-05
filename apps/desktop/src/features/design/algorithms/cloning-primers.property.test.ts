import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  ENZYME_SPECS,
  GOLDEN_GATE_ENZYME_NAMES,
  getComposedSequence,
  type DesignRegion,
  type DesignSpacer,
  type GoldenGateAssemblySchema,
  type GoldenGateEnzyme,
  type SequenceDesign,
} from '../types';
import { computeHomologyRegions, reverseComplement } from './draft-assembly';
import { computePrimers, recomputePrimers } from './gibson-primers';
import {
  buildGoldenGateOverhang,
  computeGoldenGateJunctions,
  computeGoldenGatePrimers,
  sizePbsLengthForTm,
} from './golden-gate';
import {
  checkDuplicateOverhangs,
  checkInternalSitesInPcrRegions,
  validateAssembly,
  validateGoldenGateAssembly,
} from '../validation/golden-gate-overhangs';
import {
  classifyGoldenGateCandidate,
  deriveGoldenGateSlotEnds,
  validateGoldenGateSchema,
} from '../golden-gate-schema';
import { computeDraftAssembly } from './draft-assembly';
import {
  localTmForModel,
  localTmOptions,
  localTmRangeForModel,
  MIN_LOCAL_TM_LEN,
} from './local-tm';
import {
  DEFAULT_TM_CONDITIONS,
  DEFAULT_TM_MODEL,
  OWCZARZY_TM_MODEL,
} from './tm-model';
import {
  bundledMocloKitDefinitions,
  mocloAssemblySchemaOptions,
  parseMocloKitDefinition,
  schemaForMocloStage,
} from '../moclo-kit-definition';
import { parsePrimerFile } from '../../primers/primer-import-parser';
import { isPalindrome } from '../validation-constants';

const dnaArb = (minLength: number, maxLength: number) =>
  fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T'), { minLength, maxLength });

const topologyArb = fc.constantFrom<'linear' | 'circular'>('linear', 'circular');
const enzymeArb = fc.constantFrom<GoldenGateEnzyme>(...GOLDEN_GATE_ENZYME_NAMES);

function makePcrRegion(index: number, sequence: string): DesignRegion {
  return {
    id: `region-${index}`,
    sourceSequenceId: `src-${index}`,
    sourceSequenceName: `Part ${index + 1}`,
    sourceStart: 0,
    sourceEnd: sequence.length,
    sequence,
    annotations: [],
    sourceType: 'pcr',
  };
}

function makeRdRegion(
  index: number,
  sequence: string,
  upstream: string,
  downstream: string,
  enzyme: GoldenGateEnzyme
): DesignRegion {
  return {
    id: `rd-${index}`,
    sourceSequenceId: `src-rd-${index}`,
    sourceSequenceName: `RD ${index + 1}`,
    sourceStart: 0,
    sourceEnd: sequence.length,
    sequence,
    annotations: [],
    sourceType: 'rd',
    ggType: 'insert',
    rdSourceEnzyme: enzyme,
    rdOverhangs: { upstream, downstream },
  };
}

function makeDesign(
  regions: DesignRegion[],
  topology: 'linear' | 'circular',
  assemblyMethod: 'gibson' | 'goldengate',
  spacers: DesignSpacer[] = [],
  enzyme: GoldenGateEnzyme = 'BsaI'
): SequenceDesign {
  const now = new Date(0);
  return {
    id: 'design-pbt',
    name: 'Design PBT',
    topology,
    regions,
    spacers,
    version: 1,
    assemblyState: 'drafting',
    validationErrors: [],
    proposedPlans: [],
    assemblyMethod,
    defaultHomologyLength: 25,
    homologyRegions: [],
    goldenGateConfig: { enzyme },
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe('gibson-primers properties', () => {
  it('produces valid annealing primer pairs, exact sequence composition, and idempotent recomputation', () => {
    fc.assert(
      fc.property(
        fc.array(dnaArb(45, 90), { minLength: 2, maxLength: 4 }),
        topologyArb,
        fc.array(dnaArb(0, 10), { minLength: 4, maxLength: 4 }),
        fc.option(fc.integer({ min: 52, max: 66 }), { nil: undefined }),
        (seqs, topology, spacerSeqs, targetTm) => {
          const regions = seqs.map((seq, i) => makePcrRegion(i, seq));
          const maxSpacers = topology === 'circular' ? regions.length : regions.length - 1;
          const spacers: DesignSpacer[] = [];
          for (let j = 0; j < maxSpacers; j++) {
            if (spacerSeqs[j].length > 0) {
              spacers.push({ id: `sp-${j}`, junctionIndex: j, sequence: spacerSeqs[j] });
            }
          }

          const homologyRegions = computeHomologyRegions(regions, topology, 25, spacers);
          const pairs = computePrimers(regions, homologyRegions, topology, spacers, undefined, targetTm);
          const recomputed = recomputePrimers(
            regions,
            homologyRegions,
            topology,
            spacers,
            undefined,
            targetTm
          );

          expect(pairs.length).toBe(regions.length);
          expect(recomputed.length).toBe(pairs.length);

          pairs.forEach((pair, i) => {
            const region = regions[i];
            expect(pair.fragmentIndex).toBe(i);

            expect(pair.forward.sequence).toBe(
              pair.forward.overhang.sequence + pair.forward.pbs.sequence
            );
            expect(region.sequence.startsWith(pair.forward.pbs.sequence)).toBe(true);
            expect(Number.isFinite(pair.forward.tm)).toBe(true);

            expect(pair.reverse.sequence).toBe(
              pair.reverse.overhang.sequence + pair.reverse.pbs.sequence
            );
            expect(region.sequence.endsWith(reverseComplement(pair.reverse.pbs.sequence))).toBe(true);
            expect(Number.isFinite(pair.reverse.tm)).toBe(true);

            expect(recomputed[i].forward.sequence).toBe(pair.forward.sequence);
            expect(recomputed[i].reverse.sequence).toBe(pair.reverse.sequence);
            expect(recomputed[i].forward.pbs).toEqual(pair.forward.pbs);
            expect(recomputed[i].reverse.pbs).toEqual(pair.reverse.pbs);
            expect(recomputed[i].forward.tm).toBe(pair.forward.tm);
            expect(recomputed[i].reverse.tm).toBe(pair.reverse.tm);
          });
        }
      ),
      { numRuns: 70 }
    );
  });
});

describe('golden-gate and overhang validation properties', () => {
  it('bounds sizePbsLengthForTm within [minLength, maxLength] and available template span', () => {
    fc.assert(
      fc.property(
        dnaArb(40, 100),
        fc.constantFrom<'forward' | 'reverse'>('forward', 'reverse'),
        fc.integer({ min: 10, max: 20 }),
        fc.integer({ min: 20, max: 45 }),
        fc.integer({ min: 48, max: 72 }),
        (template, direction, minLength, maxLength, targetTm) => {
          const anchor = direction === 'forward' ? 5 : template.length - 5;
          const available = direction === 'forward' ? template.length - anchor : anchor;
          const len = sizePbsLengthForTm({
            template,
            anchor,
            direction,
            regionStart: 0,
            regionEnd: template.length,
            cognateSeq: '',
            targetTm,
            minLength,
            maxLength,
          });
          const upper = Math.min(maxLength, available);
          const lower = Math.min(minLength, upper);
          expect(len).toBeGreaterThanOrEqual(lower);
          expect(len).toBeLessThanOrEqual(upper);
        }
      ),
      { numRuns: 100 }
    );

    expect(
      sizePbsLengthForTm({
        template: 'ACGTACGTACGT',
        anchor: 12,
        direction: 'forward',
        regionStart: 0,
        regionEnd: 12,
        cognateSeq: '',
        targetTm: 60,
      })
    ).toBe(0);
  });

  it('embeds enzyme recognition site, spacer, and exact overhang in buildGoldenGateOverhang', () => {
    fc.assert(
      fc.property(enzymeArb, dnaArb(3, 4), dnaArb(0, 8), (enzyme, overhang, literalExtra) => {
        const spec = ENZYME_SPECS[enzyme];
        const built = buildGoldenGateOverhang(overhang, literalExtra, enzyme);
        expect(built.enzymeSite).toBe(spec.site);
        expect(built.spacer).toBe(spec.spacer);
        expect(built.padding5prime).toBe(spec.padding5prime);
        expect(built.overhang).toBe(overhang);
        expect(built.fullSequence).toBe(
          spec.padding5prime + spec.site + spec.spacer + overhang + literalExtra
        );
      }),
      { numRuns: 80 }
    );
  });

  it('computes N circular / N-1 linear Golden Gate junctions with exact overhang length and valid primer composition', () => {
    fc.assert(
      fc.property(
        fc.array(dnaArb(40, 80), { minLength: 2, maxLength: 4 }),
        topologyArb,
        enzymeArb,
        (seqs, topology, enzyme) => {
          const regions = seqs.map((seq, i) => makePcrRegion(i, seq));
          const junctions = computeGoldenGateJunctions(regions, topology, [], enzyme);
          const expectedCount = topology === 'circular' ? regions.length : regions.length - 1;
          const expectedOhLen = ENZYME_SPECS[enzyme].overhangLength;

          expect(junctions.length).toBe(expectedCount);
          const seen = new Set<string>();
          for (const jxn of junctions) {
            expect(jxn.overhang.length).toBe(expectedOhLen);
            if (seen.has(jxn.overhang) || isPalindrome(jxn.overhang)) {
              expect(jxn.isValid).toBe(false);
            }
            seen.add(jxn.overhang);
          }

          const primers = computeGoldenGatePrimers(regions, junctions, topology, enzyme, [], 60);
          expect(primers.length).toBe(regions.length);
          const composed = getComposedSequence(regions);
          for (const pair of primers) {
            expect(pair.forward.sequence).toBe(
              (pair.forward.goldenGateOverhang?.fullSequence ?? '') + pair.forward.pbs.sequence
            );
            expect(pair.reverse.sequence).toBe(
              (pair.reverse.goldenGateOverhang?.fullSequence ?? '') + pair.reverse.pbs.sequence
            );
            expect(pair.forward.pbs.sequence).toBe(
              composed.slice(pair.forward.pbs.start, pair.forward.pbs.end)
            );
            expect(pair.reverse.pbs.sequence).toBe(
              reverseComplement(composed.slice(pair.reverse.pbs.start, pair.reverse.pbs.end))
            );
            expect(Number.isFinite(pair.forward.tm)).toBe(true);
            expect(Number.isFinite(pair.reverse.tm)).toBe(true);
          }
        }
      ),
      { numRuns: 70 }
    );
  });

  it('detects duplicate, self-ligation, mismatch, and internal recognition site conflicts accurately', () => {
    const nonPalindromicOhArb = dnaArb(4, 4).filter((oh) => !isPalindrome(oh));

    fc.assert(
      fc.property(nonPalindromicOhArb, nonPalindromicOhArb, (up, down) => {
        const selfConflicts = checkDuplicateOverhangs(
          { index: 0, upstream: { sequence: up }, downstream: { sequence: up } },
          new Set()
        );
        expect(selfConflicts.some((c) => c.type === 'self-ligation')).toBe(true);

        const dupConflicts = checkDuplicateOverhangs(
          { index: 1, upstream: { sequence: up }, downstream: { sequence: down } },
          new Set([up])
        );
        expect(dupConflicts.some((c) => c.type === 'duplicate' && c.overhang === up)).toBe(true);
      }),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        fc.uniqueArray(nonPalindromicOhArb, { minLength: 4, maxLength: 4 }),
        fc.boolean(),
        (ohs, isCircular) => {
          const [a, b, c, d] = ohs;
          const validRegions = [
            makeRdRegion(0, 'A'.repeat(30), a, b, 'BsaI'),
            makeRdRegion(1, 'C'.repeat(30), b, c, 'BsaI'),
            makeRdRegion(2, 'G'.repeat(30), c, isCircular ? a : d, 'BsaI'),
          ];
          const okResult = validateAssembly(validRegions, isCircular);
          expect(okResult.isValid).toBe(true);

          const brokenRegions = [
            makeRdRegion(0, 'A'.repeat(30), a, b, 'BsaI'),
            makeRdRegion(1, 'C'.repeat(30), c, d, 'BsaI'),
          ];
          const badResult = validateAssembly(brokenRegions, false);
          expect(badResult.isValid).toBe(false);
          expect(badResult.conflicts.some((conf) => conf.type === 'mismatch')).toBe(true);
        }
      ),
      { numRuns: 60 }
    );

    fc.assert(
      fc.property(
        enzymeArb,
        fc.boolean(),
        dnaArb(12, 24),
        dnaArb(12, 24),
        (enzyme, useReverse, leftFlank, rightFlank) => {
          const site = ENZYME_SPECS[enzyme].site;
          const inserted = useReverse ? reverseComplement(site) : site;
          const seq = `${leftFlank}${inserted}${rightFlank}`;
          const region = makePcrRegion(0, seq);
          const conflicts = checkInternalSitesInPcrRegions([region], enzyme);
          expect(conflicts.length).toBe(1);
          expect(conflicts[0].type).toBe('internal-site');
          expect(conflicts[0].internalSites!.length).toBeGreaterThanOrEqual(1);
          expect(
            conflicts[0].internalSites!.some(
              (hit) => hit.start === leftFlank.length && hit.end === leftFlank.length + site.length
            )
          ).toBe(true);

          const ggResult = validateGoldenGateAssembly([region], false, enzyme);
          expect(ggResult.isValid).toBe(false);
        }
      ),
      { numRuns: 80 }
    );
  });
});

describe('golden-gate-schema properties', () => {
  it('validates generated schemas, derives slot ends consistently, and classifies PCR vs RD candidates', () => {
    fc.assert(
      fc.property(
        enzymeArb,
        topologyArb,
        fc.integer({ min: 2, max: 5 }),
        fc.array(dnaArb(4, 4), { minLength: 5, maxLength: 5 }),
        (enzyme, topology, slotCount, rawOhs) => {
          const ohLen = ENZYME_SPECS[enzyme].overhangLength;
          const slots = Array.from({ length: slotCount }, (_, idx) => ({
            id: `slot-${idx}`,
            label: `Slot ${idx + 1}`,
            outgoingOverhang:
              topology === 'linear' && idx === slotCount - 1
                ? null
                : rawOhs[idx].slice(0, ohLen),
            preferredRoles: idx === 0 ? [{ id: 'role-prom', label: 'Promoter' }] : [],
          }));
          const schema: GoldenGateAssemblySchema = {
            id: 'schema-1',
            name: 'Generated Schema',
            revision: 1,
            origin: { type: 'custom' },
            enzyme,
            slots,
          };

          expect(validateGoldenGateSchema(schema, topology)).toEqual({ ok: true });

          for (let i = 0; i < slotCount; i++) {
            const ends = deriveGoldenGateSlotEnds(schema, i, topology);
            const expectedIncoming =
              i > 0
                ? slots[i - 1].outgoingOverhang
                : topology === 'circular'
                  ? slots[slotCount - 1].outgoingOverhang
                  : null;
            expect(ends).toEqual({
              incomingOverhang: expectedIncoming,
              outgoingOverhang: slots[i].outgoingOverhang,
            });

            const pcrClass = classifyGoldenGateCandidate(schema, i, topology, {
              id: 'cand-pcr',
              name: 'PCR Part',
              route: 'pcr',
              upstreamOverhang: null,
              downstreamOverhang: null,
              roleEvidence: [],
              kit: null,
            });
            expect(pcrClass.physical).toEqual({
              type: 'pcr-adaptable',
              requiredUpstreamOverhang: ends.incomingOverhang,
              requiredDownstreamOverhang: ends.outgoingOverhang,
            });

            const exactRd = classifyGoldenGateCandidate(schema, i, topology, {
              id: 'cand-rd',
              name: 'RD Part',
              route: 'restriction-digest',
              upstreamOverhang: ends.incomingOverhang?.toLowerCase() ?? null,
              downstreamOverhang: ends.outgoingOverhang?.toLowerCase() ?? null,
              roleEvidence: [],
              kit: null,
            });
            expect(exactRd.physical).toEqual({ type: 'exact' });
          }

          expect(() => deriveGoldenGateSlotEnds(schema, slotCount, topology)).toThrow(RangeError);

          const badSchema: GoldenGateAssemblySchema = {
            ...schema,
            revision: 0,
            slots: [
              ...slots,
              {
                id: 'slot-0',
                label: '',
                outgoingOverhang: 'ZZZZZ',
                preferredRoles: [],
              },
            ],
          };
          const badValidation = validateGoldenGateSchema(badSchema, topology);
          expect(badValidation.ok).toBe(false);
          if (!badValidation.ok) {
            const codes = new Set(badValidation.issues.map((issue) => issue.code));
            expect(codes.has('revision-invalid')).toBe(true);
            expect(codes.has('duplicate-slot-id')).toBe(true);
            expect(codes.has('overhang-length')).toBe(true);
            expect(codes.has('overhang-alphabet')).toBe(true);
          }
        }
      ),
      { numRuns: 70 }
    );
  });
});

describe('draft-assembly and local-tm properties', () => {
  it('computeDraftAssembly preserves composed product length and primer/junction cardinalities', () => {
    fc.assert(
      fc.property(
        fc.array(dnaArb(45, 80), { minLength: 2, maxLength: 4 }),
        topologyArb,
        fc.constantFrom<'gibson' | 'goldengate'>('gibson', 'goldengate'),
        enzymeArb,
        fc.array(dnaArb(0, 8), { minLength: 4, maxLength: 4 }),
        (seqs, topology, method, enzyme, spacerSeqs) => {
          const regions = seqs.map((seq, i) => makePcrRegion(i, seq));
          const maxSpacers = topology === 'circular' ? regions.length : regions.length - 1;
          const spacers: DesignSpacer[] = [];
          for (let j = 0; j < maxSpacers; j++) {
            if (spacerSeqs[j].length > 0) {
              spacers.push({ id: `sp-${j}`, junctionIndex: j, sequence: spacerSeqs[j] });
            }
          }

          const composed = getComposedSequence(regions, spacers);
          const expectedLen =
            regions.reduce((s, r) => s + r.sequence.length, 0) +
            spacers.reduce((s, sp) => s + sp.sequence.length, 0);
          expect(composed.length).toBe(expectedLen);

          const result = computeDraftAssembly(
            makeDesign(regions, topology, method, spacers, enzyme)
          );
          expect(result.designPrimers.length).toBe(regions.length);
          const expectedJunctions = topology === 'circular' ? regions.length : regions.length - 1;
          if (method === 'goldengate') {
            expect(result.goldenGateJunctions?.length).toBe(expectedJunctions);
            expect(result.homologyRegions).toEqual([]);
          } else {
            expect(result.homologyRegions.length).toBe(expectedJunctions);
          }
        }
      ),
      { numRuns: 60 }
    );
  });

  it('localTmForModel and localTmRangeForModel respect length threshold, GC monotonicity, and Na+ monotonicity', () => {
    fc.assert(
      fc.property(dnaArb(0, MIN_LOCAL_TM_LEN - 1), (shortSeq) => {
        expect(localTmForModel(shortSeq, DEFAULT_TM_MODEL, DEFAULT_TM_CONDITIONS, 500)).toBeNull();
        expect(localTmRangeForModel(shortSeq, DEFAULT_TM_MODEL, DEFAULT_TM_CONDITIONS, 500)).toMatchObject({
          kind: 'indeterminate',
          reason: 'too-short',
        });
      }),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(
        dnaArb(MIN_LOCAL_TM_LEN, 40),
        fc.constantFrom(DEFAULT_TM_MODEL, OWCZARZY_TM_MODEL),
        (seq, model) => {
          const tm = localTmForModel(seq, model, DEFAULT_TM_CONDITIONS, 500);
          expect(tm).not.toBeNull();
          expect(Number.isFinite(tm)).toBe(true);

          const readout = localTmRangeForModel(seq, model, DEFAULT_TM_CONDITIONS, 500);
          expect(readout).toEqual({ kind: 'value', tm });
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 12, max: 30 }),
        fc.constantFrom(DEFAULT_TM_MODEL, OWCZARZY_TM_MODEL),
        (length, model) => {
          const lowGc = 'AT'.repeat(Math.ceil(length / 2)).slice(0, length);
          const midGc = 'ACGT'.repeat(Math.ceil(length / 4)).slice(0, length);
          const highGc = 'GC'.repeat(Math.ceil(length / 2)).slice(0, length);

          const tmLow = localTmForModel(lowGc, model, DEFAULT_TM_CONDITIONS, 500)!;
          const tmMid = localTmForModel(midGc, model, DEFAULT_TM_CONDITIONS, 500)!;
          const tmHigh = localTmForModel(highGc, model, DEFAULT_TM_CONDITIONS, 500)!;

          expect(tmLow).toBeLessThan(tmMid);
          expect(tmMid).toBeLessThan(tmHigh);
        }
      ),
      { numRuns: 40 }
    );

    fc.assert(
      fc.property(
        dnaArb(15, 35),
        fc.integer({ min: 10, max: 100 }),
        fc.integer({ min: 150, max: 500 }),
        (seq, lowNa, highNa) => {
          const tmLow = localTmForModel(
            seq,
            OWCZARZY_TM_MODEL,
            { monovalentMm: lowNa, divalentMm: 0, dntpMm: 0 },
            500
          )!;
          const tmHigh = localTmForModel(
            seq,
            OWCZARZY_TM_MODEL,
            { monovalentMm: highNa, divalentMm: 0, dntpMm: 0 },
            500
          )!;
          expect(tmHigh).toBeGreaterThanOrEqual(tmLow);
          expect(localTmOptions(OWCZARZY_TM_MODEL, { monovalentMm: lowNa, divalentMm: 0, dntpMm: 0 }, 500).saltMethod).toBe(
            'owczarzy'
          );
        }
      ),
      { numRuns: 60 }
    );

    fc.assert(
      fc.property(dnaArb(12, 22), fc.integer({ min: 1, max: 3 }), (core, degCount) => {
        const seq = `${core}${'R'.repeat(degCount)}`;
        const readout = localTmRangeForModel(seq, DEFAULT_TM_MODEL, DEFAULT_TM_CONDITIONS, 500);
        expect(readout.kind).toBe('range');
        if (readout.kind === 'range') {
          expect(readout.combinations).toBe(2 ** degCount);
          expect(readout.minTm).toBeLessThanOrEqual(readout.meanTm);
          expect(readout.meanTm).toBeLessThanOrEqual(readout.maxTm);
        }
      }),
      { numRuns: 40 }
    );
  });
});

describe('moclo-kit-definition and primer-import-parser properties', () => {
  it('round-trips every bundled MoClo kit and validates all stage and assembly schemas', () => {
    const kits = bundledMocloKitDefinitions();
    expect(kits.length).toBeGreaterThan(0);

    for (const kit of kits) {
      const reparsed = parseMocloKitDefinition(JSON.stringify(kit));
      expect(reparsed).toEqual(kit);

      for (const option of mocloAssemblySchemaOptions(kit)) {
        expect(validateGoldenGateSchema(option.schema, option.topology)).toEqual({ ok: true });
      }
      for (const recipe of kit.recipes) {
        for (const stage of recipe.stages) {
          const schema = schemaForMocloStage(kit, stage);
          expect(validateGoldenGateSchema(schema, stage.topology)).toEqual({ ok: true });
        }
      }
    }

    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (garbage) => {
        expect(() => parseMocloKitDefinition(garbage)).toThrow();
      }),
      { numRuns: 50 }
    );
  });

  it('parsePrimerFile never throws on arbitrary UTF-8 input and cleans generated CSV/TSV primers deterministically', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        const result = parsePrimerFile(text, 'fuzz.csv');
        expect(['csv', 'tsv']).toContain(result.format);
        expect(Array.isArray(result.primers)).toBe(true);
        expect(Array.isArray(result.errors)).toBe(true);
        for (const primer of result.primers) {
          expect(primer.sequence.length).toBeGreaterThanOrEqual(10);
          expect(/[\s*]/.test(primer.sequence)).toBe(false);
        }
      }),
      { numRuns: 100 }
    );

    const rowArb = fc.record({
      name: fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{1,12}$/),
      bases: fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T', 'a', 'c', 'g', 't'), {
        minLength: 12,
        maxLength: 35,
      }),
      useSpaces: fc.boolean(),
    });

    fc.assert(
      fc.property(
        fc.array(rowArb, { minLength: 1, maxLength: 8 }),
        fc.constantFrom<',' | '\t'>(',', '\t'),
        (rows, delim) => {
          const header = `Name${delim}Sequence`;
          const body = rows.map((row) => {
            const formatted = row.useSpaces
              ? `${row.bases.slice(0, 5)} ${row.bases.slice(5)}*`
              : row.bases;
            return `${row.name}${delim}${formatted}`;
          });
          const text = [header, ...body].join('\n');
          const result = parsePrimerFile(text, delim === '\t' ? 'primers.tsv' : 'primers.csv');

          expect(result.format).toBe(delim === '\t' ? 'tsv' : 'csv');
          expect(result.errors).toEqual([]);
          expect(result.primers.length).toBe(rows.length);
          rows.forEach((row, idx) => {
            expect(result.primers[idx].name).toBe(row.name);
            expect(result.primers[idx].sequence).toBe(row.bases);
          });
        }
      ),
      { numRuns: 80 }
    );
  });
});

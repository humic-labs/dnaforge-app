import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { AnnotatedSequence } from '@waypoint/sequence-utils';
import {
  formatRegistryId,
  LIMS_ID_SCHEME_MAX_PAD_WIDTH,
  validateLimsEntityFields,
  type LimsFieldDefinition,
} from '@waypoint/scientific-artifacts/shared/lims';
import {
  extractGenotypeRelationships,
  extractSourceRelationships,
} from '../../shared/registry-artifacts/genotype-grammar';
import {
  applyLimsGenotypeEdits,
  parseLimsGenotype,
} from '../../shared/registry-artifacts/genotype-reconstruction';
import {
  isProvablyExact,
  reconcileSequenceToRegistry,
  type ReconcileCandidate,
  type ReconcileEntity,
} from './sequence-reconciliation';
import {
  getOpenSequenceRegistrationKindOptions,
  isOpenSequenceRegistrationKindCompatible,
} from './registration-kind-compatibility';

const dnaArb = (minLength: number, maxLength: number) =>
  fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T'), { minLength, maxLength });

const identArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{1,10}$/);

describe('LIMS genotype parsing, reconstruction, and relationship extraction properties', () => {
  it('parseLimsGenotype never throws on arbitrary UTF-8 strings and accounts for every non-empty token', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 160 }), (raw) => {
        const parsed = parseLimsGenotype(raw);
        expect(parsed.genotype).toBe(raw);
        const tokenCount = raw
          .split(/[\n;]+/)
          .map((t) => t.trim())
          .filter(Boolean).length;
        expect(parsed.edits.length + parsed.errors.length).toBe(tokenCount);
      }),
      { numRuns: 150 }
    );
  });

  it('parses and applies generated deletions, insertions, substitutions, and marker replacements with exact product length', () => {
    fc.assert(
      fc.property(
        dnaArb(40, 80),
        fc.integer({ min: 5, max: 12 }),
        fc.integer({ min: 13, max: 18 }),
        dnaArb(3, 10),
        fc.integer({ min: 25, max: 35 }),
        fc.constantFrom('A', 'C', 'G', 'T'),
        (seq, delStart, delEnd, insertedBases, subPos, altBase) => {
          const parent: AnnotatedSequence = {
            id: 'parent-1',
            name: 'Parent',
            sequence: seq,
            length: seq.length,
            circular: false,
            annotations: [
              { name: 'ura3', type: 'gene', start: 1, end: 4, direction: 1 },
            ],
          };
          const refBase = seq[subPos - 1];
          const genotype = [
            `del ${delStart}..${delEnd}`,
            `ins@20:${insertedBases}`,
            `g.${subPos}${refBase}>${altBase}`,
          ].join('; ');

          const parsed = parseLimsGenotype(genotype);
          expect(parsed.errors).toEqual([]);
          expect(parsed.edits.length).toBe(3);

          const applied = applyLimsGenotypeEdits(parent, parsed.edits);
          const expectedLen = seq.length - (delEnd - delStart + 1) + insertedBases.length;
          expect(applied.sequence.length).toBe(expectedLen);
          expect(applied.applied.length).toBe(3);
          expect(applied.sequence.startsWith(seq.slice(0, delStart - 1))).toBe(true);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        dnaArb(30, 50),
        fc.integer({ min: 2, max: 9 }),
        fc.integer({ min: 10, max: 20 }),
        (seq, a, b) => {
          const parent: AnnotatedSequence = {
            id: 'parent-2',
            name: 'Parent',
            sequence: seq,
            length: seq.length,
            circular: false,
            annotations: [],
          };
          const parsed = parseLimsGenotype(`del ${a}..${b}; del ${a + 1}..${b + 1}`);
          expect(parsed.errors).toEqual([]);
          expect(() => applyLimsGenotypeEdits(parent, parsed.edits)).toThrow(/overlap/i);
        }
      ),
      { numRuns: 50 }
    );
  });

  it('parses suffixed range deletions as range targets while preserving feature deletions with digits or punctuation', () => {
    fc.assert(
      fc.property(
        dnaArb(40, 80),
        fc.integer({ min: 1, max: 18 }),
        fc.integer({ min: 19, max: 35 }),
        fc.constantFrom<'.. del' | '-Δ' | '_∆' | '..Δ' | '- del'>(
          '.. del',
          '-Δ',
          '_∆',
          '..Δ',
          '- del'
        ),
        (seq, delStart, delEnd, fmt) => {
          const parent: AnnotatedSequence = {
            id: 'parent-range',
            name: 'Parent',
            sequence: seq,
            length: seq.length,
            circular: false,
            annotations: [],
          };
          const token =
            fmt === '.. del'
              ? `${delStart}..${delEnd} del`
              : fmt === '-Δ'
                ? `${delStart}-${delEnd}Δ`
                : fmt === '_∆'
                  ? `${delStart}_${delEnd}∆`
                  : fmt === '..Δ'
                    ? `${delStart}..${delEnd}Δ`
                    : `${delStart}-${delEnd} del`;

          const parsed = parseLimsGenotype(token);
          expect(parsed.errors).toEqual([]);
          expect(parsed.edits).toEqual([
            {
              kind: 'deletion',
              token,
              target: { type: 'range', start: delStart, end: delEnd },
            },
          ]);

          const applied = applyLimsGenotypeEdits(parent, parsed.edits);
          expect(applied.sequence).toBe(seq.slice(0, delStart - 1) + seq.slice(delEnd));
          expect(applied.applied).toHaveLength(1);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,5}(?:[-_.][A-Za-z0-9]{1,4})?$/),
        fc.constantFrom(' del', 'Δ', '∆', ' delta'),
        (featureName, suffix) => {
          const token = `${featureName}${suffix}`;
          const parsed = parseLimsGenotype(token);
          expect(parsed.errors).toEqual([]);
          expect(parsed.edits).toEqual([
            {
              kind: 'deletion',
              token,
              target: { type: 'feature', name: featureName },
            },
          ]);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('extractGenotypeRelationships and extractSourceRelationships never throw, deduplicate edges, and exclude self-lineage', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), identArb, (text, selfName) => {
        const gEdges = extractGenotypeRelationships(text, selfName);
        const sEdges = extractSourceRelationships(text);
        for (const list of [gEdges, sEdges]) {
          const keys = list.map(
            (e) => `${e.type}\0${e.fromRole}\0${e.toLookup.kind}\0${e.toLookup.name}`
          );
          expect(new Set(keys).size).toBe(keys.length);
        }
      }),
      { numRuns: 120 }
    );

    fc.assert(
      fc.property(
        identArb,
        identArb,
        fc.constantFrom('kanMX', 'URA3', 'ampR', 'natMX', 'HIS3'),
        fc.integer({ min: 1000, max: 999999 }),
        (plasmid, parentName, marker, addgeneNum) => {
          const selfName = `${parentName}_child`;
          const geno = `[${plasmid}] ${marker} derived from ${parentName}; derived from ${selfName}`;
          const edges = extractGenotypeRelationships(geno, selfName);

          expect(edges.some((e) => e.type === 'carried_by' && e.toLookup.name === plasmid)).toBe(true);
          expect(edges.some((e) => e.type === 'has_marker' && e.toLookup.name === marker)).toBe(true);
          expect(edges.some((e) => e.type === 'derives_from' && e.toLookup.name === parentName)).toBe(true);
          expect(edges.some((e) => e.type === 'derives_from' && e.toLookup.name === selfName)).toBe(false);

          const srcEdges = extractSourceRelationships(`Ordered from Addgene #${addgeneNum} and Addgene #${addgeneNum}`);
          expect(srcEdges.length).toBe(1);
          expect(srcEdges[0].toLookup).toEqual({
            kind: 'external_ref',
            name: `Addgene #${addgeneNum}`,
          });
        }
      ),
      { numRuns: 80 }
    );
  });
});

describe('LIMS sequence reconciliation, registry ID formatting, and field validation properties', () => {
  const hashArb = fc.stringMatching(/^[a-f0-9]{16,32}$/);

  it('isProvablyExact is reflexive on usable hashes/accessions, symmetric, and never exact-matches conflicting hashes', () => {
    fc.assert(
      fc.property(
        identArb,
        hashArb,
        hashArb,
        fc.array(identArb, { maxLength: 3 }),
        (name, seqHash, fileHash, accessions) => {
          const candidate: ReconcileCandidate = {
            name,
            normalizedSequenceHash: seqHash,
            fileContentHash: fileHash,
            accessionKeys: accessions,
          };
          const sameEntity: ReconcileEntity = { id: 'e-1', ...candidate };
          expect(isProvablyExact(candidate, sameEntity)).toBe(true);

          const reconciled = reconcileSequenceToRegistry(candidate, [sameEntity]);
          expect(reconciled.verdict).toBe('exact-auto');
          expect(reconciled.matchId).toBe('e-1');
          expect(reconciled.link).toEqual({ type: 'same_as', accepted: true });
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        identArb,
        hashArb,
        hashArb,
        (sharedName, hashA, hashB) => {
          fc.pre(hashA !== hashB);
          const candidate: ReconcileCandidate = {
            name: sharedName,
            normalizedSequenceHash: hashA,
          };
          const conflictingEntity: ReconcileEntity = {
            id: 'e-conflict',
            name: sharedName,
            normalizedSequenceHash: hashB,
          };

          expect(isProvablyExact(candidate, conflictingEntity)).toBe(false);
          expect(
            isProvablyExact(
              { name: conflictingEntity.name, normalizedSequenceHash: conflictingEntity.normalizedSequenceHash },
              { id: 'c', ...candidate }
            )
          ).toBe(false);

          const result = reconcileSequenceToRegistry(candidate, [conflictingEntity]);
          expect(result.verdict).toBe('fuzzy-suggest');
          expect(result.verdict).not.toBe('exact-auto');
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        identArb,
        hashArb,
        hashArb,
        (sharedName, hashA, hashB) => {
          fc.pre(hashA !== hashB);
          const candidate: ReconcileCandidate = {
            name: sharedName,
            normalizedSequenceHash: hashA,
          };
          const fuzzyFirst: ReconcileEntity = {
            id: 'e-fuzzy',
            name: sharedName,
            normalizedSequenceHash: hashB,
          };
          const exactSecond: ReconcileEntity = {
            id: 'e-exact',
            name: 'Completely Different Name',
            normalizedSequenceHash: hashA,
          };
          const result = reconcileSequenceToRegistry(candidate, [fuzzyFirst, exactSecond]);
          expect(result.verdict).toBe('exact-auto');
          expect(result.matchId).toBe('e-exact');
        }
      ),
      { numRuns: 80 }
    );
  });

  it('formatRegistryId pads to exact clamped width and is strictly monotone in seq within pad width', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{1,4}$/),
        fc.integer({ min: 1, max: LIMS_ID_SCHEME_MAX_PAD_WIDTH }),
        fc.integer({ min: 0, max: 9_999 }),
        fc.integer({ min: 1, max: 9_999 }),
        (prefix, padWidth, seq1, delta) => {
          const seq2 = seq1 + delta;
          const id1 = formatRegistryId(prefix, padWidth, seq1);
          const id2 = formatRegistryId(prefix, padWidth, seq2);

          expect(id1.startsWith(prefix)).toBe(true);
          expect(id2.startsWith(prefix)).toBe(true);
          expect(id1.length).toBe(prefix.length + Math.max(padWidth, String(seq1).length));
          expect(id2.length).toBe(prefix.length + Math.max(padWidth, String(seq2).length));
          expect(id1).not.toBe(id2);

          const maxSameWidth = 10 ** padWidth;
          if (seq2 < maxSameWidth) {
            expect(id1 < id2).toBe(true);
          }
        }
      ),
      { numRuns: 120 }
    );
  });

  it('validateLimsEntityFields and registration-kind-compatibility enforce schema constraints cleanly', () => {
    const schemaFields: LimsFieldDefinition[] = [
      { key: 'title', label: 'Title', type: 'text', required: true, maxLength: 20 },
      { key: 'count', label: 'Count', type: 'number', minValue: 0, maxValue: 100 },
      { key: 'verified', label: 'Verified', type: 'boolean' },
      { key: 'stage', label: 'Stage', type: 'enum', enumOptions: ['draft', 'active', 'retired'] },
      { key: 'tags', label: 'Tags', type: 'string_array' },
    ];

    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z0-9]{1,20}$/),
        fc.integer({ min: 0, max: 100 }),
        fc.boolean(),
        fc.constantFrom('draft', 'active', 'retired'),
        fc.array(identArb, { maxLength: 4 }),
        (title, count, verified, stage, tags) => {
          expect(
            validateLimsEntityFields('custom', { title, count, verified, stage, tags }, schemaFields)
          ).toEqual([]);

          expect(
            validateLimsEntityFields('custom', { count, verified, stage, tags }, schemaFields).length
          ).toBeGreaterThan(0);

          expect(
            validateLimsEntityFields(
              'custom',
              { title, count: 101, verified, stage: 'bogus', tags: [123] },
              schemaFields
            ).length
          ).toBeGreaterThanOrEqual(3);
        }
      ),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(
        fc.option(fc.constantFrom<'linear' | 'circular'>('linear', 'circular'), { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 5_000_000 }), { nil: undefined }),
        (topology, length) => {
          const ctx = { topology, length };
          const options = getOpenSequenceRegistrationKindOptions(ctx);
          expect(options.length).toBeGreaterThan(0);
          expect(isOpenSequenceRegistrationKindCompatible('sequence', ctx)).toBe(true);
          for (const opt of options) {
            expect(opt.label.length).toBeGreaterThan(0);
            expect(opt.title.length).toBeGreaterThan(0);
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});

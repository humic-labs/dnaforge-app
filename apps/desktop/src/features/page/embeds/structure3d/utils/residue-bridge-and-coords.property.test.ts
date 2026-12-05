import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { ResidueSelection } from '@waypoint/workspace-editor';
import {
  addPositionToRanges,
  isPositionInRanges,
  mergeRanges,
  positionsToRanges,
  removePositionFromRanges,
  togglePositionInRanges,
} from './rangeUtils';
import {
  applyStructureSelectionIntentToResidueSelections,
  buildResidueSelectionsForStructureLink,
  codingDnaRangeForStructureResidue,
  residueSelectionMapsToStructureLink,
  residueSelectionOwnedByStructurePanel,
  residueSelectionsToStructureResidues,
  type ResidueSelectionLink,
} from './residueSelectionBridge';
import {
  encodedPolymerKind,
  encodedResidueIdentity,
  POLYMER_COMPONENT_CODES,
  type EncodedResidueCategory,
} from '../../../../../shared/encoded-polymer';
import { readLooseCoordinateModel } from '../../../../../shared/loose-coordinate-reader';
import { DocumentReadError } from '../../../../../shared/document-read-failure';
import { codonToBpRange } from '../../../../structure-drawer/utils/codon-residue-mapping';

function expandRanges(ranges: ReadonlyArray<readonly [number, number]>): Set<number> {
  const result = new Set<number>();
  for (const [start, end] of ranges) {
    for (let pos = start; pos <= end; pos++) {
      result.add(pos);
    }
  }
  return result;
}

function assertCanonicalRanges(ranges: ReadonlyArray<readonly [number, number]>): void {
  for (let i = 0; i < ranges.length; i++) {
    const [start, end] = ranges[i];
    expect(start).toBeLessThanOrEqual(end);
    if (i > 0) {
      expect(start).toBeGreaterThan(ranges[i - 1][1] + 1);
    }
  }
}

function formatPdbAtomLine(
  serial: number,
  resSeq: number,
  x: number,
  y: number,
  z: number,
  chain = 'A'
): string {
  const sSerial = String(serial).padStart(5, ' ');
  const sResSeq = String(resSeq).padStart(4, ' ');
  const sx = x.toFixed(3).padStart(8, ' ');
  const sy = y.toFixed(3).padStart(8, ' ');
  const sz = z.toFixed(3).padStart(8, ' ');
  return `ATOM  ${sSerial}  CA  ALA ${chain}${sResSeq}    ${sx}${sy}${sz}  1.00 20.00           C  `;
}

function buildMinimalMmcif(atoms: ReadonlyArray<{ x: number; y: number; z: number }>): string {
  const lines = [
    'data_test',
    'loop_',
    '_atom_site.group_PDB',
    '_atom_site.id',
    '_atom_site.type_symbol',
    '_atom_site.label_atom_id',
    '_atom_site.label_alt_id',
    '_atom_site.label_comp_id',
    '_atom_site.label_asym_id',
    '_atom_site.label_entity_id',
    '_atom_site.label_seq_id',
    '_atom_site.pdbx_PDB_ins_code',
    '_atom_site.Cartn_x',
    '_atom_site.Cartn_y',
    '_atom_site.Cartn_z',
    '_atom_site.occupancy',
    '_atom_site.B_iso_or_equiv',
    '_atom_site.auth_seq_id',
    '_atom_site.auth_comp_id',
    '_atom_site.auth_asym_id',
    '_atom_site.auth_atom_id',
    '_atom_site.pdbx_PDB_model_num',
  ];
  atoms.forEach((atom, idx) => {
    const n = idx + 1;
    lines.push(
      `ATOM ${n} C CA . ALA A 1 ${n} ? ${atom.x.toFixed(3)} ${atom.y.toFixed(3)} ${atom.z.toFixed(3)} 1.00 20.00 ${n} ALA A CA 1`
    );
  });
  return `${lines.join('\n')}\n`;
}

const PDB_FORMAT = { parser: 'pdb', encoding: 'text' } as const;
const MMCIF_FORMAT = { parser: 'mmcif', encoding: 'text' } as const;

describe('rangeUtils exact integer-set isomorphism', () => {
  it('positionsToRanges and mergeRanges produce canonical ranges isomorphic to Set<number>', () => {
    const rangeArb = fc
      .tuple(fc.integer({ min: -50, max: 50 }), fc.integer({ min: 0, max: 15 }))
      .map(([start, span]): [number, number] => [start, start + span]);

    fc.assert(
      fc.property(fc.array(fc.integer({ min: -50, max: 50 }), { maxLength: 40 }), (positions) => {
        const ranges = positionsToRanges(positions);
        assertCanonicalRanges(ranges);
        const expected = new Set(positions);
        expect(expandRanges(ranges)).toEqual(expected);

        for (let p = -55; p <= 55; p++) {
          expect(isPositionInRanges(ranges, p)).toBe(expected.has(p));
        }
      }),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(fc.array(rangeArb, { maxLength: 20 }), (rawRanges) => {
        const snapshot: [number, number][] = rawRanges.map(([a, b]) => [a, b]);
        const inputClone: [number, number][] = rawRanges.map(([a, b]) => [a, b]);
        const expected = expandRanges(rawRanges);
        const merged = mergeRanges(inputClone);
        expect(inputClone).toEqual(snapshot);
        assertCanonicalRanges(merged);
        expect(expandRanges(merged)).toEqual(expected);

        const mergedSnapshot: [number, number][] = merged.map(([a, b]) => [a, b]);
        const mergedTwice = mergeRanges(merged);
        expect(merged).toEqual(mergedSnapshot);
        expect(mergedTwice).toEqual(merged);

        for (const tuple of merged) {
          tuple[0] += 1000;
          tuple[1] += 1000;
        }
        expect(inputClone).toEqual(snapshot);
      }),
      { numRuns: 100 }
    );
  });

  it('add, remove, and toggle operations match Set<number> oracle across arbitrary sequences', () => {
    const opArb = fc.record({
      kind: fc.constantFrom<'add' | 'remove' | 'toggle'>('add', 'remove', 'toggle'),
      pos: fc.integer({ min: -30, max: 30 }),
    });

    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 50 }), (ops) => {
        let ranges: [number, number][] = [];
        const oracle = new Set<number>();

        for (const op of ops) {
          const snapshot: [number, number][] = ranges.map(([a, b]) => [a, b]);
          const clone: [number, number][] = ranges.map(([a, b]) => [a, b]);
          if (op.kind === 'add') {
            ranges = addPositionToRanges(clone, op.pos);
            oracle.add(op.pos);
          } else if (op.kind === 'remove') {
            ranges = removePositionFromRanges(clone, op.pos);
            oracle.delete(op.pos);
          } else {
            ranges = togglePositionInRanges(clone, op.pos);
            if (oracle.has(op.pos)) oracle.delete(op.pos);
            else oracle.add(op.pos);
          }

          expect(clone).toEqual(snapshot);
          assertCanonicalRanges(ranges);
          expect(expandRanges(ranges)).toEqual(oracle);
          expect(isPositionInRanges(ranges, op.pos)).toBe(oracle.has(op.pos));
        }
      }),
      { numRuns: 100 }
    );
  });
});

describe('residueSelectionBridge round-trip and intent preservation', () => {
  const codingLinkArb = fc
    .record({
      cdsStart: fc.integer({ min: 0, max: 500 }),
      codonCount: fc.integer({ min: 4, max: 60 }),
      strand: fc.constantFrom<1 | -1>(1, -1),
      chain: fc.constantFrom('A', 'B', 'C'),
    })
    .map(({ cdsStart, codonCount, strand, chain }) => {
      const cdsEnd = cdsStart + codonCount * 3 - 1;
      const link: ResidueSelectionLink = {
        sequenceDocumentId: 'seq-doc-1',
        cdsStart,
        cdsEnd,
        strand,
        cdsLabel: 'ORF1',
        cdsFeatureId: 'feat-orf1',
        residueTarget: { chain, residueMappingKind: 'identity' },
      };
      return { link, codonCount, chain };
    });

  it('round-trips canonical residues through buildResidueSelectionsForStructureLink and residueSelectionsToStructureResidues', () => {
    fc.assert(
      fc.property(
        codingLinkArb,
        fc.array(fc.integer({ min: 1, max: 80 }), { maxLength: 25 }),
        ({ link, codonCount, chain }, rawPositions) => {
          const structureId = 'struct-1';
          const selectedResidues = [
            ...rawPositions.map((position) => ({ chain, position })),
            { chain, position: 1, compId: 'HEM' },
            { chain, position: 2, isPrimarySource: false },
          ];

          const selections = buildResidueSelectionsForStructureLink({
            structureId,
            link,
            selectedResidues,
          });

          const expectedValidPositions = [
            ...new Set(rawPositions.filter((pos) => pos >= 1 && pos <= codonCount)),
          ];

          expect(selections.length).toBe(expectedValidPositions.length);
          for (const sel of selections) {
            expect(residueSelectionMapsToStructureLink(sel, link)).toBe(true);
            expect(residueSelectionOwnedByStructurePanel(sel, structureId, link)).toBe(true);
          }

          const roundTripped = residueSelectionsToStructureResidues({
            structureId,
            link,
            selections,
          });
          const roundTrippedPos = roundTripped
            .map((r) => `${r.chain}:${r.position}`)
            .sort();
          const expectedKeys = expectedValidPositions
            .map((pos) => `${chain}:${pos}`)
            .sort();
          expect(roundTrippedPos).toEqual(expectedKeys);

          for (const pos of expectedValidPositions) {
            const dnaRange = codingDnaRangeForStructureResidue(link, { chain, position: pos });
            const expectedBp = codonToBpRange(pos - 1, {
              cdsStart: link.cdsStart!,
              cdsEnd: link.cdsEnd!,
              strand: link.strand!,
            });
            expect(dnaRange).toEqual({
              start: expectedBp!.start,
              end: expectedBp!.end,
              strand: link.strand!,
              residueIndex: pos - 1,
            });
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('preserves outside selections and updates link selections cleanly via applyStructureSelectionIntentToResidueSelections', () => {
    const outsideSelection: ResidueSelection = {
      selectionId: 'foreign:1',
      source: { kind: 'sequence', id: 'other-doc' },
      target: {
        moleculeId: 'other-mol',
        moleculeKind: 'protein',
        coordinateSystem: 'residue',
        intervals: [{ start: 0, end: 2 }],
      },
      mappings: [],
    };

    fc.assert(
      fc.property(
        codingLinkArb,
        fc.array(fc.integer({ min: 1, max: 60 }), { maxLength: 15 }),
        fc.array(fc.integer({ min: 1, max: 60 }), { maxLength: 15 }),
        ({ link, codonCount, chain }, initialPos, nextPos) => {
          const structureId = 'struct-1';
          const initialValid = [...new Set(initialPos.filter((p) => p <= codonCount))];
          const nextValid = [...new Set(nextPos.filter((p) => p <= codonCount))];

          const initialSelections = [
            outsideSelection,
            ...buildResidueSelectionsForStructureLink({
              structureId,
              link,
              selectedResidues: initialValid.map((position) => ({ chain, position })),
            }),
          ];

          const updated = applyStructureSelectionIntentToResidueSelections({
            structureId,
            link,
            currentSelections: initialSelections,
            selectedResidues: nextValid.map((position) => ({ chain, position })),
          });

          expect(updated[0]).toEqual(outsideSelection);

          const projected = residueSelectionsToStructureResidues({
            structureId,
            link,
            selections: updated,
          });
          expect(projected.map((r) => r.position).sort((a, b) => a - b)).toEqual(
            [...nextValid].sort((a, b) => a - b)
          );

          const cleared = applyStructureSelectionIntentToResidueSelections({
            structureId,
            link,
            currentSelections: updated,
            selectedResidues: [],
          });
          expect(cleared).toEqual([outsideSelection]);
        }
      ),
      { numRuns: 80 }
    );
  });
});

describe('encodedPolymerKind and encodedResidueIdentity invariants', () => {
  const categoryArb = fc.constantFrom<EncodedResidueCategory>(
    'protein',
    'dna',
    'rna',
    'nucleotide-ambiguous',
    'unknown'
  );

  it('classifies all subsets of residue categories deterministically', () => {
    fc.assert(
      fc.property(fc.array(categoryArb, { maxLength: 10 }), (cats) => {
        const set = new Set(cats);
        const kind = encodedPolymerKind(set);

        if (set.size === 0 || set.has('unknown')) {
          expect(kind).toBe('unknown');
        } else if (set.has('protein')) {
          expect(kind).toBe(set.size === 1 ? 'protein' : 'unknown');
        } else if (set.has('dna') && set.has('rna')) {
          expect(kind).toBe('mixed');
        } else if (set.has('dna') && set.has('nucleotide-ambiguous')) {
          expect(kind).toBe('unknown');
        } else if (set.has('dna')) {
          expect(kind).toBe('dna');
        } else if (set.has('rna')) {
          expect(kind).toBe('rna');
        } else {
          expect(kind).toBe('unknown');
        }
      }),
      { numRuns: 100 }
    );
  });

  it('resolves known polymer components case-insensitively and rejects unknown components', () => {
    const knownCodes = Object.keys(POLYMER_COMPONENT_CODES);
    fc.assert(
      fc.property(
        fc.constantFrom(...knownCodes),
        fc.boolean(),
        fc.integer({ min: 1, max: 500 }),
        (comp, lowercase, position) => {
          const input = lowercase ? comp.toLowerCase() : comp;
          const identity = encodedResidueIdentity({}, 'A', position, input);
          expect(identity).not.toBeNull();
          expect(identity!.code).toBe(POLYMER_COMPONENT_CODES[comp]);
          expect(identity!.unresolved).toBeUndefined();
          if (['DA', 'DC', 'DG', 'DT'].includes(comp)) {
            expect(identity!.category).toBe('dna');
          } else if (comp === 'U') {
            expect(identity!.category).toBe('rna');
          } else if (['A', 'C', 'G'].includes(comp)) {
            expect(identity!.category).toBe('nucleotide-ambiguous');
          } else {
            expect(identity!.category).toBe('protein');
          }
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z0-9]{1,5}$/).filter((s) => !(s in POLYMER_COMPONENT_CODES)),
        (unknownComp) => {
          expect(encodedResidueIdentity({}, 'A', 1, unknownComp)).toBeNull();
        }
      ),
      { numRuns: 80 }
    );
  });
});

describe('readLooseCoordinateModel PDB and mmCIF acceptance and fail-closed fuzzing', () => {
  const coordArb = fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true });

  it('accepts generated valid minimal PDB ATOM records', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ x: coordArb, y: coordArb, z: coordArb }), {
          minLength: 1,
          maxLength: 6,
        }),
        async (atoms) => {
          const pdb = `${atoms.map((a, i) => formatPdbAtomLine(i + 1, i + 1, a.x, a.y, a.z)).join('\n')}\nEND\n`;
          await expect(readLooseCoordinateModel(pdb, PDB_FORMAT)).resolves.toBeUndefined();
        }
      ),
      { numRuns: 40 }
    );
  });

  it('accepts generated valid minimal mmCIF _atom_site blocks', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ x: coordArb, y: coordArb, z: coordArb }), {
          minLength: 1,
          maxLength: 6,
        }),
        async (atoms) => {
          const cif = buildMinimalMmcif(atoms);
          await expect(readLooseCoordinateModel(cif, MMCIF_FORMAT)).resolves.toBeUndefined();
        }
      ),
      { numRuns: 40 }
    );
  });

  it('rejects PDB with corrupted coordinate fields, zero atoms, or binary input as DocumentReadError', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(0, 1, 2),
        fc.constantFrom('     NaN', '        ', '  abcdef', '     Inf'),
        async (axisIdx, badField) => {
          const valid = formatPdbAtomLine(1, 1, 1.234, 2.345, 3.456);
          const colStart = [30, 38, 46][axisIdx];
          const corrupted = `${valid.slice(0, colStart)}${badField}${valid.slice(colStart + 8)}\nEND\n`;
          await expect(readLooseCoordinateModel(corrupted, PDB_FORMAT)).rejects.toSatisfy(
            (err: unknown) => err instanceof DocumentReadError && err.code === 'coordinates'
          );
        }
      ),
      { numRuns: 30 }
    );

    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 64 }), async (bytes) => {
        await expect(readLooseCoordinateModel(bytes, PDB_FORMAT)).rejects.toSatisfy(
          (err: unknown) => err instanceof DocumentReadError && err.code === 'coordinates'
        );
      }),
      { numRuns: 30 }
    );

    await expect(readLooseCoordinateModel('HEADER    EMPTY\nEND\n', PDB_FORMAT)).rejects.toBeInstanceOf(
      DocumentReadError
    );
    await expect(readLooseCoordinateModel('data_empty\n#\n', MMCIF_FORMAT)).rejects.toBeInstanceOf(
      DocumentReadError
    );
  });

  it('fails closed with DocumentReadError on malformed fuzzed PDB and mmCIF strings', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.string({ maxLength: 120 }),
          fc.constant('ATOM  1'),
          fc.constant('data_x\nloop_\n_atom_site.id\n1\n'),
          fc.constant('data_x\n_atom_site.Cartn_x abc\n')
        ),
        fc.constantFrom(PDB_FORMAT, MMCIF_FORMAT),
        async (text, format) => {
          try {
            await readLooseCoordinateModel(text, format);
          } catch (err) {
            expect(err).toBeInstanceOf(DocumentReadError);
          }
        }
      ),
      { numRuns: 60 }
    );
  });
});

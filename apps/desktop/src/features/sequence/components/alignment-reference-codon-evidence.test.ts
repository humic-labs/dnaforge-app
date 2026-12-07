import { describe, expect, it } from 'vitest';
import { translateCDS, type Feature, type Genome } from '@waypoint/genome-renderer';
import { markReferenceCodons } from './alignment-reference-codon-evidence';
import { buildSharedSequenceAxis, type SharedAlignmentLane } from './shared-sequence-read-model';

function marks(
  alignedReference: string,
  alignedQuery: string,
  config: Partial<Feature> = {},
  coveredColumns?: SharedAlignmentLane['coveredColumns']
) {
  const sequence = alignedReference.replace(/-/g, '');
  const genome: Genome = { name: 'Reference', sequence, length: sequence.length, circular: false };
  const feature: Feature = {
    id: 1,
    type: 'CDS',
    direction: 'forward',
    displayName: 'CDS',
    start: 0,
    end: genome.length,
    lane: 0,
    color: 0,
    qualifiers: { transl_table: '5' },
    ...config,
  };
  const codons = translateCDS(
    sequence,
    feature.start,
    feature.end,
    feature.direction,
    genome.length,
    false,
    { qualifiers: feature.qualifiers, segments: feature.segments }
  );
  const axis = buildSharedSequenceAxis(sequence, {
    mode: 'gapped',
    gappedSequence: alignedReference,
    alignedQuery,
  });
  return markReferenceCodons(codons, genome, feature, axis, {
    id: 'consensus',
    label: 'Sample',
    kind: 'alignment',
    alignedQuery,
    alignedReference,
    coveredColumns,
  });
}

describe('substitutions supported by local sample calls in a reference CDS', () => {
  it('distinguishes the observed COI amino acid substitutions from mitochondrial synonymous calls', () => {
    const codons = marks('TCAACAATG', 'GCTTCAATA');
    expect(codons.map((c) => [c.aa, c.mutation?.queryAa, c.mutation?.kind])).toEqual([
      ['S', 'A', 'substitution'],
      ['T', 'S', 'substitution'],
      ['M', 'M', 'synonymous'],
    ]);
  });
  it('requires all three sample bases and excludes an insertion interrupting a codon', () => {
    const codons = marks('AC-AGGTAAATCA', 'TCGAGNT---GCT', {}, [{ start: 0, end: 12 }]);
    expect(codons.every((c) => !c.mutation)).toBe(true);
  });
  it('joins reverse-strand CDS fragments before interpreting a substitution', () => {
    const codons = marks('TCAAG', 'TCCAA', {
      direction: 'reverse',
      segments: [
        { start: 1, end: 1 },
        { start: 4, end: 5 },
      ],
    });
    expect(codons).toHaveLength(2);
    expect(
      codons.every(
        (c) => c.codon === 'CTA' && c.mutation?.queryAa === 'L' && c.mutation.kind === 'synonymous'
      )
    ).toBe(true);
  });
});

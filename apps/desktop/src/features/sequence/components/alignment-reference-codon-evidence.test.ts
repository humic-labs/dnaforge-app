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
  it('preserves length through ambiguous nucleotides and an in-frame deletion', () => {
    const codons = marks('AC-AGGTAAATCA', 'TCGAGNT---GCT', {}, [{ start: 0, end: 12 }]);
    expect(codons[0].mutation?.codingIndels).toEqual([
      { delta: 1, referenceStart: 2, referenceEnd: 3 },
    ]);
    expect(codons.map((c) => c.mutation?.kind)).toEqual([
      'frameshifted',
      'frameshifted',
      'frameshifted',
      undefined,
    ]);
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

describe('coding indels relative to the reference', () => {
  it('labels the first affected codon and resumes comparisons only after the frame is restored', () => {
    const codons = marks('ATG-AAACCCTTTGGG', 'ATGTAAAGCC-TTGGA');
    expect(codons.map((c) => c.mutation?.kind)).toEqual([
      undefined,
      'frameshifted',
      'frameshifted',
      'frameshifted',
      'synonymous',
    ]);
    expect(codons[2].mutation?.frameshiftFromResidue).toBe(2);
    expect(codons[2].mutation?.codingIndels).toBeUndefined();
    expect(codons[1].mutation?.codingIndels).toEqual([
      { delta: 1, referenceStart: 3, referenceEnd: 4 },
    ]);
    expect(codons[3].mutation?.codingIndels).toEqual([
      { delta: -1, referenceStart: 10, referenceEnd: 10 },
    ]);
  });
  it('reports two missing or extra bases as a single signed event', () => {
    const deletion = marks('ATGAAACCCTTT', 'ATGA--CCCTTT');
    expect(deletion.flatMap((c) => c.mutation?.codingIndels ?? [])).toEqual([
      { delta: -2, referenceStart: 5, referenceEnd: 6 },
    ]);
    const insertion = marks('ATGAA---ACCCTTT', 'ATGAA-TCACCCTTT');
    expect(insertion.flatMap((c) => c.mutation?.codingIndels ?? [])).toEqual([
      { delta: 2, referenceStart: 5, referenceEnd: 6 },
    ]);
    const triplet = marks('ATGAA---ACCCTTT', 'ATGAATGCACCCTTT');
    expect(triplet.every((c) => !c.mutation)).toBe(true);
  });
  it('keeps the trace-relative direction on the reverse strand', () => {
    const codons = marks('AAACC-GGGTTT', 'AAACCTGGGTTT', { direction: 'reverse' });
    expect(codons[2].mutation?.codingIndels).toEqual([
      { delta: 1, referenceStart: 5, referenceEnd: 6 },
    ]);
  });
  it('propagates in coding order and ends at an unsupported stretch', () => {
    const sequence = 'CCCAAACCCTTT-AAACCC';
    const query = 'CCCAAACCCTTTCAAACCC';
    const reverse = marks(sequence, query, { direction: 'reverse' }, [
      { start: 0, end: 3 },
      { start: 6, end: 19 },
    ]);
    expect(
      reverse.map((c) => [c.residueIndex, c.mutation?.kind, c.mutation?.frameshiftFromResidue])
    ).toEqual([
      [1, undefined, undefined],
      [2, undefined, undefined],
      [3, 'frameshifted', undefined],
      [4, 'frameshifted', 3],
      [5, undefined, undefined],
      [6, 'unknown', undefined],
    ]);
  });
  it('does not infer frame restoration across missing evidence', () => {
    const codons = marks('ATG-AAACCCTTTGGG', 'ATGTAAAGCC-TTGGA', {}, [
      { start: 0, end: 7 },
      { start: 8, end: 16 },
    ]);
    expect(codons[1].mutation?.kind).toBe('frameshifted');
    expect(codons[3].mutation?.codingIndels).toEqual([
      { delta: -1, referenceStart: 10, referenceEnd: 10 },
    ]);
    expect(codons[4].mutation).toMatchObject({ kind: 'unknown', frameUncertainFromResidue: 3 });
  });
  it('does not call a frameshift from overhangs, uncovered spans, intron boundaries or three-base gaps', () => {
    expect(marks('ATGAAACCCTTT', '---AAA---TT-').some((c) => c.mutation)).toBe(false);
    expect(
      marks('ATGAAACCCTTT', 'ATG--ACCCTTT', {}, [
        { start: 0, end: 3 },
        { start: 5, end: 12 },
      ]).some((c) => c.mutation)
    ).toBe(false);
    expect(
      marks('ATGAA-ACCCTTT', 'ATGAAAACCCTTT', {
        segments: [
          { start: 1, end: 3 },
          { start: 7, end: 12 },
        ],
      }).some((c) => c.mutation)
    ).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import type { Genome } from '@waypoint/genome-renderer';
import { referenceEvidenceLane, savedAlignmentCds } from './saved-alignment-cds';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';
import { buildSharedSequenceAxis } from './shared-sequence-read-model';

const sequence = 'ATGAAACCCTAA';
const genome: Genome = {
  name: 'Reference',
  length: sequence.length,
  sequence,
  circular: false,
  features: [
    {
      id: 2,
      displayName: 'Coding region',
      type: 'CDS',
      direction: 'forward',
      color: 0x444444,
      lane: 0,
      start: 0,
      end: sequence.length,
    },
  ],
};
function project(sampleId: string, reads: string[]) {
  return buildSharedAlignmentProjection(
    sequence,
    reads.map((alignedQuery, i) => ({
      id: sampleId + i,
      label: sampleId + i,
      sample: { id: sampleId, label: sampleId },
      alignedReference: sequence,
      alignedQuery,
    }))
  )!;
}
describe('saved alignment coding evidence', () => {
  it('preserves the reference translation past an early stop in a first read', () => {
    const view = project('A', ['ATGTAAGCCTAA', '---AAAGCC---', '---AAAGCC---']);
    const sample = referenceEvidenceLane(view.lanes, view.lanes[1].id)!;
    expect(sample.isConsensus).toBe(true);
    const codons = savedAlignmentCds(
      genome,
      buildSharedSequenceAxis(sequence, view.coordinateSpace),
      sample
    ).get(2)!.codons;
    expect(codons.map((c) => c.aa).join('')).toBe('MKP*');
    expect(codons[2]).toMatchObject({
      startBp: 6,
      endBp: 9,
      mutation: { kind: 'substitution', referenceAa: 'P', queryAa: 'A' },
    });
  });
  it('uses the selected sample consensus and never pools separate groups', () => {
    const a = project('A', [sequence, sequence]).lanes;
    const b = project('B', [sequence, sequence]).lanes;
    expect(referenceEvidenceLane([...a, ...b])).toBeUndefined();
    expect(referenceEvidenceLane([...a, ...b], b[2].id)).toBe(b[0]);
    expect(referenceEvidenceLane([...a, ...b], a[1].id)).toBe(a[0]);
  });
});

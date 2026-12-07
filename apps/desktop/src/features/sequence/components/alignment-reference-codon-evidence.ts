import {
  codonCarrierRange,
  type CodonInfo,
  type Feature,
  type Genome,
} from '@waypoint/genome-renderer';
import { codonPositionOf, codonReaderFor, projectCodingSequence } from '@waypoint/sequence-utils';
import type { SharedAlignmentLane, SharedSequenceAxis } from './shared-sequence-read-model';

export function markReferenceCodons(
  codons: readonly CodonInfo[],
  genome: Genome,
  feature: Feature,
  axis: SharedSequenceAxis,
  sample: SharedAlignmentLane
): readonly CodonInfo[] {
  const range = codonCarrierRange(feature);
  if (!range || !codons.length) return codons;
  const observed = projectCodingSequence(
    {
      ...feature,
      start: range.start + 1,
      end: range.end,
      direction: feature.direction === 'reverse' ? -1 : 1,
      segments: range.segments,
    },
    (bp) => {
      const column = axis.bioToColumn(bp);
      if (column === null) return 'N';
      if (
        sample.coveredColumns &&
        !sample.coveredColumns.some((r) => column >= r.start && column < r.end)
      )
        return 'N';
      return sample.alignedQuery[column] ?? 'N';
    },
    {
      sequenceLength: genome.length,
      sequenceGeneticCode: genome.geneticCode,
      geneticCodeBasis: genome.geneticCodeBasis,
      nucleicAcid: genome.nucleicAcid,
    }
  );
  const read = codonReaderFor(feature, genome.geneticCode, genome.geneticCodeBasis);
  return codons.map((codon) => {
    if (!codon.residueIndex || !/^[ACGT]{3}$/.test(codon.codon)) return codon;
    const offset = observed.codonStartOffset + (codon.residueIndex - 1) * 3;
    const query = observed.codingSequence.slice(offset, offset + 3).toUpperCase();
    if (query === codon.codon || !/^[ACGT]{3}$/.test(query)) return codon;
    const positions = observed.genomicCoordinateMap.slice(offset, offset + 3);
    for (let i = 1; i < positions.length; i++) {
      const a = positions[i - 1],
        b = positions[i];
      if (Math.abs(a - b) !== 1) continue;
      const left = axis.bioToColumn(Math.min(a, b))!;
      const right = axis.bioToColumn(Math.max(a, b))!;
      if (right > left + 1 && /[^-]/.test(sample.alignedQuery.slice(left + 1, right))) return codon;
    }
    const reading = read(
      query,
      codonPositionOf(positions[0] + 1, positions[1] + 1, positions[2] + 1)
    );
    if (reading.kind === 'unassigned' || codon.display?.kind === 'unassigned') return codon;
    const same = codon.display ? reading.full === codon.display.full : reading.short === codon.aa;
    return {
      ...codon,
      mutation: {
        kind: same ? 'synonymous' : 'substitution',
        referenceCodons: [{ codon: codon.codon, aa: codon.aa, residueIndex: codon.residueIndex }],
        referenceAa: codon.aa,
        queryAa: reading.short,
        queryCodon: query,
        frameShifted: false,
        prematureStop: reading.kind === 'stop' && !codon.isStop,
        stopLost: reading.kind !== 'stop' && codon.isStop,
      },
    };
  });
}

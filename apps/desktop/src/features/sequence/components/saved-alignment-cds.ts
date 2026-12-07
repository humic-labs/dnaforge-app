import {
  codonCarrierRange,
  projectCodonColumns,
  projectIntronColumns,
  translateCodonCarrier,
  type CodonInfo,
  type IntronInfo,
  type Genome,
  type LinearSequencePresentation,
} from '@waypoint/genome-renderer';
import { markReferenceCodons } from './alignment-reference-codon-evidence';
import type { SharedAlignmentLane, SharedSequenceAxis } from './shared-sequence-read-model';

export function referenceEvidenceLane(rows: readonly SharedAlignmentLane[], selectedId?: string) {
  const selected = rows.find((row) => row.id === selectedId);
  const sampleId = selected?.sample?.id ?? rows[0]?.sample?.id;
  if (!selected && rows.some((row) => row.sample?.id !== sampleId)) return undefined;
  if (selected && !selected.sample) return selected;
  if (sampleId) {
    const sample = rows.filter((row) => row.sample?.id === sampleId);
    return sample.find((row) => row.isConsensus) ?? (sample.length === 1 ? sample[0] : undefined);
  }
  return rows.length === 1 ? rows[0] : undefined;
}

export function savedAlignmentCds(
  genome: Genome,
  axis: SharedSequenceAxis,
  evidence: SharedAlignmentLane
): NonNullable<LinearSequencePresentation['codingFeatures']> {
  const coding = new Map<
    number,
    {
      source: 'reference';
      codons: readonly CodonInfo[];
      introns: readonly IntronInfo[];
    }
  >();
  const sequence = genome.sequence;
  if (!sequence) return coding;
  for (const feature of genome.features ?? []) {
    const range = codonCarrierRange(feature);
    if (!range) continue;
    const { codons, introns } = translateCodonCarrier(feature, range, (bp) => sequence[bp], genome);
    const marked = markReferenceCodons(codons, genome, feature, axis, evidence);
    coding.set(feature.id, {
      source: 'reference',
      codons: projectCodonColumns(marked, axis.biologicalLength, axis.bioToColumn),
      introns: projectIntronColumns(introns, axis.biologicalLength, axis.bioToColumn),
    });
  }
  return coding;
}

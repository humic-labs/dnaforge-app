import {
  assignFeatureLanes,
  codonCarrierRange,
  compareProjectedCodons,
  translateCodonCarrier,
  type CodonInfo,
  type Feature,
  type Genome,
} from '@waypoint/genome-renderer';
import { buildAlignmentCodingProjection } from './alignment-coding-genome';
import type { SharedAlignmentLane, SharedSequenceAxis } from './shared-sequence-read-model';

type Span = { start: number; end: number };
type Interval = Readonly<{ start: number; end: number }>;
type SampleAnnotation = { feature: Feature; codons: readonly CodonInfo[] };

function projectIntervals(parts: readonly Interval[], axis: SharedSequenceAxis): Span[] {
  return parts.flatMap((part) => {
    const linear =
      part.start <= part.end
        ? [part]
        : [
            { start: part.start, end: axis.biologicalLength },
            { start: 1, end: part.end },
          ];
    return linear.flatMap(({ start, end }) => {
      if (end < start) return [];
      const first = axis.bioToColumn(start - 1);
      const last = axis.bioToColumn(end - 1);
      return first === null || last === null ? [] : [{ start: first, end: last + 1 }];
    });
  });
}

function coveredFeature(
  feature: Feature,
  axis: SharedSequenceAxis,
  coverage: readonly Span[]
): Feature | null {
  const clip = (parts: readonly Interval[]) =>
    projectIntervals(parts, axis).flatMap((span) =>
      coverage.flatMap((covered) => {
        const start = Math.max(covered.start, span.start);
        const end = Math.min(covered.end, span.end);
        return start < end ? [{ start: start + 1, end }] : [];
      })
    );
  const segments = clip(
    feature.segments?.length ? feature.segments : [{ start: feature.start + 1, end: feature.end }]
  );
  if (!segments.length) return null;
  return {
    ...feature,
    start: segments[0].start - 1,
    end: segments[segments.length - 1].end,
    segments,
    cds: feature.cds && clip(feature.cds),
    exons: feature.exons && clip(feature.exons),
  };
}

function anchoredSpans(
  parts: Span[],
  coverage: readonly Span[],
  uncertain: ReadonlySet<number> | undefined,
  reverse: boolean
): Span[] {
  const result: Span[] = [];
  for (const part of reverse ? [...parts].reverse() : parts) {
    const anchor = reverse ? part.end - 1 : part.start;
    const observed = coverage.find((span) => span.start <= anchor && anchor < span.end);
    if (!observed) break;
    let start = Math.max(part.start, observed.start);
    let end = Math.min(part.end, observed.end);
    for (const column of uncertain ?? []) {
      if (column < start || column >= end) continue;
      if (reverse) start = column + 1;
      else end = column;
    }
    if (start < end) result.push({ start, end });
    if (start !== part.start || end !== part.end) break;
  }
  return result;
}

export function projectSampleAnnotations(
  reference: Genome,
  referenceAxis: SharedSequenceAxis,
  lane: SharedAlignmentLane
): readonly SampleAnnotation[] {
  if (!reference.features?.length || !reference.sequence || !lane.alignedQuery) return [];
  const first = lane.alignedQuery.search(/[^-]/);
  if (first === -1) return [];
  const coverage = lane.coveredColumns ?? [
    { start: first, end: lane.alignedQuery.search(/[^-]-*$/) + 1 },
  ];
  const query = buildAlignmentCodingProjection(
    reference,
    {
      mode: 'gapped',
      gappedSequence: lane.alignedReference,
      alignedQuery: lane.alignedQuery,
    },
    referenceAxis
  );
  const byId = new Map(query.genome.features?.map((feature) => [feature.id, feature]));
  const annotations: SampleAnnotation[] = [];
  for (const original of reference.features) {
    const sample = byId.get(original.id);
    if (!sample) continue;
    const feature = coveredFeature(sample, query.axis, coverage);
    if (!feature) continue;
    let codons: CodonInfo[] = [];
    const refRange = codonCarrierRange(original);
    const sampleRange = codonCarrierRange(sample);
    if (refRange && sampleRange) {
      const reverse = original.direction === 'reverse';
      const parts = refRange.segments?.length
        ? refRange.segments
        : [{ start: refRange.start + 1, end: refRange.end }];
      const supported = anchoredSpans(
        projectIntervals(parts, referenceAxis),
        coverage,
        lane.uncertainLengthColumns,
        reverse
      );
      if (supported.length) {
        const referenceCodons = translateCodonCarrier(
          original,
          refRange,
          (base) => reference.sequence![base],
          reference
        ).codons;
        const sampleCodons = translateCodonCarrier(
          sample,
          sampleRange,
          (base) => query.genome.sequence![base],
          query.genome
        ).codons;
        const stop = sampleCodons.find((codon) => codon.isStop)?.residueIndex ?? Infinity;
        const projected = compareProjectedCodons({
          reference: referenceCodons,
          referenceAxis,
          query: sampleCodons.filter((codon) => codon.residueIndex! <= stop),
          queryAxis: query.axis,
          columnLength: referenceAxis.length,
          direction: reverse ? 'reverse' : 'forward',
        }).filter((codon) => codon.mutation?.kind !== 'deleted');
        const incomplete = new Set(
          projected
            .filter(
              (codon) =>
                !supported.some((span) => span.start <= codon.startBp && span.end >= codon.endBp)
            )
            .map((codon) => codon.residueIndex)
        );
        codons = projected.filter((codon) => !incomplete.has(codon.residueIndex));
      }
      const residues = new Map(codons.map((codon) => [codon.residueIndex, codon.aa]));
      const translation =
        [...residues.entries()]
          .sort(([a], [b]) => a! - b!)
          .map(([, aa]) => aa)
          .join('')
          .replace(/\*$/, '') || undefined;
      feature.qualifiers = { ...feature.qualifiers, translation };
      feature.qualifierValues = {
        ...feature.qualifierValues,
        translation: translation ? [translation] : [],
      };
    }
    annotations.push({ feature, codons });
  }
  const { laneAssignments } = assignFeatureLanes(
    annotations.map(({ feature }) => feature),
    referenceAxis.length
  );
  annotations.forEach(({ feature }, index) => {
    feature.lane = laneAssignments.get(index)!;
  });
  return annotations;
}

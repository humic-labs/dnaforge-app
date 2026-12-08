import {
  assignFeatureLanes,
  codonCarrierRange,
  compareProjectedCodons,
  translateCodonCarrier,
  projectIntronColumns,
  type SampleAnnotationBand,
  type CodonInfo,
  type IntronInfo,
  type Feature,
  type Genome,
} from '@waypoint/genome-renderer';
import { createAlignmentQueryProjection } from './alignment-coding-genome';
import type { SharedAlignmentLane, SharedSequenceAxis } from './shared-sequence-read-model';

type Span = { start: number; end: number };
type Interval = Readonly<{ start: number; end: number }>;
type FeatureLocation = Pick<Feature, 'start' | 'end' | 'segments' | 'cds' | 'exons'>;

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

function coveredGeometry(
  location: FeatureLocation,
  axis: SharedSequenceAxis,
  coverage: readonly Span[]
): FeatureLocation | null {
  const clip = (parts: readonly Interval[]) =>
    projectIntervals(parts, axis).flatMap((span) =>
      coverage.flatMap((covered) => {
        const start = Math.max(covered.start, span.start);
        const end = Math.min(covered.end, span.end);
        return start < end ? [{ start: start + 1, end }] : [];
      })
    );
  const segments = clip(
    location.segments?.length
      ? location.segments
      : [{ start: location.start + 1, end: location.end }]
  );
  if (!segments.length) return null;
  return {
    start: segments.reduce((low, part) => Math.min(low, part.start - 1), Infinity),
    end: segments.reduce((high, part) => Math.max(high, part.end), 0),
    segments,
    cds: location.cds && clip(location.cds),
    exons: location.exons && clip(location.exons),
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
): SampleAnnotationBand {
  if (!reference.features?.length || !reference.sequence || !lane.alignedQuery) return [];
  const first = lane.alignedQuery.search(/[^-]/);
  if (first === -1) return [];
  const coverage = lane.coveredColumns ?? [
    { start: first, end: lane.alignedQuery.search(/[^-]-*$/) + 1 },
  ];
  const query = createAlignmentQueryProjection(
    reference,
    referenceAxis,
    lane.alignedReference,
    lane.alignedQuery
  );
  const annotations: Array<{
    source: Feature;
    geometry: FeatureLocation;
    codons: readonly CodonInfo[];
    introns: readonly IntronInfo[];
  }> = [];
  for (const original of reference.features) {
    const location = query.projectFeature(original);
    if (!location) continue;
    const geometry = coveredGeometry(location, query.axis, coverage);
    if (!geometry) continue;
    let codons: CodonInfo[] = [];
    let introns: IntronInfo[] = [];
    const refRange = codonCarrierRange(original);
    if (refRange) {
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
      const sampleRange = query.mapRange(refRange.start, refRange.end);
      if (supported.length && sampleRange) {
        const referenceCodons = translateCodonCarrier(
          original,
          refRange,
          (base) => reference.sequence![base],
          reference
        ).codons;
        const sample = translateCodonCarrier(
          {
            direction: original.direction,
            qualifiers: location.qualifiers,
            qualifierValues: location.qualifierValues,
          },
          { ...refRange, ...sampleRange, segments: query.mapIntervals(refRange.segments) },
          (base) => query.sequence[base],
          {
            length: query.sequence.length,
            circular: reference.circular,
            geneticCode: reference.geneticCode,
            geneticCodeBasis: reference.geneticCodeBasis,
          }
        );
        const sampleCodons = sample.codons;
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
        const flanked = sample.introns.filter((intron) => {
          const n = query.axis.biologicalLength;
          const left = query.axis.bioToColumn((intron.genomicStart - 1 + n) % n);
          const right = query.axis.bioToColumn((intron.genomicEnd + 1) % n);
          if (left === null || right === null) return false;
          const covered = (start: number, end: number) =>
            coverage.some((span) => span.start <= start && span.end > end);
          const spansJunction =
            left <= right
              ? covered(left, right)
              : covered(left, query.axis.length - 1) && covered(0, right);
          const translatedAt = (column: number) =>
            codons.some((c) => c.startBp <= column && c.endBp > column);
          return spansJunction && translatedAt(left) && translatedAt(right);
        });
        introns = projectIntronColumns(
          flanked,
          query.axis.biologicalLength,
          query.axis.bioToColumn
        );
      }
    }
    annotations.push({ source: original, geometry, codons, introns });
  }
  const lanes = new Map<number, number>();
  for (const isCds of [false, true]) {
    const rows = annotations.filter(({ source }) => (source.type === 'CDS') === isCds);
    const { laneAssignments } = assignFeatureLanes(
      rows.map(({ geometry }) => geometry),
      referenceAxis.length
    );
    for (const [index, lane] of laneAssignments) lanes.set(rows[index].source.id, lane);
  }
  return annotations.map(({ source, geometry, codons, introns }) => {
    const lane = lanes.get(source.id)!;
    return {
      source,
      geometry: { ...geometry, lane, cdsLane: source.type === 'CDS' ? lane : undefined },
      codons,
      introns,
    };
  });
}

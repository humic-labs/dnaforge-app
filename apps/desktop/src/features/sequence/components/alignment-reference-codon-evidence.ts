import {
  codonCarrierRange,
  type CodonInfo,
  type CodonMutationInfo,
  type Feature,
  type Genome,
} from '@waypoint/genome-renderer';
import { codonPositionOf, codonReaderFor, projectCodingSequence } from '@waypoint/sequence-utils';
import type { SharedAlignmentLane, SharedSequenceAxis } from './shared-sequence-read-model';

type CodingIndel = NonNullable<CodonMutationInfo['codingIndels']>[number];
const indelsByLane = new WeakMap<SharedAlignmentLane, CodingIndel[]>();

function observedIndels(sample: SharedAlignmentLane): CodingIndel[] {
  const cached = indelsByLane.get(sample);
  if (cached) return cached;
  const indels: CodingIndel[] = [];
  const ref = sample.alignedReference.toUpperCase();
  const query = sample.alignedQuery.toUpperCase();
  const spans = sample.coveredColumns ?? [{ start: 0, end: ref.length }];
  let referencePosition = 0;
  let spanIndex = 0;
  let leftAnchor = -1;
  let inserted = 0;
  let deleted = 0;
  for (let col = 0; col < ref.length; col++) {
    const r = ref[col],
      q = query[col];
    if (r !== '-') referencePosition++;
    while (spanIndex < spans.length && spans[spanIndex].end <= col) spanIndex++;
    const covered = spanIndex < spans.length && spans[spanIndex].start <= col;
    if (
      !covered ||
      sample.uncertainLengthColumns?.has(col) ||
      !/^[ACGT-]$/.test(r) ||
      !/^[ACGTRYSWKMBDHVN-]$/.test(q)
    ) {
      leftAnchor = -1;
      inserted = deleted = 0;
      continue;
    }
    if (r === '-' || q === '-') {
      if (r !== '-') deleted++;
      if (q !== '-') inserted++;
      continue;
    }
    if (leftAnchor >= 0 && inserted !== deleted && !(inserted && deleted)) {
      indels.push({
        delta: inserted - deleted,
        referenceStart: inserted ? leftAnchor : leftAnchor + 1,
        referenceEnd: inserted ? referencePosition : referencePosition - 1,
      });
    }
    leftAnchor = referencePosition;
    inserted = deleted = 0;
  }
  indelsByLane.set(sample, indels);
  return indels;
}

function codingFrameshifts(
  sample: SharedAlignmentLane,
  positions: readonly number[],
  frameOffset: number
) {
  const edits = new Map<number, CodingIndel[]>();
  const observed = observedIndels(sample).filter((edit) => edit.delta % 3 !== 0);
  if (!observed.length) return edits;
  const offsetByBp = new Map(positions.map((bp, i) => [bp + 1, i]));
  for (const edit of observed) {
    const start = offsetByBp.get(edit.referenceStart);
    const end = offsetByBp.get(edit.referenceEnd);
    if (
      start === undefined ||
      end === undefined ||
      Math.abs(end - start) !== edit.referenceEnd - edit.referenceStart
    )
      continue;
    const firstAffected = edit.delta > 0 ? Math.max(start, end) : Math.min(start, end);
    const residue = 1 + Math.floor((firstAffected - frameOffset) / 3);
    if (residue < 1) continue;
    const events = edits.get(residue);
    if (events) events.push(edit);
    else edits.set(residue, [edit]);
  }
  return edits;
}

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
  const events = codingFrameshifts(
    sample,
    observed.genomicCoordinateMap,
    observed.codonStartOffset
  );
  const continuedFrom = new Map<number, number>();
  const unresolvedPhase = new Set<number>();
  type UncertainFrame = {
    frameUncertainFromResidue: number;
    frameUncertaintyReason: NonNullable<CodonMutationInfo['frameUncertaintyReason']>;
  };
  const coveredUncertain = new Map<number, UncertainFrame>();
  if (events.size) {
    const deletedBases = new Set<number>();
    for (const edit of observedIndels(sample)) {
      if (edit.delta >= 0) continue;
      for (let bp = edit.referenceStart; bp <= edit.referenceEnd; bp++) deletedBases.add(bp - 1);
    }
    const isCovered = (column: number | null) =>
      column !== null &&
      (!sample.coveredColumns ||
        sample.coveredColumns.some((span) => span.start <= column && column < span.end));
    let uncertainty: UncertainFrame | undefined;
    let delta = 0;
    let origin: number | undefined;
    for (let residue = 1; residue <= observed.proteinLength; residue++) {
      const offset = observed.codonStartOffset + (residue - 1) * 3;
      const edits = events.get(residue);
      if (delta === 0 && !edits) continue;
      const columns = observed.genomicCoordinateMap.slice(offset, offset + 3).map(axis.bioToColumn);
      const covered = columns.every(isCovered);
      if (!uncertainty) {
        let reason: UncertainFrame['frameUncertaintyReason'] | undefined;
        for (const [j, column] of columns.entries()) {
          const bp = observed.genomicCoordinateMap[offset + j];
          const prev = observed.genomicCoordinateMap[offset + j - 1];
          if (column === null || !isCovered(column)) {
            reason = 'missing-coverage';
            break;
          }
          const previousColumn = Math.abs(prev - bp) === 1 ? axis.bioToColumn(prev) : null;
          if (previousColumn !== null) {
            for (
              let i = Math.min(previousColumn, column) + 1;
              i < Math.max(previousColumn, column);
              i++
            ) {
              if (sample.uncertainLengthColumns?.has(i)) reason = 'base-or-gap';
              else if (!isCovered(i)) reason = 'missing-coverage';
              if (reason) break;
            }
          }
          if (reason) break;
          if (sample.uncertainLengthColumns?.has(column)) reason = 'base-or-gap';
          else if (sample.alignedQuery[column] === '-' && !deletedBases.has(bp))
            reason = 'unresolved-gap';
          if (reason) break;
        }
        if (reason)
          uncertainty = { frameUncertainFromResidue: residue, frameUncertaintyReason: reason };
      }
      if (uncertainty) {
        unresolvedPhase.add(residue);
        if (covered) coveredUncertain.set(residue, uncertainty);
        continue;
      }
      if (delta % 3 !== 0) {
        if (origin !== undefined) continuedFrom.set(residue, origin);
        else unresolvedPhase.add(residue);
      }
      if (edits) {
        if (delta % 3 === 0) origin = residue;
        for (const edit of edits) delta += edit.delta;
        if (delta % 3 === 0) {
          origin = undefined;
          delta = 0;
        }
      }
    }
  }
  return codons.map((codon) => {
    if (!codon.residueIndex || !/^[ACGT]{3}$/.test(codon.codon)) return codon;
    const codingIndels = events.get(codon.residueIndex);
    const frameshiftFromResidue = continuedFrom.get(codon.residueIndex);
    if (codingIndels || frameshiftFromResidue !== undefined) {
      return {
        ...codon,
        mutation: {
          kind: 'frameshifted',
          ...(codingIndels ? { codingIndels } : { frameshiftFromResidue }),
          referenceCodons: [{ codon: codon.codon, aa: codon.aa, residueIndex: codon.residueIndex }],
          frameShifted: true,
          prematureStop: false,
          stopLost: false,
        },
      };
    }
    if (unresolvedPhase.has(codon.residueIndex)) {
      const uncertainty = coveredUncertain.get(codon.residueIndex);
      if (!uncertainty) return codon;
      return {
        ...codon,
        mutation: {
          kind: 'unknown',
          ...uncertainty,
          referenceCodons: [{ codon: codon.codon, aa: codon.aa, residueIndex: codon.residueIndex }],
          frameShifted: false,
          prematureStop: false,
          stopLost: false,
        },
      };
    }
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

import type { Mutation } from '../types';
import {
  adjustAnnotationsForDelete,
  adjustAnnotationsForInsert,
  type Annotation,
  type SequenceEditMarkerRange,
  type SequenceEditSubstitutionRange,
} from '@waypoint/sequence-utils';

interface ApplyResult {
  sequence: string;
  annotations: Annotation[];
}

export interface MutationEditLineage {
  draftSequence: string;
  insertedRanges: SequenceEditMarkerRange[];
  deletedRanges: SequenceEditMarkerRange[];
  substitutedRanges: SequenceEditSubstitutionRange[];
}

function substitutionRefLength(mutation: Mutation): number {
  return mutation.referenceBase.length || mutation.length || mutation.alternateBase.length || 1;
}

function deletionLength(mutation: Mutation): number {
  return mutation.length || mutation.referenceBase.length || 1;
}

function pushMergedRange(ranges: SequenceEditMarkerRange[], start: number, end: number): void {
  const prev = ranges[ranges.length - 1];
  if (prev && prev.end === start) {
    prev.end = end;
    return;
  }
  ranges.push({ start, end });
}

function pushMergedSubstitutionRange(
  ranges: SequenceEditSubstitutionRange[],
  start: number,
  end: number,
  original: string
): void {
  const prev = ranges[ranges.length - 1];
  if (prev && prev.end === start) {
    prev.end = end;
    prev.original += original;
    return;
  }
  ranges.push({ start, end, original });
}

function fullReplacementLineage(
  baselineSequence: string,
  cleanSequence: string
): MutationEditLineage {
  const draftSequence = `${baselineSequence}${cleanSequence}`;
  return {
    draftSequence,
    insertedRanges:
      cleanSequence.length > 0
        ? [{ start: baselineSequence.length, end: draftSequence.length }]
        : [],
    deletedRanges:
      baselineSequence.length > 0 ? [{ start: 0, end: baselineSequence.length }] : [],
    substitutedRanges: [],
  };
}

export function buildMutationEditLineage(
  baselineSequence: string,
  cleanSequence: string,
  mutations: Mutation[]
): MutationEditLineage {
  if (mutations.length === 0) {
    return {
      draftSequence: baselineSequence,
      insertedRanges: [],
      deletedRanges: [],
      substitutedRanges: [],
    };
  }
  const sorted = [...mutations].sort(
    (a, b) =>
      a.position - b.position || (a.type === 'insertion' ? -1 : b.type === 'insertion' ? 1 : 0)
  );

  let baselineCursor = 0;
  let draftLength = 0;
  let cleanPreview = '';
  const draftParts: string[] = [];
  const insertedRanges: SequenceEditMarkerRange[] = [];
  const deletedRanges: SequenceEditMarkerRange[] = [];
  const substitutedRanges: SequenceEditSubstitutionRange[] = [];

  for (const mutation of sorted) {
    const pos0 = mutation.position - 1;
    if (pos0 < baselineCursor || pos0 < 0 || pos0 > baselineSequence.length) {
      return fullReplacementLineage(baselineSequence, cleanSequence);
    }
    if (pos0 > baselineCursor) {
      const unchanged = baselineSequence.slice(baselineCursor, pos0);
      draftParts.push(unchanged);
      cleanPreview += unchanged;
      draftLength += unchanged.length;
      baselineCursor = pos0;
    }

    switch (mutation.type) {
      case 'insertion': {
        const insertBases = mutation.alternateBase;
        if (insertBases.length > 0) {
          pushMergedRange(insertedRanges, draftLength, draftLength + insertBases.length);
          draftParts.push(insertBases);
          cleanPreview += insertBases;
          draftLength += insertBases.length;
        }
        break;
      }
      case 'deletion': {
        const delEnd = Math.min(pos0 + deletionLength(mutation), baselineSequence.length);
        const deleted = baselineSequence.slice(pos0, delEnd);
        if (deleted.length > 0) {
          pushMergedRange(deletedRanges, draftLength, draftLength + deleted.length);
          draftParts.push(deleted);
          draftLength += deleted.length;
        }
        baselineCursor = delEnd;
        break;
      }
      case 'substitution': {
        const refEnd = Math.min(pos0 + substitutionRefLength(mutation), baselineSequence.length);
        const refSlice = baselineSequence.slice(pos0, refEnd);
        const altSlice = mutation.alternateBase;
        const sharedLen = Math.min(refSlice.length, altSlice.length);
        if (sharedLen > 0) {
          const altShared = altSlice.slice(0, sharedLen);
          const refShared = refSlice.slice(0, sharedLen);
          pushMergedSubstitutionRange(
            substitutedRanges,
            draftLength,
            draftLength + sharedLen,
            refShared
          );
          draftParts.push(altShared);
          cleanPreview += altShared;
          draftLength += sharedLen;
        }
        if (altSlice.length > sharedLen) {
          const extraAlt = altSlice.slice(sharedLen);
          pushMergedRange(insertedRanges, draftLength, draftLength + extraAlt.length);
          draftParts.push(extraAlt);
          cleanPreview += extraAlt;
          draftLength += extraAlt.length;
        } else if (refSlice.length > sharedLen) {
          const extraRef = refSlice.slice(sharedLen);
          pushMergedRange(deletedRanges, draftLength, draftLength + extraRef.length);
          draftParts.push(extraRef);
          draftLength += extraRef.length;
        }
        baselineCursor = refEnd;
        break;
      }
    }
  }

  if (baselineCursor < baselineSequence.length) {
    const tail = baselineSequence.slice(baselineCursor);
    draftParts.push(tail);
    cleanPreview += tail;
  }

  if (cleanPreview !== cleanSequence) {
    return fullReplacementLineage(baselineSequence, cleanSequence);
  }

  return {
    draftSequence: draftParts.join(''),
    insertedRanges,
    deletedRanges,
    substitutedRanges,
  };
}

export function applyMutationsToSequence(
  sequence: string,
  annotations: Annotation[],
  mutations: Mutation[]
): ApplyResult {
  if (mutations.length === 0) {
    return { sequence, annotations: [...annotations] };
  }
  const sorted = [...mutations].sort(
    (a, b) =>
      b.position - a.position || (a.type === 'insertion' ? 1 : b.type === 'insertion' ? -1 : 0)
  );

  let seq = sequence;
  let anns = [...annotations];

  for (const mutation of sorted) {
    const pos0 = mutation.position - 1;

    switch (mutation.type) {
      case 'substitution': {
        const refLen = substitutionRefLength(mutation);
        const altLen = mutation.alternateBase.length;
        if (altLen > refLen) {
          anns = adjustAnnotationsForInsert(anns, pos0 + refLen, altLen - refLen, seq.length);
        } else if (altLen < refLen) {
          anns = adjustAnnotationsForDelete(anns, pos0 + altLen, pos0 + refLen, seq.length);
        }
        seq = seq.slice(0, pos0) + mutation.alternateBase + seq.slice(pos0 + refLen);
        break;
      }
      case 'insertion': {
        const insertBases = mutation.alternateBase;
        anns = adjustAnnotationsForInsert(anns, pos0, insertBases.length, seq.length);
        seq = seq.slice(0, pos0) + insertBases + seq.slice(pos0);
        break;
      }
      case 'deletion': {
        const deleteLen = deletionLength(mutation);
        anns = adjustAnnotationsForDelete(anns, pos0, pos0 + deleteLen, seq.length);
        seq = seq.slice(0, pos0) + seq.slice(pos0 + deleteLen);
        break;
      }
    }
  }

  return { sequence: seq, annotations: anns };
}

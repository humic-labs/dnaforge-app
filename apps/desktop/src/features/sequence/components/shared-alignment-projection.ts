import { applyAlignmentGaps } from '@waypoint/sequence-utils';
import type { CoordinateSpace } from '@waypoint/workspace-editor';
import type { ChromatogramLaneOptions } from '../tracks/chromatogram-lane';
import type { SharedAlignmentLane } from './shared-sequence-read-model';

export interface AlignmentProjectionTrack {
  readonly id: string;
  readonly label: string;
  readonly referenceOffset?: number;
  readonly sanger?: ChromatogramLaneOptions;
  readonly alignedReference: string;
  readonly alignedQuery: string;
}

export interface SharedAlignmentProjection {
  readonly coordinateSpace: CoordinateSpace;
  readonly lanes: ReadonlyArray<SharedAlignmentLane>;
  readonly selectedTrackId: string;
  projectTrackColumn(trackId: string, column: number): number | null;
}

export function buildSharedAlignmentProjection(
  reference: string,
  tracks: ReadonlyArray<AlignmentProjectionTrack>,
  selectedTrackId?: string | null
): SharedAlignmentProjection | null {
  if (!reference || tracks.length === 0) return null;
  const normalizedReference = reference.toUpperCase();
  const parsed = tracks.map((track) => {
    const alignedReference = track.alignedReference;
    const alignedQuery = track.sanger?.sequence
      ? applyAlignmentGaps(track.alignedQuery, track.sanger.sequence)
      : track.alignedQuery;
    const ungappedReference = alignedReference.replace(/-/g, '').toUpperCase();
    const doubled = normalizedReference + normalizedReference;
    const offset =
      track.referenceOffset ??
      (ungappedReference === normalizedReference ? 0 : doubled.indexOf(ungappedReference));
    if (
      !ungappedReference ||
      alignedReference.length !== alignedQuery.length ||
      offset < 0 ||
      offset >= reference.length ||
      ungappedReference.length > reference.length ||
      doubled.slice(offset, offset + ungappedReference.length) !== ungappedReference ||
      (track.referenceOffset === undefined &&
        ungappedReference !== normalizedReference &&
        doubled.indexOf(ungappedReference, offset + 1) >= 0 &&
        doubled.indexOf(ungappedReference, offset + 1) < reference.length)
    )
      return null;
    const insertions: string[][] = Array.from({ length: reference.length + 1 }, () => []);
    const bases: string[] = Array(reference.length).fill('-');
    const boundaryByColumn = new Int32Array(alignedReference.length);
    const insertionIndexByColumn = new Int32Array(alignedReference.length).fill(-1);
    let virtual = offset;
    for (let column = 0; column < alignedReference.length; column += 1) {
      const boundary =
        virtual === reference.length &&
        offset + ungappedReference.length <= reference.length &&
        alignedReference[column] === '-'
          ? reference.length
          : virtual % reference.length;
      boundaryByColumn[column] = boundary;
      if (alignedReference[column] === '-') {
        insertionIndexByColumn[column] = insertions[boundary].length;
        insertions[boundary].push(alignedQuery[column]);
      } else {
        bases[boundary] = alignedQuery[column];
        virtual += 1;
      }
    }
    return { track, insertions, bases, boundaryByColumn, insertionIndexByColumn };
  });
  if (parsed.some((track) => track === null)) return null;
  const rows = parsed.filter((track): track is NonNullable<typeof track> => track !== null);
  const insertionWidths = Array.from({ length: reference.length + 1 }, (_, boundary) =>
    Math.max(...rows.map((row) => row.insertions[boundary].length))
  );
  const boundaryStart = new Int32Array(reference.length + 1);
  const referenceColumns: string[] = [];
  for (let boundary = 0; boundary <= reference.length; boundary += 1) {
    boundaryStart[boundary] = referenceColumns.length;
    for (let i = 0; i < insertionWidths[boundary]; i += 1) referenceColumns.push('-');
    if (boundary < reference.length) referenceColumns.push(reference[boundary]);
  }
  const sharedReference = referenceColumns.join('');
  const isLeadingOverhang = (row: (typeof rows)[number], boundary: number) =>
    boundary === 0 && row.boundaryByColumn[0] === 0;
  const lanes: SharedAlignmentLane[] = rows.map((row) => {
    const queryColumns: string[] = [];
    for (let boundary = 0; boundary <= reference.length; boundary += 1) {
      const inserted = row.insertions[boundary].join('');
      const width = insertionWidths[boundary];
      queryColumns.push(
        isLeadingOverhang(row, boundary)
          ? inserted.padStart(width, '-')
          : inserted.padEnd(width, '-')
      );
      if (boundary < reference.length) queryColumns.push(row.bases[boundary]);
    }
    return {
      id: `alignment-query-${row.track.id}`,
      kind: 'alignment',
      sanger: row.track.sanger,
      label: row.track.label,
      alignedReference: sharedReference,
      alignedQuery: queryColumns.join(''),
    };
  });
  const selected = rows.find((row) => row.track.id === selectedTrackId) ?? rows[0];
  const selectedIndex = rows.indexOf(selected);
  return {
    coordinateSpace: {
      mode: 'gapped',
      gappedSequence: sharedReference,
      alignedQuery: lanes[selectedIndex].alignedQuery,
    },
    lanes,
    selectedTrackId: selected.track.id,
    projectTrackColumn: (trackId, column) => {
      const row = rows.find((candidate) => candidate.track.id === trackId);
      if (
        !row ||
        !Number.isInteger(column) ||
        column < 0 ||
        column >= row.boundaryByColumn.length
      ) {
        return null;
      }
      const boundary = row.boundaryByColumn[column];
      const insertionIndex = row.insertionIndexByColumn[column];
      if (insertionIndex < 0) return boundaryStart[boundary] + insertionWidths[boundary];
      const left = isLeadingOverhang(row, boundary)
        ? insertionWidths[0] - row.insertions[0].length
        : 0;
      return boundaryStart[boundary] + left + insertionIndex;
    },
  };
}

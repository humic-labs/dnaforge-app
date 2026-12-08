import { applyAlignmentGaps, DNA_ALPHABET, IUPAC_EXPANSION } from '@waypoint/sequence-utils';
import type { CoordinateSpace } from '@waypoint/workspace-editor';
import type { ChromatogramLaneOptions } from '../tracks/chromatogram-lane';
import type { AlignmentSample } from '../../../shared/alignment-sample';
import type { SharedAlignmentLane } from './shared-sequence-read-model';

export interface AlignmentProjectionTrack {
  readonly sample?: AlignmentSample;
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

interface ProjectedRead {
  readonly lane: SharedAlignmentLane;
  readonly start: number;
  readonly end: number;
  readonly visible: boolean;
}

const voteUnits = 12;
const ambiguityCodes = new Map(
  Object.entries(IUPAC_EXPANSION)
    .filter(([code]) => code !== 'U')
    .map(([code, bases]) => [bases, code])
);

function sampleConsensus(reads: readonly ProjectedRead[]) {
  const columns: string[] = [];
  const uncertainLengthColumns = new Set<number>();
  const coveredColumns: { start: number; end: number }[] = [];
  for (let column = 0; column < reads[0].lane.alignedQuery.length; column++) {
    const votes: Record<string, number> = { A: 0, C: 0, G: 0, T: 0 };
    let gaps = 0;
    let baseCalls = 0;
    for (const { lane, start, end } of reads) {
      if (
        start < 0 ||
        (start <= end ? column < start || column > end : column > end && column < start)
      )
        continue;
      const call = lane.alignedQuery[column].toUpperCase();
      if (call === '-') {
        gaps++;
      } else {
        baseCalls++;
        const bases = IUPAC_EXPANSION[call];
        if (bases && bases.length < 4) {
          for (const base of bases) votes[base] += voteUnits / bases.length;
        }
      }
    }
    if (gaps || baseCalls) {
      const last = coveredColumns[coveredColumns.length - 1];
      if (last?.end === column) last.end++;
      else coveredColumns.push({ start: column, end: column + 1 });
    }
    if (gaps > 0 && gaps === baseCalls) uncertainLengthColumns.add(column);
    const best = Math.max(...Object.values(votes));
    if (!baseCalls || gaps > baseCalls) columns.push('-');
    else if (gaps === baseCalls || best === 0) columns.push('N');
    else
      columns.push(
        ambiguityCodes.get(DNA_ALPHABET.filter((base) => votes[base] === best).join('')) ?? 'N'
      );
  }
  return { alignedQuery: columns.join(''), coveredColumns, uncertainLengthColumns };
}

export function buildSharedAlignmentProjection(
  reference: string,
  tracks: ReadonlyArray<AlignmentProjectionTrack>,
  selectedTrackId?: string | null,
  visibleTrackIds?: ReadonlySet<string>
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
    const secondOffset = doubled.indexOf(ungappedReference, offset + 1);
    if (
      (track.referenceOffset === undefined &&
        secondOffset >= 0 &&
        secondOffset < reference.length) ||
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
    return { track, alignedQuery, insertions, bases, boundaryByColumn, insertionIndexByColumn };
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
  const displayColumn = (row: (typeof rows)[number], column: number) => {
    const boundary = row.boundaryByColumn[column];
    const insertionIndex = row.insertionIndexByColumn[column];
    if (insertionIndex < 0) return boundaryStart[boundary] + insertionWidths[boundary];
    const left = isLeadingOverhang(row, boundary)
      ? insertionWidths[0] - row.insertions[0].length
      : 0;
    return boundaryStart[boundary] + left + insertionIndex;
  };
  const reads: ProjectedRead[] = rows.map((row) => {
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
    const firstBase = row.alignedQuery.search(/[^-]/);
    const lastBase = row.alignedQuery.search(/[^-]-*$/);
    const start = firstBase < 0 ? -1 : displayColumn(row, firstBase);
    const end = lastBase < 0 ? -1 : displayColumn(row, lastBase);
    const coveredColumns =
      start < 0
        ? []
        : start <= end
          ? [{ start, end: end + 1 }]
          : [
              { start: 0, end: end + 1 },
              { start, end: sharedReference.length },
            ];
    return {
      start,
      end,
      visible: visibleTrackIds?.has(row.track.id) ?? true,
      lane: {
        coveredColumns,
        sample: row.track.sample,
        id: `alignment-query-${row.track.id}`,
        kind: 'alignment',
        sanger: row.track.sanger,
        label: row.track.label,
        alignedReference: sharedReference,
        alignedQuery: queryColumns.join(''),
      },
    };
  });
  const groups = new Map<string, ProjectedRead[]>();
  for (const read of reads) {
    const key = read.lane.sample ? `sample:${read.lane.sample.id}` : read.lane.id;
    const members = groups.get(key);
    if (members) members.push(read);
    else groups.set(key, [read]);
  }
  const lanes: SharedAlignmentLane[] = [];
  for (const members of groups.values()) {
    const visible = members.filter((read) => read.visible);
    if (!visible.length) continue;
    const { sample } = members[0].lane;
    if (sample && members.length > 1) {
      lanes.push({
        id: `alignment-consensus-${sample.id}`,
        kind: 'alignment',
        label: 'Consensus',
        sample,
        isConsensus: true,
        alignedReference: sharedReference,
        ...sampleConsensus(members),
      });
      lanes.push(...visible.map(({ lane }) => ({ ...lane, sourceForConsensus: true as const })));
    } else {
      lanes.push(...visible.map(({ lane }) => lane));
    }
  }
  const selectedIndex = rows.findIndex(
    (row, i) => row.track.id === selectedTrackId && reads[i].visible
  );
  const selected = selectedIndex < 0 ? reads.findIndex((read) => read.visible) : selectedIndex;
  if (selected < 0) return null;
  return {
    coordinateSpace: {
      mode: 'gapped',
      gappedSequence: sharedReference,
      alignedQuery: reads[selected].lane.alignedQuery,
    },
    lanes,
    selectedTrackId: rows[selected].track.id,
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
      return displayColumn(row, column);
    },
  };
}

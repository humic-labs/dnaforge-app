import type { TrackInstance, TrackStack } from '@waypoint/genome-data';
import type { Genome } from '@waypoint/genome-renderer';
import { isAlignmentPadding, type TraceData } from '@waypoint/sequence-utils';
import type { CoordinateSpace } from '@waypoint/workspace-editor';
import type { AlignmentSample } from '../../../shared/alignment-sample';
import { detectMixedCall, validateTraceQuality } from '../../trace/public';
import type { ChromatogramLaneOptions } from '../tracks/chromatogram-lane';

export interface SharedSequenceAxis {
  readonly length: number;
  readonly biologicalLength: number;
  bioToColumn(position: number): number | null;
  columnToBio(column: number): number | null;
}

export interface SharedAlignmentLane {
  readonly sample?: AlignmentSample;
  readonly isConsensus?: true;
  readonly sourceForConsensus?: true;
  readonly firstCallColumn?: number;
  readonly variantCoveredColumns?: ReadonlyArray<{ readonly start: number; readonly end: number }>;
  readonly uncertainLengthColumns?: ReadonlySet<number>;
  readonly coveredColumns?: ReadonlyArray<{ readonly start: number; readonly end: number }>;
  readonly id: string;
  readonly kind: 'alignment';
  readonly label: string;
  readonly alignedReference: string;
  readonly alignedQuery: string;
  readonly sanger?: ChromatogramLaneOptions;
}

export interface SharedSangerLane {
  readonly nativeReadId?: string;
  readonly gain?: number;
  readonly sample?: AlignmentSample;
  readonly id: string;
  readonly kind: 'sanger';
  readonly gapped?: boolean;
  readonly label: string;
  readonly trace: TraceData;
  readonly sequence: string;
  readonly quality?: ReadonlyArray<number>;
  readonly baseToColumn: ReadonlyArray<number>;
  readonly mutationColumns: ReadonlyArray<number>;
  readonly insertionColumns?: ReadonlyArray<number>;
  readonly paddingColumns?: ReadonlyArray<number>;
  readonly deletionColumns: ReadonlyArray<number>;
  readonly cycleLength?: number;
  readonly sourcePeakPositions?: ReadonlyArray<number>;
  readonly sourceBaseIndices?: ReadonlyArray<number>;
  readonly mixedCalls?: ReadonlyMap<number, string>;
}

export type SharedSequenceReadLane = (SharedAlignmentLane | SharedSangerLane) & {
  readonly sourceLaneId?: string;
};

export interface SharedSequenceReadScene {
  readonly genome: Genome;
  readonly axis: SharedSequenceAxis;
  readonly lanes: ReadonlyArray<SharedSequenceReadLane>;
}

function trackReadSourceLaneId(
  track: Extract<TrackInstance, { kind: 'alignment-row' | 'consensus' | 'sanger' }>,
  documentId: string
) {
  if (track.kind === 'consensus') return 'alignment-consensus-' + track.sourceId;
  if (track.kind === 'sanger' && track.projection === 'read-bases') return 'sanger-direct-' + documentId;
  if (track.kind === 'sanger' && track.projection === 'reference-bases') return 'sanger-attached-' + track.sourceId;
  return 'alignment-query-' + track.sourceId;
}

export function bindSequenceReadScene(scene: SharedSequenceReadScene, documentId: string) {
  const sources = new Map(scene.lanes.map(lane => [lane.id, lane]));
  let previous = scene;
  let bindings = new Map<string, SharedSequenceReadLane>();
  return (stack?: TrackStack): SharedSequenceReadScene => {
    if (!stack) return scene;
    const next = new Map<string, SharedSequenceReadLane>();
    const lanes: SharedSequenceReadLane[] = [];
    for (const track of stack) {
      if (track.kind !== 'sanger' && track.kind !== 'alignment-row' && track.kind !== 'consensus') continue;
      const source = sources.get(trackReadSourceLaneId(track, documentId)) ?? sources.get(track.sourceId);
      if (!source) continue;
      const old = bindings.get(track.id);
      const gain = track.kind === 'sanger' ? track.gain : undefined;
      const reuse = old?.sourceLaneId === source.id && old.label === track.label &&
        (old.kind !== 'sanger' || old.gain === gain);
      const lane = reuse ? old : {
        ...source, id: track.id, label: track.label, sourceLaneId: source.id,
        ...(source.kind === 'sanger' ? { gain, nativeReadId: source.id } : {}),
      };
      next.set(track.id, lane);
      lanes.push(lane);
    }
    bindings = next;
    if (lanes.length !== previous.lanes.length || lanes.some((lane, i) => lane !== previous.lanes[i])) {
      previous = { ...scene, lanes };
    }
    return previous;
  };
}

export interface SharedSequenceReadSceneInput {
  readonly genome: Genome;
  readonly documentId: string;
  readonly coordinateSpace?: CoordinateSpace;
  readonly alignmentLanes?: ReadonlyArray<SharedAlignmentLane>;
  readonly directRead?: {
    readonly trace: TraceData;
    readonly sequence: string;
    readonly quality?: ReadonlyArray<number>;
  };
  readonly attachedReads?: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly laneOptions: ChromatogramLaneOptions;
  }>;
}

export function buildSharedSequenceAxis(
  sequence: string,
  coordinateSpace?: CoordinateSpace
): SharedSequenceAxis {
  const biologicalLength = sequence.length;
  if (coordinateSpace?.mode !== 'gapped') {
    return {
      length: biologicalLength,
      biologicalLength,
      bioToColumn: (position) =>
        Number.isInteger(position) && position >= 0 && position < biologicalLength
          ? position
          : null,
      columnToBio: (column) =>
        Number.isInteger(column) && column >= 0 && column < biologicalLength ? column : null,
    };
  }

  const reference = coordinateSpace.gappedSequence;
  const query = coordinateSpace.alignedQuery;
  if (!reference || !query || reference.length !== query.length) {
    throw new Error('Alignment reference and query must have matching nonempty columns');
  }
  if (reference.replace(/-/g, '').toUpperCase() !== sequence.toUpperCase()) {
    throw new Error('Alignment reference does not match the open reference sequence');
  }

  const bioToColumn = new Int32Array(biologicalLength);
  const columnToBio = new Int32Array(reference.length).fill(-1);
  let bioPosition = 0;
  for (let column = 0; column < reference.length; column += 1) {
    if (reference[column] === '-') continue;
    bioToColumn[bioPosition] = column;
    columnToBio[column] = bioPosition;
    bioPosition += 1;
  }

  return {
    length: reference.length,
    biologicalLength,
    bioToColumn: (position) =>
      Number.isInteger(position) && position >= 0 && position < biologicalLength
        ? bioToColumn[position]
        : null,
    columnToBio: (column) =>
      Number.isInteger(column) && column >= 0 && column < reference.length
        ? columnToBio[column] < 0
          ? null
          : columnToBio[column]
        : null,
  };
}

function projectFeatureIntervals(
  intervals: ReadonlyArray<{ start: number; end: number }> | undefined,
  axis: SharedSequenceAxis
): Array<{ start: number; end: number }> | undefined {
  return intervals?.flatMap((interval) => {
    const start = axis.bioToColumn(interval.start - 1);
    const last = axis.bioToColumn(interval.end - 1);
    return start === null || last === null ? [] : [{ start: start + 1, end: last + 1 }];
  });
}

function requireAlignmentColumns(value: string | undefined): string {
  if (!value) throw new Error('Alignment reference and query must have matching nonempty columns');
  return value;
}

function remapVirtualColumn(column: number, axis: SharedSequenceAxis): number {
  if (axis.length === axis.biologicalLength) return column;
  const cycle = Math.floor(column / axis.biologicalLength);
  const biologicalPosition =
    ((column % axis.biologicalLength) + axis.biologicalLength) % axis.biologicalLength;
  const mapped = axis.bioToColumn(biologicalPosition);
  if (mapped === null) {
    throw new Error(`Read column ${column} is outside the reference`);
  }
  return cycle * axis.length + mapped;
}

export function alignedTraceColumns(
  lane: Pick<SharedAlignmentLane, 'alignedQuery' | 'alignedReference' | 'firstCallColumn'>,
  calls: string
) {
  const { alignedReference: reference, alignedQuery: query } = lane;
  const first = lane.firstCallColumn ?? query.search(/[^-]/);
  const start = first === -1 ? 0 : first;
  if (
    reference.length !== query.length ||
    (first !== -1 &&
      (!Number.isInteger(first) || first < 0 || first >= query.length || query[first] === '-'))
  )
    throw new Error('Trace row has an invalid alignment axis or first called column.');
  const baseToColumn: number[] = [];
  const mutationColumns: number[] = [];
  const insertionColumns: number[] = [];
  const deletionColumns: number[] = [];
  let firstAnchor = -1;
  let lastAnchor = -1;
  for (let offset = 0; offset < query.length; offset++) {
    const virtual = start + offset;
    const column = virtual % query.length;
    const q = query[column].toUpperCase();
    if (q === '-') continue;
    if (q !== calls[baseToColumn.length]?.toUpperCase())
      throw new Error('Trace calls do not match the aligned row in peak order.');
    baseToColumn.push(virtual);
    const r = reference[column].toUpperCase();
    if (r === '-') continue;
    if (firstAnchor < 0) firstAnchor = virtual;
    lastAnchor = virtual;
    if (q !== r && q !== 'N' && r !== 'N') mutationColumns.push(virtual);
  }
  if (baseToColumn.length !== calls.length)
    throw new Error('Trace call count does not match the aligned row.');
  const paddingColumns: number[] = [];
  const firstPeak = baseToColumn[0] ?? 0;
  const lastPeak = baseToColumn.at(-1) ?? 0;
  for (let virtual = firstPeak + 1; virtual < lastPeak; virtual++) {
    const column = virtual % query.length;
    if (isAlignmentPadding(reference[column], query[column])) paddingColumns.push(virtual);
    if (virtual <= firstAnchor || virtual >= lastAnchor) continue;
    if (reference[column] === '-' && query[column] !== '-') insertionColumns.push(virtual);
    if (reference[column] !== '-' && query[column] === '-') deletionColumns.push(virtual);
  }
  return { baseToColumn, mutationColumns, insertionColumns, deletionColumns, paddingColumns };
}

function sangerLane(
  id: string,
  label: string,
  options: ChromatogramLaneOptions,
  axis: SharedSequenceAxis,
  aligned?: SharedAlignmentLane
): SharedSangerLane {
  const peakCount = options.trace.peakPositions.length;
  const sequence = options.sequence ?? '';
  if (
    (options.baseToColumn && options.baseToColumn.length !== peakCount) ||
    (sequence && sequence.length !== peakCount)
  ) {
    throw new Error(`Sanger read ${label} has inconsistent called-base and peak counts`);
  }
  validateTraceQuality(options.quality, peakCount);
  const mixedCalls = new Map<number, string>();
  options.trace.peakPositions.forEach((sample, index) => {
    const call = detectMixedCall(options.trace.channels, sample, options.iupacThreshold);
    if (call.iupacCode !== call.dominant) mixedCalls.set(index, call.iupacCode);
    else if (/^[NRYSWKMBDHV]$/i.test(sequence[index] ?? '')) mixedCalls.set(index, sequence[index]);
  });
  const positions = aligned
    ? alignedTraceColumns(aligned, sequence)
    : {
        baseToColumn: Array.from({ length: peakCount }, (_, i) =>
          remapVirtualColumn(options.baseToColumn?.[i] ?? i, axis)
        ),
        mutationColumns: (options.mutationColumns ?? []).map((column) =>
          remapVirtualColumn(column, axis)
        ),
        insertionColumns: [],
        deletionColumns: (options.deletionColumns ?? []).map((column) =>
          remapVirtualColumn(column, axis)
        ),
      };
  return {
    id,
    kind: 'sanger',
    gapped: !!aligned,
    label,
    trace: options.trace,
    sequence,
    quality: options.quality,
    ...positions,
    mixedCalls,
    sourceBaseIndices: options.sourceBaseIndices,
    sourcePeakPositions: options.sourcePeakPositions ?? options.trace.peakPositions,
    cycleLength:
      options.cycleLength || (aligned && (positions.baseToColumn.at(-1) ?? 0) >= axis.length)
        ? axis.length
        : undefined,
  };
}

export function buildSharedSequenceReadScene(
  input: SharedSequenceReadSceneInput
): SharedSequenceReadScene {
  const {
    genome,
    documentId,
    coordinateSpace,
    alignmentLanes,
    directRead,
    attachedReads = [],
  } = input;
  if (!genome.sequence || genome.sequence.length !== genome.length) {
    throw new Error('Shared read viewer requires a complete ordinary reference sequence');
  }
  const axis = buildSharedSequenceAxis(genome.sequence, coordinateSpace);
  const alignmentSpace = coordinateSpace?.mode === 'gapped' ? coordinateSpace : null;
  const gappedReference = alignmentSpace
    ? requireAlignmentColumns(alignmentSpace.gappedSequence)
    : null;
  const gappedQuery = alignmentSpace ? requireAlignmentColumns(alignmentSpace.alignedQuery) : null;
  const displayedGenome: Genome = {
    ...genome,
    sourceIdentity: documentId,
    length: axis.length,
    circular: gappedReference ? false : genome.circular,
    sequence: gappedReference ?? genome.sequence,
    features: gappedReference
      ? genome.features?.flatMap((feature) => {
          const start = axis.bioToColumn(feature.start);
          const last = axis.bioToColumn(feature.end - 1);
          return start === null || last === null
            ? []
            : [
                {
                  ...feature,
                  start,
                  end: last + 1,
                  segments: projectFeatureIntervals(feature.segments, axis),
                  exons: projectFeatureIntervals(feature.exons, axis),
                  cds: projectFeatureIntervals(feature.cds, axis),
                },
              ];
        })
      : genome.features,
  };
  const lanes: SharedSequenceReadLane[] = [];
  if (gappedReference && gappedQuery) {
    const visibleAlignmentLanes = alignmentLanes ?? [
      {
        id: `alignment-query-${documentId}`,
        kind: 'alignment' as const,
        label: 'Aligned query',
        alignedReference: gappedReference,
        alignedQuery: gappedQuery,
      },
    ];
    for (const lane of visibleAlignmentLanes) {
      if (lane.alignedReference !== gappedReference || lane.alignedQuery.length !== axis.length) {
        throw new Error(`Alignment row ${lane.label} does not match the shared reference columns`);
      }
    }
    for (const lane of visibleAlignmentLanes) {
      if (lane.sanger) lanes.push(sangerLane(lane.id, lane.label, lane.sanger, axis, lane));
      else lanes.push(lane);
    }
  }
  if (directRead) {
    lanes.push(
      sangerLane(
        `sanger-direct-${documentId}`,
        'Sanger trace',
        { trace: directRead.trace, sequence: directRead.sequence, quality: directRead.quality },
        axis
      )
    );
  }
  for (const read of attachedReads) {
    lanes.push(sangerLane(`sanger-attached-${read.id}`, read.label, read.laneOptions, axis));
  }
  return { genome: displayedGenome, axis, lanes };
}

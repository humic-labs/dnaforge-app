import { isAlignmentPadding, sequenceReadBaseAt } from '@waypoint/sequence-utils';
import type { SharedSequenceAxis, SharedSequenceReadLane } from './shared-sequence-read-model';

export interface PrimarySequenceSelection {
  start: number;
  end: number;
}

function lowerBoundBase(axis: SharedSequenceAxis, column: number): number {
  let low = 0;
  let high = axis.biologicalLength;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const mapped = axis.bioToColumn(middle);
    if (mapped !== null && mapped < column) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function sampleColumnForSharedColumn(
  shared: SharedSequenceAxis,
  sample: SharedSequenceAxis,
  center: number
): number {
  const column = Math.max(0, Math.min(shared.length - 1, Math.floor(center)));
  const base = shared.columnToBio(column);
  if (base !== null) return sample.bioToColumn(base) ?? 0;
  const next = lowerBoundBase(shared, column);
  const before = sample.bioToColumn(next - 1) ?? -1;
  const after = sample.bioToColumn(next) ?? sample.length;
  if (next === 0) {
    const sharedFirst = shared.bioToColumn(0) ?? 0;
    return Math.max(0, after - (sharedFirst - column));
  }
  const sharedBefore = shared.bioToColumn(next - 1) ?? -1;
  return Math.min(sample.length - 1, after, before + column - sharedBefore);
}

export function projectSelectedColumns(
  from: SharedSequenceAxis,
  to: SharedSequenceAxis,
  columns: PrimarySequenceSelection
): PrimarySequenceSelection | null {
  const start = sampleColumnForSharedColumn(from, to, columns.start);
  const end = sampleColumnForSharedColumn(from, to, columns.end);
  if (
    sampleColumnForSharedColumn(to, from, start) !== columns.start ||
    sampleColumnForSharedColumn(to, from, end) !== columns.end
  ) return null;
  return { start, end };
}

export function readGapAt(
  lane: SharedSequenceReadLane,
  column: number
): 'padding' | 'uncovered' | undefined {
  if (lane.kind === 'alignment') {
    if (
      lane.coveredColumns &&
      !lane.coveredColumns.some((s) => column >= s.start && column < s.end)
    )
      return 'uncovered';
    return isAlignmentPadding(lane.alignedReference[column], lane.alignedQuery[column])
      ? 'padding'
      : undefined;
  }
  const first = lane.baseToColumn[0];
  const last = lane.baseToColumn.at(-1);
  const cycle = lane.cycleLength;
  const unwrapped =
    cycle && first != null ? column + Math.ceil((first - column) / cycle) * cycle : column;
  if (first == null || last == null || unwrapped < first || unwrapped > last) return 'uncovered';
  return lane.paddingColumns?.includes(unwrapped) ? 'padding' : undefined;
}

export function primaryBiologicalSelectionForColumns(
  axis: SharedSequenceAxis,
  selection: PrimarySequenceSelection,
  circular = false
): (PrimarySequenceSelection & { wraps?: true }) | null {
  if (!Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end)) return null;
  if (circular && selection.start > selection.end) {
    const tail =
      selection.start < axis.length
        ? primaryBiologicalSelectionForColumns(axis, {
            start: selection.start,
            end: axis.length - 1,
          })
        : null;
    const head =
      selection.end >= 0
        ? primaryBiologicalSelectionForColumns(axis, { start: 0, end: selection.end })
        : null;
    return head && tail ? { start: tail.start, end: head.end, wraps: true } : (tail ?? head);
  }
  const firstColumn = Math.max(0, Math.min(selection.start, selection.end));
  const lastColumn = Math.min(axis.length - 1, Math.max(selection.start, selection.end));
  if (lastColumn < firstColumn) return null;
  const start = lowerBoundBase(axis, firstColumn);
  const end = lowerBoundBase(axis, lastColumn + 1) - 1;
  return start <= end ? { start, end } : null;
}

export function primaryColumnSelectionForBiological(
  axis: SharedSequenceAxis,
  selection: PrimarySequenceSelection | null
): PrimarySequenceSelection | null {
  if (!selection) return null;
  const start = axis.bioToColumn(selection.start);
  const end = axis.bioToColumn(selection.end);
  return start === null || end === null ? null : { start, end };
}

export function readSelectionForColumns(
  lane: SharedSequenceReadLane,
  range: PrimarySequenceSelection,
  cycleLength?: number
) {
  if (cycleLength && range.start > range.end) {
    const tail = readSelectionForLinearColumns(lane, { start: range.start, end: cycleLength - 1 });
    const head = readSelectionForLinearColumns(lane, { start: 0, end: range.end });
    if (!head || !tail) return tail ?? head;
    return {
      bases: tail.bases + head.bases,
      first: tail.first,
      last: head.last,
      quality: undefined,
      sample: undefined,
    };
  }
  return readSelectionForLinearColumns(lane, range);
}

function readSelectionForLinearColumns(
  lane: SharedSequenceReadLane,
  range: PrimarySequenceSelection
) {
  if (lane.kind === 'alignment') {
    const start = Math.max(0, Math.min(range.start, range.end));
    const end = Math.max(range.start, range.end);
    const bases = lane.alignedQuery.slice(start, end + 1).replace(/-/g, '');
    if (!bases) return null;
    const first = lane.alignedQuery.slice(0, start).replace(/-/g, '').length + 1;
    return { bases, first, last: first + bases.length - 1, quality: undefined, sample: undefined };
  }
  const columns = lane.baseToColumn;
  if (!columns.length) return null;
  const start = Math.max(0, Math.min(range.start, range.end));
  const end = Math.max(range.start, range.end);
  const cycle = lane.cycleLength;
  const firstColumn = columns[0];
  let first = -1;
  let last = -1;
  const bases: string[] = [];
  const collect = (from: number, through: number) => {
    let low = 0;
    let high = columns.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (columns[mid] < from) low = mid + 1;
      else high = mid;
    }
    for (let index = low; index < columns.length && columns[index] <= through; index++) {
      if (index && columns[index] === columns[index - 1]) continue;
      const base = sequenceReadBaseAt(lane, index);
      if (base && base !== '-') {
        if (first === -1) first = index;
        last = index;
        bases.push(base);
      }
    }
  };
  if (cycle) {
    const origin = firstColumn - (firstColumn % cycle);
    const split = firstColumn - origin;
    collect(origin + cycle + start, origin + cycle + Math.min(end, split - 1));
    collect(origin + Math.max(start, split), origin + Math.min(end, cycle - 1));
  } else {
    collect(start, end);
  }
  if (first === -1) return null;
  return {
    bases: bases.join(''),
    first: (lane.sourceBaseIndices?.[first] ?? first) + 1,
    last: (lane.sourceBaseIndices?.[last] ?? last) + 1,
    quality: first === last ? lane.quality?.[first] : undefined,
    sample:
      first === last
        ? (lane.sourcePeakPositions?.[first] ?? lane.trace.peakPositions[first])
        : undefined,
  };
}

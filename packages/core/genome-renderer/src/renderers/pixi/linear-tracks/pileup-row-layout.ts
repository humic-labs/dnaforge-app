import type { PileupRecord } from '@waypoint/genome-data';
import {
  isBinaryPileupRecord,
  sameBinaryPileupRecordIdentity,
} from '../../../engine/sources/alignment-tile-binary';

export interface PileupRowAssignment {
  rows: Int32Array;
  rowCount: number;
  hiddenReadCount: number;
  readHitIndex: PileupReadHitIndex;
  recordStats: Readonly<PileupReadRecordStats>;
}

interface PileupReadRecordStats {
  startBp: number;
  endBp: number;
  earliestEndBp: number;
  latestStartBp: number;
  forwardReadCount: number;
  reverseReadCount: number;
  pairedReadCount: number;
}

interface OccupiedRowPrefix {
  highestStart: number;
  lastStartEnd: number;
  lastStartRecord: PileupRecord | null;
  lastStartRow: number;
  sameStartOverflow: number[];
  baselineStartCursor: number;
  flatRowEnds: Float64Array | null;
  minFlatRowEnd: number;
  treeSize: number;
  rowMinEndTree: Float64Array | null;
  lastBinaryPayload: object | null;
  lastBaselinePayload: object | null;
  lastBaselinePayloadInSet: boolean;
}

export interface PileupRowAssignmentJob {
  occupiedPrefix: OccupiedRowPrefix | null;
  records: ReadonlyArray<PileupRecord>;
  maxRows: number;
  rows: Int32Array;
  rowCursors: number[];
  baselineRowCursors: number[];
  order: number[] | null;
  totalCount: number;
  processedCount: number;
  rowCount: number;
  hiddenReadCount: number;
  recordStats: PileupReadRecordStats;
  complete: boolean;
}

export interface PileupRowRetainJob {
  activeRecords: ReadonlyArray<PileupRecord>;
  activeKeys: Set<string>;
  activeIndex: number;
  placedIterator: IterableIterator<[string, number]> | null;
  dirtyRows: Set<number>;
  dirtyRowIndices: number[] | null;
  dirtyRowIndex: number;
  phase: 'active-keys' | 'scan-placed' | 'compact-rows' | 'complete';
  complete: boolean;
}

export interface PileupRowLayout {
  assign(records: ReadonlyArray<PileupRecord>, maxRows: number): PileupRowAssignment;
  retain(activeRecords: ReadonlyArray<PileupRecord>): void;
  reset(): void;
}

const ROW_ASSIGNMENT_BUDGET_CHECK_RECORDS = 128;
const ROW_ASSIGNMENT_CUSTOM_CLOCK_BUDGET_CHECK_RECORDS = 4;
const FLAT_ROW_SCAN_MAX_ROWS = 128;
let nextPersistentLayoutId = 1;
const monotonicNow = (): number => performance.now();

function createRowMinEndTree(maxRows: number): { treeSize: number; tree: Float64Array } {
  let treeSize = 1;
  while (treeSize < maxRows) treeSize <<= 1;
  const tree = new Float64Array(treeSize * 2);
  tree.fill(-Infinity);
  for (let r = maxRows; r < treeSize; r++) {
    tree[treeSize + r] = Infinity;
  }
  for (let i = treeSize - 1; i >= 1; i--) {
    const left = tree[i << 1];
    const right = tree[(i << 1) | 1];
    tree[i] = left <= right ? left : right;
  }
  return { treeSize, tree };
}

function updateRowMinEndTree(tree: Float64Array, treeSize: number, row: number, end: number): void {
  let node = treeSize + row;
  if (end <= tree[node]) return;
  tree[node] = end;
  for (node >>= 1; node >= 1; node >>= 1) {
    const left = tree[node << 1];
    const right = tree[(node << 1) | 1];
    const next = left <= right ? left : right;
    if (next === tree[node]) break;
    tree[node] = next;
  }
}

function findFirstClearRowFrom(
  tree: Float64Array,
  treeSize: number,
  maxRows: number,
  s: number,
  startRow: number
): number {
  if (startRow >= maxRows || tree[1] > s) return -1;
  if (startRow <= 0) {
    let node = 1;
    while (node < treeSize) {
      const left = node << 1;
      node = tree[left] <= s ? left : left | 1;
    }
    const r = node - treeSize;
    return r < maxRows ? r : -1;
  }
  let node = treeSize + startRow;
  if (tree[node] <= s) return startRow;
  while (node > 1) {
    if ((node & 1) === 0) {
      const rightSibling = node | 1;
      if (tree[rightSibling] <= s) {
        node = rightSibling;
        while (node < treeSize) {
          const left = node << 1;
          node = tree[left] <= s ? left : left | 1;
        }
        const r = node - treeSize;
        return r < maxRows ? r : -1;
      }
    }
    node >>= 1;
  }
  return -1;
}

function samePlacementIdentity(a: PileupRecord, b: PileupRecord): boolean {
  if (a === b) return true;
  if (a.strand !== b.strand) return false;
  if ((a.flag ?? null) !== (b.flag ?? null)) return false;
  const binaryMatch = sameBinaryPileupRecordIdentity(a, b);
  if (binaryMatch !== null) return binaryMatch;
  if (a.readId !== b.readId) return false;
  const ap = a.pair;
  const bp = b.pair;
  if (ap === bp) return true;
  return (
    (ap?.readNumber ?? null) === (bp?.readNumber ?? null) &&
    (ap?.mateStart ?? null) === (bp?.mateStart ?? null)
  );
}

function findPlacedIdInSortedOrder(
  starts: ReadonlyArray<number>,
  ends: ReadonlyArray<number>,
  records: ReadonlyArray<PileupRecord>,
  active: ReadonlyArray<number>,
  record: PileupRecord,
  s: number,
  e: number
): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! < s) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo, len = starts.length; i < len; i++) {
    if (starts[i]! !== s) break;
    if (active[i]! !== 0 && ends[i]! === e && samePlacementIdentity(records[i]!, record)) {
      return i;
    }
  }
  return -1;
}

function pileupReadPlacementKeyWithCoords(
  record: PileupRecord,
  start: number,
  end: number
): string {
  return (
    `${record.readId}\x00${start}\x00${end}\x00${record.strand}\x00` +
    `${record.flag ?? ''}\x00${record.pair?.readNumber ?? ''}\x00` +
    `${record.pair?.mateStart ?? ''}`
  );
}

export function pileupReadPlacementKey(record: PileupRecord): string {
  return pileupReadPlacementKeyWithCoords(record, record.start, record.end);
}

function lastRecordAtOrBefore(
  records: ReadonlyArray<PileupRecord>,
  indices: ReadonlyArray<number>,
  bp: number
): number {
  let lo = 0;
  let hi = indices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const record = records[indices[mid]];
    if (record && record.start <= bp) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export class PileupReadHitIndex {
  private recordIndicesByRow: number[][] | null = null;
  private visibleRecordIndices: number[] | null = null;

  constructor(
    private readonly records: ReadonlyArray<PileupRecord>,
    private readonly rows: Int32Array,
    private readonly maxRows: number,
    private readonly order: ReadonlyArray<number> | null
  ) {}

  private ensureBuilt(): void {
    if (this.recordIndicesByRow !== null) return;
    const byRow: number[][] = Array.from({ length: this.maxRows }, () => []);
    const visible: number[] = [];
    const n = this.records.length;
    const rows = this.rows;
    const order = this.order;
    for (let ordinal = 0; ordinal < n; ordinal += 1) {
      const idx = order ? order[ordinal]! : ordinal;
      const r = rows[idx]!;
      if (r >= 0) {
        byRow[r]!.push(idx);
        visible.push(idx);
      }
    }
    this.recordIndicesByRow = byRow;
    this.visibleRecordIndices = visible;
  }

  hitRecordIndex(records: ReadonlyArray<PileupRecord>, row: number, bp: number): number | null {
    this.ensureBuilt();
    const indices = this.recordIndicesByRow![row];
    if (!indices || indices.length === 0) return null;
    const last = lastRecordAtOrBefore(records, indices, bp);
    const recordIndex = indices[last];
    if (recordIndex === undefined) return null;
    const record = records[recordIndex];
    return record && bp >= record.start && bp < record.end ? recordIndex : null;
  }

  recordIndexFor(
    read: Pick<PileupRecord, 'readId' | 'chrom' | 'start' | 'flag' | 'pair'>
  ): number | null {
    this.ensureBuilt();
    const visible = this.visibleRecordIndices!;
    const last = lastRecordAtOrBefore(this.records, visible, read.start);
    for (let i = last; i >= 0; --i) {
      const index = visible[i];
      const candidate = this.records[index];
      if (candidate.start !== read.start) break;
      if (
        candidate.readId === read.readId &&
        candidate.chrom === read.chrom &&
        (candidate.flag ?? null) === (read.flag ?? null) &&
        (candidate.pair?.readNumber ?? null) === (read.pair?.readNumber ?? null)
      ) {
        return index;
      }
    }
    return null;
  }
}

interface CompactRow {
  maxEnd: number;
  starts: number[];
  ends: number[];
  ids: number[];
}

export class PersistentRowLayout implements PileupRowLayout {
  private readonly layoutId = nextPersistentLayoutId++;
  private placed = new Map<string, number>();
  private placedKeyMaterialized = false;
  private placedByRecord = new Map<PileupRecord, number>();
  private placedCount = 0;
  private binaryStamped = false;
  private binaryPayloads: Set<object> | null = null;
  private placedStarts: number[] = [];
  private placedEnds: number[] = [];
  private placedRecords: PileupRecord[] = [];
  private placedRows: number[] = [];
  private placedActive: number[] = [];
  private placedInStartOrderSorted = true;
  private rows: CompactRow[] = [];
  private baseline: PersistentRowLayout | null = null;
  private minPlacedStart = Infinity;
  private maxPlacedStart = -Infinity;
  private globalMaxEnd = -Infinity;

  private ensurePlacedByKey(): void {
    if (this.placedKeyMaterialized) return;
    this.placed.clear();
    const starts = this.placedStarts;
    const ends = this.placedEnds;
    const records = this.placedRecords;
    const active = this.placedActive;
    for (let i = 0, len = starts.length; i < len; i += 1) {
      if (active[i] === 0) continue;
      this.placed.set(pileupReadPlacementKeyWithCoords(records[i]!, starts[i]!, ends[i]!), i);
    }
    this.placedKeyMaterialized = true;
  }

  private findPlacedIdByIdentity(record: PileupRecord, s: number, e: number): number {
    if (this.placedCount === 0 || s < this.minPlacedStart || s > this.maxPlacedStart) {
      return -1;
    }
    if (this.placedInStartOrderSorted) {
      return findPlacedIdInSortedOrder(
        this.placedStarts,
        this.placedEnds,
        this.placedRecords,
        this.placedActive,
        record,
        s,
        e
      );
    }
    this.ensurePlacedByKey();
    const pid = this.placed.get(pileupReadPlacementKeyWithCoords(record, s, e));
    return pid !== undefined && this.placedActive[pid] !== 0 ? pid : -1;
  }

  private rowClear(r: number, s: number, e: number, cursors: number[]): boolean {
    const row = this.rows[r];
    if (!row || row.starts.length === 0) return true;
    if (s >= row.maxEnd) return true;
    const starts = row.starts;
    const ends = row.ends;
    const ids = row.ids;
    const active = this.placedActive;
    const len = starts.length;
    let cursor = cursors[r] ?? 0;
    while (cursor < len) {
      if (ends[cursor]! > s && active[ids[cursor]!] !== 0) {
        cursors[r] = cursor;
        return starts[cursor]! >= e;
      }
      cursor++;
    }
    cursors[r] = cursor;
    return true;
  }

  private place(
    record: PileupRecord,
    s: number,
    e: number,
    maxRows: number,
    cursors: number[],
    baselineCursors: number[],
    occupiedPrefix: OccupiedRowPrefix | null
  ): number {
    if (maxRows <= 0) return -1;
    const isBinary = isBinaryPileupRecord(record);
    let sameStartAsLast = false;
    if (occupiedPrefix) {
      if (s > occupiedPrefix.highestStart) {
        occupiedPrefix.highestStart = s;
        occupiedPrefix.lastStartRecord = null;
        if (occupiedPrefix.sameStartOverflow.length > 0) {
          occupiedPrefix.sameStartOverflow.length = 0;
        }
      } else {
        sameStartAsLast = true;
        const lastRec = occupiedPrefix.lastStartRecord;
        if (
          lastRec !== null &&
          occupiedPrefix.lastStartEnd === e &&
          samePlacementIdentity(lastRec, record)
        ) {
          return occupiedPrefix.lastStartRow;
        }
        const overflow = occupiedPrefix.sameStartOverflow;
        const overflowLen = overflow.length;
        if (overflowLen > 0) {
          const ends = this.placedEnds;
          const records = this.placedRecords;
          for (let i = 0; i < overflowLen; i++) {
            const pid = overflow[i]!;
            if (ends[pid]! === e && samePlacementIdentity(records[pid]!, record)) {
              return this.placedRows[pid]!;
            }
          }
        }
      }
    } else {
      const existingByRef = this.placedByRecord.get(record);
      if (existingByRef !== undefined && this.placedActive[existingByRef] !== 0) {
        return this.placedRows[existingByRef]!;
      }
      const existingPid = this.findPlacedIdByIdentity(record, s, e);
      if (existingPid >= 0) return this.placedRows[existingPid]!;
    }

    let r = -1;
    const baseline = this.baseline;
    if (baseline !== null) {
      if (isBinary && baseline.binaryStamped) {
        if (record._layoutId === baseline.layoutId) {
          r = record._layoutRow < maxRows ? record._layoutRow : -1;
        } else {
          let payloadInBaseline = false;
          if (baseline.binaryPayloads !== null) {
            const payload = record.binaryPayload;
            if (occupiedPrefix !== null) {
              if (payload === occupiedPrefix.lastBaselinePayload) {
                payloadInBaseline = occupiedPrefix.lastBaselinePayloadInSet;
              } else {
                payloadInBaseline = baseline.binaryPayloads.has(payload);
                occupiedPrefix.lastBaselinePayload = payload;
                occupiedPrefix.lastBaselinePayloadInSet = payloadInBaseline;
              }
            } else {
              payloadInBaseline = baseline.binaryPayloads.has(payload);
            }
          }
          if (!payloadInBaseline && s >= baseline.minPlacedStart && s <= baseline.maxPlacedStart) {
            let inheritedPid = -1;
            if (occupiedPrefix && baseline.placedInStartOrderSorted) {
              const bStarts = baseline.placedStarts;
              const bEnds = baseline.placedEnds;
              const bRecords = baseline.placedRecords;
              const bActive = baseline.placedActive;
              let cursor = occupiedPrefix.baselineStartCursor;
              const len = bStarts.length;
              while (cursor < len && bStarts[cursor]! < s) cursor++;
              occupiedPrefix.baselineStartCursor = cursor;
              for (let j = cursor; j < len; j++) {
                if (bStarts[j]! !== s) break;
                if (
                  bActive[j]! !== 0 &&
                  bEnds[j]! === e &&
                  samePlacementIdentity(bRecords[j]!, record)
                ) {
                  inheritedPid = j;
                  break;
                }
              }
            } else {
              inheritedPid = baseline.findPlacedIdByIdentity(record, s, e);
            }
            if (inheritedPid >= 0) {
              const inheritedRow = baseline.placedRows[inheritedPid]!;
              if (inheritedRow < maxRows) r = inheritedRow;
            }
          }
        }
      } else {
        let inheritedPid = -1;
        const inheritedByRef = baseline.placedByRecord.get(record);
        if (inheritedByRef !== undefined && baseline.placedActive[inheritedByRef] !== 0) {
          inheritedPid = inheritedByRef;
        } else if (s >= baseline.minPlacedStart && s <= baseline.maxPlacedStart) {
          if (occupiedPrefix && baseline.placedInStartOrderSorted) {
            const bStarts = baseline.placedStarts;
            const bEnds = baseline.placedEnds;
            const bRecords = baseline.placedRecords;
            const bActive = baseline.placedActive;
            let cursor = occupiedPrefix.baselineStartCursor;
            const len = bStarts.length;
            while (cursor < len && bStarts[cursor]! < s) cursor++;
            occupiedPrefix.baselineStartCursor = cursor;
            for (let j = cursor; j < len; j++) {
              if (bStarts[j]! !== s) break;
              if (
                bActive[j]! !== 0 &&
                bEnds[j]! === e &&
                samePlacementIdentity(bRecords[j]!, record)
              ) {
                inheritedPid = j;
                break;
              }
            }
          } else {
            inheritedPid = baseline.findPlacedIdByIdentity(record, s, e);
          }
        }
        if (inheritedPid >= 0) {
          const inheritedRow = baseline.placedRows[inheritedPid]!;
          if (inheritedRow < maxRows) r = inheritedRow;
        }
      }
    }

    if (r < 0) {
      if (occupiedPrefix && e > s) {
        const flatEnds = occupiedPrefix.flatRowEnds;
        if (flatEnds !== null) {
          if (s < occupiedPrefix.minFlatRowEnd) return -1;
          if (baseline === null || s >= baseline.globalMaxEnd) {
            let minSeen = Infinity;
            for (let j = 0; j < maxRows; j++) {
              const endVal = flatEnds[j]!;
              if (endVal <= s) {
                r = j;
                break;
              }
              if (endVal < minSeen) minSeen = endVal;
            }
            if (r < 0) {
              occupiedPrefix.minFlatRowEnd = minSeen;
              return -1;
            }
          } else {
            let minSeen = Infinity;
            let allBlockedByFlat = true;
            for (let j = 0; j < maxRows; j++) {
              const endVal = flatEnds[j]!;
              if (endVal <= s) {
                if (baseline.rowClear(j, s, e, baselineCursors)) {
                  r = j;
                  break;
                }
                allBlockedByFlat = false;
              } else if (endVal < minSeen) {
                minSeen = endVal;
              }
            }
            if (r < 0) {
              if (allBlockedByFlat) occupiedPrefix.minFlatRowEnd = minSeen;
              return -1;
            }
          }
        } else {
          const rowMinEndTree = occupiedPrefix.rowMinEndTree!;
          const { treeSize } = occupiedPrefix;
          if (baseline === null || s >= baseline.globalMaxEnd) {
            r = findFirstClearRowFrom(rowMinEndTree, treeSize, maxRows, s, 0);
          } else {
            let candidate = findFirstClearRowFrom(rowMinEndTree, treeSize, maxRows, s, 0);
            while (candidate >= 0) {
              if (baseline.rowClear(candidate, s, e, baselineCursors)) {
                r = candidate;
                break;
              }
              candidate = findFirstClearRowFrom(rowMinEndTree, treeSize, maxRows, s, candidate + 1);
            }
          }
          if (r < 0) return -1;
        }
      } else {
        r = 0;
        const rowCount = Math.min(maxRows, Math.max(this.rows.length, baseline?.rows.length ?? 0));
        for (; r < rowCount; r++) {
          if (
            this.rowClear(r, s, e, cursors) &&
            (!baseline || baseline.rowClear(r, s, e, baselineCursors))
          ) {
            break;
          }
        }
        if (r >= maxRows) return -1;
      }
    }

    while (r >= this.rows.length) {
      this.rows.push({ maxEnd: 0, starts: [], ends: [], ids: [] });
    }
    const pid = this.placedStarts.length;
    const row = this.rows[r]!;
    const rowStarts = row.starts;
    const rowEnds = row.ends;
    const rowIds = row.ids;
    if (rowStarts.length === 0 || s >= row.maxEnd) {
      cursors[r] = rowStarts.length;
      rowStarts.push(s);
      rowEnds.push(e);
      rowIds.push(pid);
    } else {
      let lo = 0;
      let hi = rowStarts.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (rowStarts[m]! < s) lo = m + 1;
        else hi = m;
      }
      rowStarts.splice(lo, 0, s);
      rowEnds.splice(lo, 0, e);
      rowIds.splice(lo, 0, pid);
      cursors[r] = lo;
    }
    if (rowStarts.length === 1 || e > row.maxEnd) row.maxEnd = e;
    if (occupiedPrefix) {
      if (!sameStartAsLast || occupiedPrefix.lastStartRecord === null) {
        occupiedPrefix.lastStartEnd = e;
        occupiedPrefix.lastStartRecord = record;
        occupiedPrefix.lastStartRow = r;
      } else {
        occupiedPrefix.sameStartOverflow.push(pid);
      }
      const flatEnds = occupiedPrefix.flatRowEnds;
      if (flatEnds !== null) {
        if (row.maxEnd > flatEnds[r]!) {
          flatEnds[r] = row.maxEnd;
        }
      } else {
        updateRowMinEndTree(occupiedPrefix.rowMinEndTree!, occupiedPrefix.treeSize, r, row.maxEnd);
      }
    }
    if (s < this.minPlacedStart) this.minPlacedStart = s;
    if (s > this.maxPlacedStart) this.maxPlacedStart = s;
    if (e > this.globalMaxEnd) this.globalMaxEnd = e;
    if (this.placedInStartOrderSorted && pid > 0 && s < this.placedStarts[pid - 1]!) {
      this.placedInStartOrderSorted = false;
    }
    this.placedStarts.push(s);
    this.placedEnds.push(e);
    this.placedRecords.push(record);
    this.placedRows.push(r);
    this.placedActive.push(1);
    this.placedCount += 1;
    if (occupiedPrefix && isBinary) {
      const payload = record.binaryPayload;
      if (payload !== occupiedPrefix.lastBinaryPayload) {
        occupiedPrefix.lastBinaryPayload = payload;
        if (this.binaryPayloads === null) this.binaryPayloads = new Set();
        this.binaryPayloads.add(payload);
      }
    } else {
      this.placedByRecord.set(record, pid);
    }
    if (this.placedKeyMaterialized) {
      this.placed.set(pileupReadPlacementKeyWithCoords(record, s, e), pid);
    }
    return r;
  }

  assign(records: ReadonlyArray<PileupRecord>, maxRows: number): PileupRowAssignment {
    const job = this.beginAssignment(records, maxRows);
    while (!job.complete) this.advanceAssignment(job, Number.POSITIVE_INFINITY);
    return this.finishAssignment(job);
  }

  beginAssignment(
    records: ReadonlyArray<PileupRecord>,
    maxRows: number,
    { coordinateOrdered = false }: { coordinateOrdered?: boolean } = {}
  ): PileupRowAssignmentJob {
    const n = records.length;
    const rows = new Int32Array(n).fill(-1);
    let sorted = coordinateOrdered;
    if (!coordinateOrdered) {
      sorted = true;
      for (let i = 1; i < n; i++) {
        const prev = records[i - 1];
        const cur = records[i];
        if (prev.start > cur.start || (prev.start === cur.start && prev.end > cur.end)) {
          sorted = false;
          break;
        }
      }
    }
    const order = sorted
      ? null
      : Array.from({ length: n }, (_, i) => i).sort((a, b) =>
          records[a].start !== records[b].start
            ? records[a].start - records[b].start
            : records[a].end - records[b].end
        );
    const occupiedPrefix: OccupiedRowPrefix | null =
      this.rows.length === 0 && maxRows > 0
        ? (() => {
            if (maxRows <= FLAT_ROW_SCAN_MAX_ROWS) {
              return {
                highestStart: -Infinity,
                lastStartEnd: -Infinity,
                lastStartRecord: null,
                lastStartRow: -1,
                sameStartOverflow: [],
                baselineStartCursor: 0,
                flatRowEnds: new Float64Array(maxRows).fill(-Infinity),
                minFlatRowEnd: -Infinity,
                treeSize: 0,
                rowMinEndTree: null,
                lastBinaryPayload: null,
                lastBaselinePayload: null,
                lastBaselinePayloadInSet: false,
              };
            }
            const { treeSize, tree } = createRowMinEndTree(maxRows);
            return {
              highestStart: -Infinity,
              lastStartEnd: -Infinity,
              lastStartRecord: null,
              lastStartRow: -1,
              sameStartOverflow: [],
              baselineStartCursor: 0,
              flatRowEnds: null,
              minFlatRowEnd: -Infinity,
              treeSize,
              rowMinEndTree: tree,
              lastBinaryPayload: null,
              lastBaselinePayload: null,
              lastBaselinePayloadInSet: false,
            };
          })()
        : null;
    return {
      records,
      maxRows,
      rows,
      rowCursors: [],
      baselineRowCursors: [],
      occupiedPrefix,
      order,
      totalCount: n,
      processedCount: 0,
      rowCount: 0,
      hiddenReadCount: 0,
      recordStats: {
        startBp: Infinity,
        endBp: -Infinity,
        earliestEndBp: Infinity,
        latestStartBp: -Infinity,
        forwardReadCount: 0,
        reverseReadCount: 0,
        pairedReadCount: 0,
      },
      complete: n === 0,
    };
  }

  advanceAssignment(job: PileupRowAssignmentJob, maxRecords: number): number {
    if (job.complete) return 0;
    const limit = Math.min(job.totalCount, job.processedCount + Math.max(0, maxRecords));
    const startedAt = job.processedCount;
    for (let ordinal = job.processedCount; ordinal < limit; ordinal++) {
      const idx = job.order ? job.order[ordinal] : ordinal;
      const rec = job.records[idx];
      const recStart = rec.start;
      const recEnd = rec.end;
      if (recStart < job.recordStats.startBp) job.recordStats.startBp = recStart;
      if (recEnd > job.recordStats.endBp) job.recordStats.endBp = recEnd;
      if (recEnd < job.recordStats.earliestEndBp) job.recordStats.earliestEndBp = recEnd;
      if (recStart > job.recordStats.latestStartBp) job.recordStats.latestStartBp = recStart;
      if (rec.strand === '-') job.recordStats.reverseReadCount++;
      else job.recordStats.forwardReadCount++;
      if ((rec.flag !== undefined && (rec.flag & 0x1) !== 0) || rec.pair?.paired === true) {
        job.recordStats.pairedReadCount++;
      }
      const row = this.place(
        rec,
        recStart,
        recEnd,
        job.maxRows,
        job.rowCursors,
        job.baselineRowCursors,
        job.occupiedPrefix
      );
      job.rows[idx] = row;
      if (row < 0) job.hiddenReadCount++;
      else if (row + 1 > job.rowCount) job.rowCount = row + 1;
    }
    job.processedCount = limit;
    job.complete = job.processedCount >= job.totalCount;
    return limit - startedAt;
  }

  advanceAssignmentWithinBudget(
    job: PileupRowAssignmentJob,
    maxRecords: number,
    budgetMs: number,
    now: () => number = monotonicNow
  ): number {
    if (job.complete || maxRecords <= 0) return 0;
    if (!(Number.isFinite(budgetMs) && budgetMs > 0)) {
      throw new TypeError('pileup row assignment budget must be finite and positive');
    }
    const customClock = now !== monotonicNow;
    const startedAt = now();
    let processed = 0;
    let checkRecords = customClock
      ? ROW_ASSIGNMENT_CUSTOM_CLOCK_BUDGET_CHECK_RECORDS
      : Math.max(
          ROW_ASSIGNMENT_CUSTOM_CLOCK_BUDGET_CHECK_RECORDS,
          Math.min(ROW_ASSIGNMENT_BUDGET_CHECK_RECORDS, Math.floor(budgetMs * 16))
        );
    while (!job.complete && processed < maxRecords) {
      const batchSize = Math.min(checkRecords, maxRecords - processed);
      const advanced = this.advanceAssignment(job, batchSize);
      processed += advanced;
      if (advanced === 0) break;
      const elapsed = now() - startedAt;
      if (elapsed >= budgetMs) break;
      if (!customClock) {
        const remaining = budgetMs - elapsed;
        checkRecords =
          elapsed > 0 && processed > 0
            ? Math.max(
                ROW_ASSIGNMENT_CUSTOM_CLOCK_BUDGET_CHECK_RECORDS,
                Math.min(
                  ROW_ASSIGNMENT_BUDGET_CHECK_RECORDS,
                  Math.floor((remaining * 0.5) / (elapsed / processed))
                )
              )
            : ROW_ASSIGNMENT_BUDGET_CHECK_RECORDS;
      }
    }
    return processed;
  }

  finishAssignment(job: PileupRowAssignmentJob): PileupRowAssignment {
    if (!job.complete) {
      throw new Error(
        `Cannot finish incomplete pileup row assignment: ${job.processedCount}/${job.totalCount}`
      );
    }
    this.baseline = null;
    if (this.binaryPayloads !== null) {
      const id = this.layoutId;
      const records = job.records;
      const rows = job.rows;
      for (let i = 0, len = records.length; i < len; i += 1) {
        const r = rows[i]!;
        if (r < 0) continue;
        const rec = records[i]!;
        if (isBinaryPileupRecord(rec)) {
          rec._layoutId = id;
          rec._layoutRow = r;
        }
      }
      this.binaryStamped = true;
    }
    return {
      rows: job.rows,
      recordStats: job.recordStats,
      rowCount: job.rowCount,
      hiddenReadCount: job.hiddenReadCount,
      readHitIndex: new PileupReadHitIndex(job.records, job.rows, job.maxRows, job.order),
    };
  }

  forkForAssignment(): PersistentRowLayout {
    if (this.baseline) throw new Error('Cannot fork an unfinished pileup row layout');
    const working = new PersistentRowLayout();
    working.baseline = this;
    return working;
  }

  clone(): PersistentRowLayout {
    const copy = new PersistentRowLayout();
    copy.minPlacedStart = this.minPlacedStart;
    copy.maxPlacedStart = this.maxPlacedStart;
    copy.globalMaxEnd = this.globalMaxEnd;
    copy.placedCount = this.placedCount;
    copy.placedInStartOrderSorted = this.placedInStartOrderSorted;
    copy.placedStarts = this.placedStarts.slice();
    copy.placedEnds = this.placedEnds.slice();
    copy.placedRecords = this.placedRecords.slice();
    copy.placedRows = this.placedRows.slice();
    copy.placedActive = this.placedActive.slice();
    for (let i = 0, len = copy.placedActive.length; i < len; i += 1) {
      if (copy.placedActive[i] !== 0) {
        copy.placedByRecord.set(copy.placedRecords[i]!, i);
      }
    }
    copy.rows = this.rows.map((row) => ({
      maxEnd: row.maxEnd,
      starts: row.starts.slice(),
      ends: row.ends.slice(),
      ids: row.ids.slice(),
    }));
    return copy;
  }

  retain(activeRecords: ReadonlyArray<PileupRecord>): void {
    const job = this.beginRetain(activeRecords);
    while (!job.complete) this.advanceRetain(job, Number.POSITIVE_INFINITY);
  }

  beginRetain(activeRecords: ReadonlyArray<PileupRecord>): PileupRowRetainJob {
    this.ensurePlacedByKey();
    return {
      activeRecords,
      activeKeys: new Set(),
      activeIndex: 0,
      placedIterator: null,
      dirtyRows: new Set(),
      dirtyRowIndices: null,
      dirtyRowIndex: 0,
      phase: 'active-keys',
      complete: false,
    };
  }

  advanceRetain(job: PileupRowRetainJob, maxItems: number): number {
    if (job.complete) return 0;
    let remaining = Math.max(0, maxItems);
    let processed = 0;
    while (remaining > 0 && !job.complete) {
      if (job.phase === 'active-keys') {
        while (remaining > 0 && job.activeIndex < job.activeRecords.length) {
          job.activeKeys.add(pileupReadPlacementKey(job.activeRecords[job.activeIndex++]));
          remaining--;
          processed++;
        }
        if (job.activeIndex >= job.activeRecords.length) {
          this.ensurePlacedByKey();
          job.placedIterator = this.placed[Symbol.iterator]();
          job.phase = 'scan-placed';
        }
      } else if (job.phase === 'scan-placed') {
        if (!job.placedIterator) {
          this.ensurePlacedByKey();
          job.placedIterator = this.placed[Symbol.iterator]();
        }
        while (remaining > 0) {
          const next = job.placedIterator.next();
          if (next.done) {
            job.dirtyRowIndices = Array.from(job.dirtyRows);
            job.phase = 'compact-rows';
            break;
          }
          const [id, pid] = next.value;
          if (!job.activeKeys.has(id)) {
            this.placedActive[pid] = 0;
            this.placedCount -= 1;
            this.placed.delete(id);
            const rec = this.placedRecords[pid]!;
            this.placedByRecord.delete(rec);
            if (isBinaryPileupRecord(rec) && rec._layoutId === this.layoutId) {
              rec._layoutId = 0;
              rec._layoutRow = -1;
            }
            job.dirtyRows.add(this.placedRows[pid]!);
          }
          remaining--;
          processed++;
        }
      } else if (job.phase === 'compact-rows') {
        const rows = job.dirtyRowIndices ?? [];
        while (remaining > 0 && job.dirtyRowIndex < rows.length) {
          this.compactRow(rows[job.dirtyRowIndex++]);
          remaining--;
          processed++;
        }
        if (job.dirtyRowIndex >= rows.length) {
          job.phase = 'complete';
          job.complete = true;
        }
      } else {
        job.complete = true;
      }
    }
    return processed;
  }

  private compactRow(r: number): void {
    const row = this.rows[r];
    if (!row) return;
    const starts = row.starts;
    const ends = row.ends;
    const ids = row.ids;
    const active = this.placedActive;
    let write = 0;
    let maxEnd = 0;
    for (let i = 0, len = ids.length; i < len; i += 1) {
      const pid = ids[i]!;
      if (active[pid] === 0) continue;
      const e = ends[i]!;
      starts[write] = starts[i]!;
      ends[write] = e;
      ids[write] = pid;
      if (e > maxEnd) maxEnd = e;
      write += 1;
    }
    starts.length = write;
    ends.length = write;
    ids.length = write;
    row.maxEnd = maxEnd;
  }

  retainedPlacementCount(): number {
    return this.placedCount;
  }

  retainedIntervalCount(): number {
    let count = 0;
    for (const row of this.rows) count += row.ids.length;
    return count;
  }

  reset(): void {
    this.placed.clear();
    this.placedKeyMaterialized = false;
    this.placedByRecord.clear();
    this.placedCount = 0;
    this.binaryStamped = false;
    this.binaryPayloads = null;
    this.placedStarts = [];
    this.placedEnds = [];
    this.placedRecords = [];
    this.placedRows = [];
    this.placedActive = [];
    this.placedInStartOrderSorted = true;
    this.rows = [];
    this.baseline = null;
    this.minPlacedStart = Infinity;
    this.maxPlacedStart = -Infinity;
    this.globalMaxEnd = -Infinity;
  }
}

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
const EMPTY_F64 = new Float64Array(0);
const EMPTY_I32 = new Int32Array(0);
const EMPTY_U8 = new Uint8Array(0);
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
  starts: Float64Array,
  ends: Float64Array,
  len: number,
  records: ReadonlyArray<PileupRecord> | null,
  sourceRecords: ReadonlyArray<PileupRecord> | null,
  sourceIndices: Int32Array,
  active: Uint8Array,
  record: PileupRecord,
  s: number,
  e: number
): number {
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! < s) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < len; i++) {
    if (starts[i]! !== s) break;
    if (active[i]! !== 0 && ends[i]! === e) {
      const candidate = records !== null ? records[i]! : sourceRecords![sourceIndices[i]!]!;
      if (samePlacementIdentity(candidate, record)) {
        return i;
      }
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
  len: number;
  cap: number;
  starts: Float64Array;
  ends: Float64Array;
  ids: Int32Array;
}

function createCompactRow(capacity: number): CompactRow {
  return {
    maxEnd: 0,
    len: 0,
    cap: capacity,
    starts: new Float64Array(capacity),
    ends: new Float64Array(capacity),
    ids: new Int32Array(capacity),
  };
}

function growCompactRow(row: CompactRow): void {
  const nextCap = Math.max(16, row.cap * 2);
  const len = row.len;
  const oldStarts = row.starts;
  const oldEnds = row.ends;
  const oldIds = row.ids;
  const nextStarts = new Float64Array(nextCap);
  const nextEnds = new Float64Array(nextCap);
  const nextIds = new Int32Array(nextCap);
  for (let i = 0; i < len; i += 1) {
    nextStarts[i] = oldStarts[i]!;
    nextEnds[i] = oldEnds[i]!;
    nextIds[i] = oldIds[i]!;
  }
  row.cap = nextCap;
  row.starts = nextStarts;
  row.ends = nextEnds;
  row.ids = nextIds;
}

export class PersistentRowLayout implements PileupRowLayout {
  private readonly layoutId = nextPersistentLayoutId++;
  private placed = new Map<string, number>();
  private placedKeyMaterialized = false;
  private placedByRecord = new Map<PileupRecord, number>();
  private placedCount = 0;
  private placedLen = 0;
  private placedCapacity = 0;
  private binaryStamped = false;
  private binaryPayloads: Set<object> | null = null;
  private placedStarts: Float64Array = EMPTY_F64;
  private placedEnds: Float64Array = EMPTY_F64;
  private placedRows: Int32Array = EMPTY_I32;
  private placedActive: Uint8Array = EMPTY_U8;
  private placedSourceIndices: Int32Array = EMPTY_I32;
  private sourceRecords: ReadonlyArray<PileupRecord> | null = null;
  private placedRecords: PileupRecord[] | null = null;
  private placedInStartOrderSorted = true;
  private initialRowCapacity = 16;
  private rows: CompactRow[] = [];
  private baseline: PersistentRowLayout | null = null;
  private minPlacedStart = Infinity;
  private maxPlacedStart = -Infinity;
  private globalMaxEnd = -Infinity;

  private placedRecordAt(pid: number): PileupRecord {
    return this.placedRecords !== null
      ? this.placedRecords[pid]!
      : this.sourceRecords![this.placedSourceIndices[pid]!]!;
  }

  private materializePlacedRecords(): PileupRecord[] {
    if (this.placedRecords !== null) return this.placedRecords;
    const len = this.placedLen;
    const arr = new Array<PileupRecord>(len);
    const src = this.sourceRecords;
    const indices = this.placedSourceIndices;
    if (src !== null) {
      for (let i = 0; i < len; i += 1) {
        arr[i] = src[indices[i]!]!;
      }
    }
    this.placedRecords = arr;
    this.sourceRecords = null;
    this.placedSourceIndices = EMPTY_I32;
    return arr;
  }

  private growPlacedArrays(minCapacity: number): void {
    const nextCap = Math.max(minCapacity, this.placedCapacity * 2, 16);
    const nextStarts = new Float64Array(nextCap);
    nextStarts.set(this.placedStarts.subarray(0, this.placedLen));
    const nextEnds = new Float64Array(nextCap);
    nextEnds.set(this.placedEnds.subarray(0, this.placedLen));
    const nextRows = new Int32Array(nextCap);
    nextRows.set(this.placedRows.subarray(0, this.placedLen));
    const nextActive = new Uint8Array(nextCap);
    nextActive.set(this.placedActive.subarray(0, this.placedLen));
    if (this.placedRecords === null) {
      const nextSourceIndices = new Int32Array(nextCap);
      nextSourceIndices.set(this.placedSourceIndices.subarray(0, this.placedLen));
      this.placedSourceIndices = nextSourceIndices;
    }
    this.placedStarts = nextStarts;
    this.placedEnds = nextEnds;
    this.placedRows = nextRows;
    this.placedActive = nextActive;
    this.placedCapacity = nextCap;
  }

  private ensurePlacedByKey(): void {
    if (this.placedKeyMaterialized) return;
    this.placed.clear();
    const starts = this.placedStarts;
    const ends = this.placedEnds;
    const active = this.placedActive;
    for (let i = 0, len = this.placedLen; i < len; i += 1) {
      if (active[i] === 0) continue;
      this.placed.set(
        pileupReadPlacementKeyWithCoords(this.placedRecordAt(i), starts[i]!, ends[i]!),
        i
      );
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
        this.placedLen,
        this.placedRecords,
        this.sourceRecords,
        this.placedSourceIndices,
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
    if (!row || row.len === 0) return true;
    if (s >= row.maxEnd) return true;
    const starts = row.starts;
    const ends = row.ends;
    const ids = row.ids;
    const active = this.placedActive;
    const len = row.len;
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
    recordIndex: number,
    isBinary: boolean,
    s: number,
    e: number,
    maxRows: number,
    cursors: number[],
    baselineCursors: number[],
    occupiedPrefix: OccupiedRowPrefix | null
  ): number {
    if (maxRows <= 0) return -1;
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
          for (let i = 0; i < overflowLen; i++) {
            const pid = overflow[i]!;
            if (ends[pid]! === e && samePlacementIdentity(this.placedRecordAt(pid), record)) {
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
        const binaryRecord = record as unknown as {
          _layoutId: number;
          _layoutRow: number;
          readonly binaryPayload: object;
        };
        if (binaryRecord._layoutId === baseline.layoutId) {
          r = binaryRecord._layoutRow < maxRows ? binaryRecord._layoutRow : -1;
        } else {
          let payloadInBaseline = false;
          if (baseline.binaryPayloads !== null) {
            const payload = binaryRecord.binaryPayload;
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
              const bActive = baseline.placedActive;
              let cursor = occupiedPrefix.baselineStartCursor;
              const len = baseline.placedLen;
              while (cursor < len && bStarts[cursor]! < s) cursor++;
              occupiedPrefix.baselineStartCursor = cursor;
              for (let j = cursor; j < len; j++) {
                if (bStarts[j]! !== s) break;
                if (
                  bActive[j]! !== 0 &&
                  bEnds[j]! === e &&
                  samePlacementIdentity(baseline.placedRecordAt(j), record)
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
            const bActive = baseline.placedActive;
            let cursor = occupiedPrefix.baselineStartCursor;
            const len = baseline.placedLen;
            while (cursor < len && bStarts[cursor]! < s) cursor++;
            occupiedPrefix.baselineStartCursor = cursor;
            for (let j = cursor; j < len; j++) {
              if (bStarts[j]! !== s) break;
              if (
                bActive[j]! !== 0 &&
                bEnds[j]! === e &&
                samePlacementIdentity(baseline.placedRecordAt(j), record)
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
            for (let j = 0; j < maxRows; j++) {
              if (flatEnds[j]! <= s) {
                r = j;
                break;
              }
            }
            if (r < 0) {
              let minSeen = flatEnds[0]!;
              for (let j = 1; j < maxRows; j++) {
                const endVal = flatEnds[j]!;
                if (endVal < minSeen) minSeen = endVal;
              }
              occupiedPrefix.minFlatRowEnd = minSeen;
              return -1;
            }
          } else {
            let allBlockedByFlat = true;
            for (let j = 0; j < maxRows; j++) {
              if (flatEnds[j]! <= s) {
                if (baseline.rowClear(j, s, e, baselineCursors)) {
                  r = j;
                  break;
                }
                allBlockedByFlat = false;
              }
            }
            if (r < 0) {
              if (allBlockedByFlat) {
                let minSeen = flatEnds[0]!;
                for (let j = 1; j < maxRows; j++) {
                  const endVal = flatEnds[j]!;
                  if (endVal < minSeen) minSeen = endVal;
                }
                occupiedPrefix.minFlatRowEnd = minSeen;
              }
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
      this.rows.push(createCompactRow(this.initialRowCapacity));
    }
    const pid = this.placedLen;
    const row = this.rows[r]!;
    const rowLen = row.len;
    if (rowLen >= row.cap) {
      growCompactRow(row);
    }
    const rowStarts = row.starts;
    const rowEnds = row.ends;
    const rowIds = row.ids;
    if (rowLen === 0 || s >= row.maxEnd) {
      cursors[r] = rowLen;
      rowStarts[rowLen] = s;
      rowEnds[rowLen] = e;
      rowIds[rowLen] = pid;
      row.len = rowLen + 1;
    } else {
      let lo = 0;
      let hi = rowLen;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (rowStarts[m]! < s) lo = m + 1;
        else hi = m;
      }
      for (let k = rowLen; k > lo; k -= 1) {
        rowStarts[k] = rowStarts[k - 1]!;
        rowEnds[k] = rowEnds[k - 1]!;
        rowIds[k] = rowIds[k - 1]!;
      }
      rowStarts[lo] = s;
      rowEnds[lo] = e;
      rowIds[lo] = pid;
      row.len = rowLen + 1;
      cursors[r] = lo;
    }
    if (row.len === 1 || e > row.maxEnd) row.maxEnd = e;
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
    if (pid >= this.placedCapacity) {
      this.growPlacedArrays(pid + 1);
    }
    this.placedStarts[pid] = s;
    this.placedEnds[pid] = e;
    this.placedRows[pid] = r;
    this.placedActive[pid] = 1;
    if (this.placedRecords !== null) {
      this.placedRecords[pid] = record;
    } else {
      this.placedSourceIndices[pid] = recordIndex;
    }
    this.placedLen = pid + 1;
    this.placedCount += 1;
    if (occupiedPrefix && isBinary) {
      const payload = (record as unknown as { readonly binaryPayload: object }).binaryPayload;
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
    if (n > 0 && maxRows > 0) {
      this.initialRowCapacity = Math.max(16, Math.min(2048, Math.ceil((n / maxRows) * 1.25)));
      if (this.placedLen === 0) {
        this.placedCapacity = n;
        this.placedStarts = new Float64Array(n);
        this.placedEnds = new Float64Array(n);
        this.placedRows = new Int32Array(n);
        this.placedActive = new Uint8Array(n);
        this.placedSourceIndices = new Int32Array(n);
        this.sourceRecords = records;
        this.placedRecords = null;
      } else {
        if (this.sourceRecords !== null && this.sourceRecords !== records) {
          this.materializePlacedRecords();
        }
        if (this.placedLen + n > this.placedCapacity) {
          this.growPlacedArrays(this.placedLen + n);
        }
      }
    }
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
    const records = job.records;
    const order = job.order;
    const rows = job.rows;
    const maxRows = job.maxRows;
    const rowCursors = job.rowCursors;
    const baselineRowCursors = job.baselineRowCursors;
    const occupiedPrefix = job.occupiedPrefix;
    const stats = job.recordStats;
    let startBp = stats.startBp;
    let endBp = stats.endBp;
    let earliestEndBp = stats.earliestEndBp;
    let latestStartBp = stats.latestStartBp;
    let forwardReadCount = stats.forwardReadCount;
    let reverseReadCount = stats.reverseReadCount;
    let pairedReadCount = stats.pairedReadCount;
    let rowCount = job.rowCount;
    let hiddenReadCount = job.hiddenReadCount;

    for (let ordinal = startedAt; ordinal < limit; ordinal++) {
      const idx = order !== null ? order[ordinal]! : ordinal;
      const rec = records[idx]!;
      const recStart = rec.start;
      const recEnd = rec.end;
      if (recStart < startBp) startBp = recStart;
      if (recEnd > endBp) endBp = recEnd;
      if (recEnd < earliestEndBp) earliestEndBp = recEnd;
      if (recStart > latestStartBp) latestStartBp = recStart;
      const isBinary = isBinaryPileupRecord(rec);
      if (isBinary) {
        const flag = rec.flag;
        if ((flag & 0x10) !== 0) reverseReadCount += 1;
        else forwardReadCount += 1;
        if ((flag & 0x1) !== 0) pairedReadCount += 1;
      } else {
        if (rec.strand === '-') reverseReadCount += 1;
        else forwardReadCount += 1;
        if ((rec.flag !== undefined && (rec.flag & 0x1) !== 0) || rec.pair?.paired === true) {
          pairedReadCount += 1;
        }
      }
      const row = this.place(
        rec,
        idx,
        isBinary,
        recStart,
        recEnd,
        maxRows,
        rowCursors,
        baselineRowCursors,
        occupiedPrefix
      );
      rows[idx] = row;
      if (row < 0) hiddenReadCount += 1;
      else if (row + 1 > rowCount) rowCount = row + 1;
    }

    stats.startBp = startBp;
    stats.endBp = endBp;
    stats.earliestEndBp = earliestEndBp;
    stats.latestStartBp = latestStartBp;
    stats.forwardReadCount = forwardReadCount;
    stats.reverseReadCount = reverseReadCount;
    stats.pairedReadCount = pairedReadCount;
    job.rowCount = rowCount;
    job.hiddenReadCount = hiddenReadCount;
    job.processedCount = limit;
    job.complete = limit >= job.totalCount;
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
    const len = this.placedLen;
    copy.minPlacedStart = this.minPlacedStart;
    copy.maxPlacedStart = this.maxPlacedStart;
    copy.globalMaxEnd = this.globalMaxEnd;
    copy.placedCount = this.placedCount;
    copy.placedLen = len;
    copy.placedCapacity = len;
    copy.placedInStartOrderSorted = this.placedInStartOrderSorted;
    copy.initialRowCapacity = this.initialRowCapacity;
    copy.placedStarts = this.placedStarts.slice(0, len);
    copy.placedEnds = this.placedEnds.slice(0, len);
    copy.placedRows = this.placedRows.slice(0, len);
    copy.placedActive = this.placedActive.slice(0, len);
    const copiedRecords = new Array<PileupRecord>(len);
    for (let i = 0; i < len; i += 1) {
      const rec = this.placedRecordAt(i);
      copiedRecords[i] = rec;
      if (copy.placedActive[i] !== 0) {
        copy.placedByRecord.set(rec, i);
      }
    }
    copy.placedRecords = copiedRecords;
    copy.rows = this.rows.map((row) => ({
      maxEnd: row.maxEnd,
      len: row.len,
      cap: row.len,
      starts: row.starts.slice(0, row.len),
      ends: row.ends.slice(0, row.len),
      ids: row.ids.slice(0, row.len),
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
            const rec = this.placedRecordAt(pid);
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
    for (let i = 0, len = row.len; i < len; i += 1) {
      const pid = ids[i]!;
      if (active[pid] === 0) continue;
      const e = ends[i]!;
      starts[write] = starts[i]!;
      ends[write] = e;
      ids[write] = pid;
      if (e > maxEnd) maxEnd = e;
      write += 1;
    }
    row.len = write;
    row.maxEnd = maxEnd;
  }

  retainedPlacementCount(): number {
    return this.placedCount;
  }

  retainedIntervalCount(): number {
    let count = 0;
    for (const row of this.rows) count += row.len;
    return count;
  }

  reset(): void {
    this.placed.clear();
    this.placedKeyMaterialized = false;
    this.placedByRecord.clear();
    this.placedCount = 0;
    this.placedLen = 0;
    this.placedCapacity = 0;
    this.binaryStamped = false;
    this.binaryPayloads = null;
    this.placedStarts = EMPTY_F64;
    this.placedEnds = EMPTY_F64;
    this.placedRows = EMPTY_I32;
    this.placedActive = EMPTY_U8;
    this.placedSourceIndices = EMPTY_I32;
    this.sourceRecords = null;
    this.placedRecords = null;
    this.placedInStartOrderSorted = true;
    this.initialRowCapacity = 16;
    this.rows = [];
    this.baseline = null;
    this.minPlacedStart = Infinity;
    this.maxPlacedStart = -Infinity;
    this.globalMaxEnd = -Infinity;
  }
}

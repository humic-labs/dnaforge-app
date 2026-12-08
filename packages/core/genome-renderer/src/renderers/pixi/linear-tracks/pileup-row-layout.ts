import type { PileupRecord } from '@waypoint/genome-data';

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
  sameStartIntervals: IV[];
  baselineStartCursor: number;
  treeSize: number;
  rowMinEndTree: Float64Array;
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
  readHitRecordIndicesByRow: number[][];
  visibleRecordIndices: number[];
  complete: boolean;
}

export interface PileupRowRetainJob {
  activeRecords: ReadonlyArray<PileupRecord>;
  activeKeys: Set<string>;
  activeIndex: number;
  placedIterator: IterableIterator<[string, IV]> | null;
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
  if (a.readId !== b.readId || a.strand !== b.strand) return false;
  if ((a.flag ?? null) !== (b.flag ?? null)) return false;
  const ap = a.pair;
  const bp = b.pair;
  if (ap === bp) return true;
  return (
    (ap?.readNumber ?? null) === (bp?.readNumber ?? null) &&
    (ap?.mateStart ?? null) === (bp?.mateStart ?? null)
  );
}

function findIntervalInSortedOrder(
  ordered: ReadonlyArray<IV>,
  record: PileupRecord,
  s: number,
  e: number
): IV | undefined {
  let lo = 0;
  let hi = ordered.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ordered[mid][0] < s) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < ordered.length; i++) {
    const candidate = ordered[i];
    if (candidate[0] !== s) break;
    if (candidate[3] && candidate[1] === e && samePlacementIdentity(candidate[2], record)) {
      return candidate;
    }
  }
  return undefined;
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
  constructor(
    private readonly recordIndicesByRow: ReadonlyArray<ReadonlyArray<number>>,
    private readonly records: ReadonlyArray<PileupRecord>,
    private readonly visibleRecordIndices: ReadonlyArray<number>
  ) {}

  hitRecordIndex(records: ReadonlyArray<PileupRecord>, row: number, bp: number): number | null {
    const indices = this.recordIndicesByRow[row];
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
    const visible = this.visibleRecordIndices;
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

type IV = [start: number, end: number, record: PileupRecord, active: boolean, row: number];

export class PersistentRowLayout implements PileupRowLayout {
  private placed = new Map<string, IV>();
  private placedKeyMaterialized = false;
  private placedByRecord = new Map<PileupRecord, IV>();
  private placedInStartOrder: IV[] = [];
  private placedInStartOrderSorted = true;
  private rows: { maxEnd: number; iv: IV[] }[] = [];
  private baseline: PersistentRowLayout | null = null;
  private minPlacedStart = Infinity;
  private maxPlacedStart = -Infinity;
  private globalMaxEnd = -Infinity;

  private ensurePlacedByKey(): void {
    if (this.placedKeyMaterialized) return;
    this.placed.clear();
    for (const interval of this.placedByRecord.values()) {
      if (!interval[3]) continue;
      this.placed.set(
        pileupReadPlacementKeyWithCoords(interval[2], interval[0], interval[1]),
        interval
      );
    }
    this.placedKeyMaterialized = true;
  }

  private findPlacedByIdentity(record: PileupRecord, s: number, e: number): IV | undefined {
    if (this.placedByRecord.size === 0 || s < this.minPlacedStart || s > this.maxPlacedStart) {
      return undefined;
    }
    if (this.placedInStartOrderSorted) {
      return findIntervalInSortedOrder(this.placedInStartOrder, record, s, e);
    }
    this.ensurePlacedByKey();
    return this.placed.get(pileupReadPlacementKeyWithCoords(record, s, e));
  }

  private rowClear(r: number, s: number, e: number, cursors: number[]): boolean {
    const row = this.rows[r];
    if (!row || row.iv.length === 0) return true;
    if (s >= row.maxEnd) return true;
    let cursor = cursors[r] ?? 0;
    while (cursor < row.iv.length) {
      const interval = row.iv[cursor];
      if (interval[1] > s && interval[3]) {
        cursors[r] = cursor;
        return interval[0] >= e;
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
    if (occupiedPrefix) {
      if (s > occupiedPrefix.highestStart) {
        occupiedPrefix.highestStart = s;
        occupiedPrefix.sameStartIntervals.length = 0;
      } else {
        const bucket = occupiedPrefix.sameStartIntervals;
        for (let i = 0; i < bucket.length; i++) {
          const existing = bucket[i];
          if (existing[1] === e && samePlacementIdentity(existing[2], record)) {
            return existing[4];
          }
        }
      }
    } else {
      const existingByRef = this.placedByRecord.get(record);
      if (existingByRef !== undefined && existingByRef[3]) return existingByRef[4];
      const existing = this.findPlacedByIdentity(record, s, e);
      if (existing !== undefined) return existing[4];
    }

    let inherited: IV | undefined;
    const baseline = this.baseline;
    if (baseline !== null) {
      const inheritedByRef = baseline.placedByRecord.get(record);
      if (inheritedByRef !== undefined && inheritedByRef[3]) {
        inherited = inheritedByRef;
      } else if (s >= baseline.minPlacedStart && s <= baseline.maxPlacedStart) {
        if (occupiedPrefix && baseline.placedInStartOrderSorted) {
          const baseOrdered = baseline.placedInStartOrder;
          let cursor = occupiedPrefix.baselineStartCursor;
          const len = baseOrdered.length;
          while (cursor < len && baseOrdered[cursor][0] < s) cursor++;
          occupiedPrefix.baselineStartCursor = cursor;
          for (let j = cursor; j < len; j++) {
            const candidate = baseOrdered[j];
            if (candidate[0] !== s) break;
            if (candidate[3] && candidate[1] === e && samePlacementIdentity(candidate[2], record)) {
              inherited = candidate;
              break;
            }
          }
        } else {
          inherited = baseline.findPlacedByIdentity(record, s, e);
        }
      }
    }

    let r = inherited && inherited[4] < maxRows ? inherited[4] : -1;
    if (r < 0) {
      if (occupiedPrefix && e > s) {
        const { rowMinEndTree, treeSize } = occupiedPrefix;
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

    while (r >= this.rows.length) this.rows.push({ maxEnd: 0, iv: [] });
    const row = this.rows[r];
    const interval: IV = [s, e, record, true, r];
    if (row.iv.length === 0 || s >= row.maxEnd) {
      cursors[r] = row.iv.length;
      row.iv.push(interval);
    } else {
      let lo = 0;
      let hi = row.iv.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (row.iv[m][0] < s) lo = m + 1;
        else hi = m;
      }
      row.iv.splice(lo, 0, interval);
      cursors[r] = lo;
    }
    if (row.iv.length === 1 || e > row.maxEnd) row.maxEnd = e;
    if (occupiedPrefix) {
      occupiedPrefix.sameStartIntervals.push(interval);
      updateRowMinEndTree(occupiedPrefix.rowMinEndTree, occupiedPrefix.treeSize, r, row.maxEnd);
    }
    if (s < this.minPlacedStart) this.minPlacedStart = s;
    if (s > this.maxPlacedStart) this.maxPlacedStart = s;
    if (e > this.globalMaxEnd) this.globalMaxEnd = e;
    if (
      this.placedInStartOrderSorted &&
      this.placedInStartOrder.length > 0 &&
      s < this.placedInStartOrder[this.placedInStartOrder.length - 1][0]
    ) {
      this.placedInStartOrderSorted = false;
    }
    this.placedInStartOrder.push(interval);
    this.placedByRecord.set(record, interval);
    if (this.placedKeyMaterialized) {
      this.placed.set(pileupReadPlacementKeyWithCoords(record, s, e), interval);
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
            const { treeSize, tree } = createRowMinEndTree(maxRows);
            return {
              highestStart: -Infinity,
              sameStartIntervals: [],
              baselineStartCursor: 0,
              treeSize,
              rowMinEndTree: tree,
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
      readHitRecordIndicesByRow: Array.from({ length: maxRows }, () => []),
      visibleRecordIndices: [],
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
      if (rec.pair?.paired === true) job.recordStats.pairedReadCount++;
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
      else {
        job.readHitRecordIndicesByRow[row].push(idx);
        job.visibleRecordIndices.push(idx);
        if (row + 1 > job.rowCount) job.rowCount = row + 1;
      }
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
    return {
      rows: job.rows,
      recordStats: job.recordStats,
      rowCount: job.rowCount,
      hiddenReadCount: job.hiddenReadCount,
      readHitIndex: new PileupReadHitIndex(
        job.readHitRecordIndicesByRow,
        job.records,
        job.visibleRecordIndices
      ),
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
    const ivCloneMap = new Map<IV, IV>();
    copy.rows = this.rows.map((row) => ({
      maxEnd: row.maxEnd,
      iv: row.iv.map((interval) => {
        const cloned: IV = [...interval];
        ivCloneMap.set(interval, cloned);
        if (cloned[3]) copy.placedByRecord.set(cloned[2], cloned);
        return cloned;
      }),
    }));
    copy.placedInStartOrderSorted = this.placedInStartOrderSorted;
    for (let i = 0; i < this.placedInStartOrder.length; i++) {
      const orig = this.placedInStartOrder[i];
      if (!orig[3]) continue;
      const cloned = ivCloneMap.get(orig);
      if (cloned) copy.placedInStartOrder.push(cloned);
    }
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
          const [id, interval] = next.value;
          if (!job.activeKeys.has(id)) {
            interval[3] = false;
            this.placed.delete(id);
            this.placedByRecord.delete(interval[2]);
            job.dirtyRows.add(interval[4]);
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
          if (rows.length > 0) {
            this.placedInStartOrder = this.placedInStartOrder.filter((iv) => iv[3]);
          }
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
    row.iv = row.iv.filter((x) => x[3]);
    row.maxEnd = row.iv.reduce((m, x) => (x[1] > m ? x[1] : m), 0);
  }

  retainedPlacementCount(): number {
    return this.placedByRecord.size;
  }

  retainedIntervalCount(): number {
    let count = 0;
    for (const row of this.rows) count += row.iv.length;
    return count;
  }

  reset(): void {
    this.placed.clear();
    this.placedKeyMaterialized = false;
    this.placedByRecord.clear();
    this.placedInStartOrder = [];
    this.placedInStartOrderSorted = true;
    this.rows = [];
    this.baseline = null;
    this.minPlacedStart = Infinity;
    this.maxPlacedStart = -Infinity;
    this.globalMaxEnd = -Infinity;
  }
}

import type { PileupRecord } from '@waypoint/genome-data';

export const READ_ROW_HEIGHT_TARGET_BIN_BP = 16;
const MAX_BINS = 32768;

export interface ReadRowHeightField {
  startBp: number;
  endBp: number;
  binSizeBp: number;
  bins: Uint16Array;
}

export interface ReadRowHeightFieldJob {
  readonly records: ReadonlyArray<PileupRecord> | null;
  readonly rows: Int32Array | null;
  readonly field: ReadRowHeightField | null;
  recordCursor: number;
  binCursor: number;
  binEnd: number;
  height: number;
  complete: boolean;
}

export function beginReadRowHeightFieldJob(
  records: ReadonlyArray<PileupRecord> | null,
  rows: Int32Array | null,
  startBp: number,
  endBp: number
): ReadRowHeightFieldJob {
  const valid =
    records !== null &&
    rows !== null &&
    records.length > 0 &&
    rows.length === records.length &&
    endBp > startBp;
  const span = endBp - startBp;
  const binCount = valid
    ? Math.min(MAX_BINS, Math.max(1, Math.ceil(span / READ_ROW_HEIGHT_TARGET_BIN_BP)))
    : 0;
  return {
    records,
    rows,
    field: valid
      ? { startBp, endBp, binSizeBp: span / binCount, bins: new Uint16Array(binCount) }
      : null,
    recordCursor: 0,
    binCursor: 0,
    binEnd: 0,
    height: 0,
    complete: !valid,
  };
}

export function advanceReadRowHeightFieldJob(
  job: ReadRowHeightFieldJob,
  maxItems: number,
  options?: { workBudgetMs?: number; now?: () => number }
): number {
  if (job.complete || maxItems <= 0) return 0;
  const workBudgetMs = options?.workBudgetMs;
  if (workBudgetMs !== undefined && (!Number.isFinite(workBudgetMs) || workBudgetMs <= 0)) {
    throw new TypeError('read row height work budget must be finite and positive');
  }
  const customClock = options?.now !== undefined;
  const now = options?.now ?? monotonicNow;
  const startedAt = workBudgetMs === undefined ? 0 : now();
  const { records, rows, field } = job;
  if (records === null || rows === null || field === null) return 0;
  const { startBp, endBp, binSizeBp, bins } = field;
  const invBinSizeBp = 1 / binSizeBp;
  const binCount = bins.length;
  const recLen = records.length;
  let consumed = 0;
  if (customClock) {
    while (!job.complete && consumed < maxItems) {
      if (
        consumed > 0 &&
        workBudgetMs !== undefined &&
        (job.binCursor >= job.binEnd || consumed % 32 === 0) &&
        now() - startedAt >= workBudgetMs
      )
        break;
      consumed += 1;
      if (job.binCursor < job.binEnd) {
        const bin = job.binCursor++;
        if (job.height > bins[bin]!) bins[bin] = job.height;
        if (job.binCursor === job.binEnd) job.recordCursor += 1;
      } else {
        const row = rows[job.recordCursor]!;
        if (row < 0) {
          job.recordCursor += 1;
        } else {
          const record = records[job.recordCursor]!;
          const start = Math.max(record.start, startBp);
          const end = Math.min(record.end, endBp);
          if (end <= start) {
            job.recordCursor += 1;
          } else {
            job.binCursor = Math.max(
              0,
              Math.min(binCount - 1, Math.floor((start - startBp) * invBinSizeBp))
            );
            job.binEnd = Math.max(
              job.binCursor + 1,
              Math.min(binCount, Math.ceil((end - startBp) * invBinSizeBp))
            );
            job.height = Math.min(65535, row + 1);
          }
        }
      }
      job.complete = job.recordCursor >= recLen;
    }
    return consumed;
  }

  let recCursor = job.recordCursor;
  if (job.binCursor < job.binEnd) {
    let b = job.binCursor;
    const bEnd = job.binEnd;
    const h = job.height;
    while (b < bEnd && consumed < maxItems) {
      if (h > bins[b]!) bins[b] = h;
      b += 1;
      consumed += 1;
    }
    if (b === bEnd) {
      job.binCursor = 0;
      job.binEnd = 0;
      recCursor += 1;
    } else {
      job.binCursor = b;
      job.recordCursor = recCursor;
      job.complete = false;
      return consumed;
    }
  }
  let readsDone = 0;
  let nextBudgetCheck =
    workBudgetMs === undefined ? 0 : Math.max(4, Math.min(32, Math.floor(workBudgetMs * 8)));
  while (recCursor < recLen && consumed < maxItems) {
    if (workBudgetMs !== undefined && readsDone >= nextBudgetCheck) {
      const elapsed = now() - startedAt;
      if (elapsed >= workBudgetMs) break;
      const remaining = workBudgetMs - elapsed;
      const step =
        elapsed > 0 && readsDone > 0
          ? Math.max(2, Math.min(128, Math.floor((remaining * 0.5) / (elapsed / readsDone))))
          : 128;
      nextBudgetCheck = readsDone + step;
    }
    const row = rows[recCursor]!;
    if (row < 0) {
      recCursor += 1;
      consumed += 1;
      readsDone += 1;
      continue;
    }
    const record = records[recCursor]!;
    const start = record.start > startBp ? record.start : startBp;
    const end = record.end < endBp ? record.end : endBp;
    if (end <= start) {
      recCursor += 1;
      consumed += 1;
      readsDone += 1;
      continue;
    }
    let b0 = Math.floor((start - startBp) * invBinSizeBp);
    if (b0 < 0) b0 = 0;
    else if (b0 >= binCount) b0 = binCount - 1;
    let b1 = Math.ceil((end - startBp) * invBinSizeBp);
    if (b1 <= b0) b1 = b0 + 1;
    else if (b1 > binCount) b1 = binCount;
    const h = row + 1 < 65535 ? row + 1 : 65535;
    const spanBins = b1 - b0;
    if (consumed + spanBins + 1 > maxItems) {
      consumed += 1;
      let b = b0;
      while (b < b1 && consumed < maxItems) {
        if (h > bins[b]!) bins[b] = h;
        b += 1;
        consumed += 1;
      }
      if (b < b1) {
        job.recordCursor = recCursor;
        job.binCursor = b;
        job.binEnd = b1;
        job.height = h;
        job.complete = false;
        return consumed;
      }
      recCursor += 1;
      readsDone += 1;
      continue;
    }
    for (let b = b0; b < b1; b += 1) {
      if (h > bins[b]!) bins[b] = h;
    }
    consumed += spanBins + 1;
    recCursor += 1;
    readsDone += 1;
  }
  job.recordCursor = recCursor;
  job.binCursor = 0;
  job.binEnd = 0;
  job.complete = recCursor >= recLen;
  return consumed;
}

export function isReadRowHeightFieldJobComplete(job: ReadRowHeightFieldJob): boolean {
  return job.complete;
}

export function finishReadRowHeightFieldJob(job: ReadRowHeightFieldJob): ReadRowHeightField | null {
  if (!job.complete) throw new Error('Cannot finish incomplete read row height field');
  return job.field;
}

function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

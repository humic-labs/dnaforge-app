import type { PileupRecord } from '@waypoint/genome-data';

export interface ReadBandTileSignature {
  readonly level: number;
  readonly tileSpanBp: number;
  readonly windowStartBp: number;
  readonly windowEndBp: number;
  readonly tileKeys: ReadonlyMap<number, string>;
}

const READ_BLOCK_SIZE = 256;
interface ReadBlock {
  minStart: number;
  maxEnd: number;
}
const readBlocks = new WeakMap<ReadonlyArray<PileupRecord>, ReadBlock[]>();
const indexedReadArrays = new WeakSet<ReadonlyArray<PileupRecord>>();
const readBandTileSignatures = new WeakMap<ReadonlyArray<PileupRecord>, ReadBandTileSignature>();

function getOrBuildReadBlocks(records: ReadonlyArray<PileupRecord>): ReadBlock[] | undefined {
  const existing = readBlocks.get(records);
  if (existing !== undefined) return existing;
  if (!indexedReadArrays.has(records) || records.length < READ_BLOCK_SIZE) return undefined;
  const blocks: ReadBlock[] = [];
  for (let first = 0; first < records.length; first += READ_BLOCK_SIZE) {
    const limit = Math.min(first + READ_BLOCK_SIZE, records.length);
    let minStart = Infinity;
    let maxEnd = -Infinity;
    for (let index = first; index < limit; index++) {
      const rec = records[index]!;
      if (rec.start < minStart) minStart = rec.start;
      if (rec.end > maxEnd) maxEnd = rec.end;
    }
    blocks.push({ minStart, maxEnd });
  }
  readBlocks.set(records, blocks);
  return blocks;
}

export function indexImmutablePileupReads(
  records: PileupRecord[],
  tileSignature?: ReadBandTileSignature
): PileupRecord[] {
  if (tileSignature) {
    readBandTileSignatures.set(records, tileSignature);
  }
  if (records.length >= READ_BLOCK_SIZE) {
    indexedReadArrays.add(records);
  }
  return records;
}

export function readBandsHaveEqualTileSignature(
  left: ReadonlyArray<PileupRecord>,
  right: ReadonlyArray<PileupRecord>
): boolean | null {
  const a = readBandTileSignatures.get(left);
  const b = readBandTileSignatures.get(right);
  if (!a || !b) return null;
  if (
    a.level !== b.level ||
    a.tileSpanBp !== b.tileSpanBp ||
    a.windowStartBp !== b.windowStartBp ||
    a.windowEndBp !== b.windowEndBp ||
    a.tileKeys.size !== b.tileKeys.size
  ) {
    return false;
  }
  for (const [idx, keyA] of a.tileKeys) {
    if (b.tileKeys.get(idx) !== keyA) return false;
  }
  return true;
}

export function readBandsShareVisibleTiles(
  candidate: ReadonlyArray<PileupRecord>,
  incoming: ReadonlyArray<PileupRecord>,
  startBp: number,
  endBp: number
): boolean | null {
  if (!(endBp > startBp)) return null;
  const a = readBandTileSignatures.get(candidate);
  const b = readBandTileSignatures.get(incoming);
  if (!a || !b || a.level !== b.level || a.tileSpanBp !== b.tileSpanBp || !(a.tileSpanBp > 0)) {
    return null;
  }
  if (
    a.windowStartBp > startBp ||
    a.windowEndBp < endBp ||
    b.windowStartBp > startBp ||
    b.windowEndBp < endBp
  ) {
    return false;
  }
  const firstTile = Math.max(0, Math.floor(startBp / a.tileSpanBp));
  const lastTileExclusive = Math.ceil(endBp / a.tileSpanBp);
  for (let idx = firstTile; idx < lastTileExclusive; idx += 1) {
    const keyA = a.tileKeys.get(idx);
    if (keyA === undefined || keyA !== b.tileKeys.get(idx)) return false;
  }
  return true;
}

export function hasAnyVisiblePileupRead(
  records: ReadonlyArray<PileupRecord>,
  startBp: number,
  endBp: number
): boolean {
  const len = records.length;
  if (len === 0 || !(endBp > startBp)) return false;
  if (readBandTileSignatures.has(records)) {
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (records[mid]!.start < startBp) lo = mid + 1;
      else hi = mid;
    }
    if (lo < len) {
      const atLo = records[lo]!;
      if (atLo.start < endBp && atLo.end > startBp) return true;
    }
    const backFloor = lo > 512 ? lo - 512 : 0;
    for (let i = lo - 1; i >= backFloor; i -= 1) {
      const rec = records[i]!;
      if (rec.end > startBp && rec.start < endBp) return true;
    }
    if (backFloor === 0) return false;
  }
  const blocks = getOrBuildReadBlocks(records);
  if (!blocks) {
    for (let i = 0; i < len; i += 1) {
      const rec = records[i]!;
      if (rec.end > startBp && rec.start < endBp) return true;
    }
    return false;
  }
  for (let b = 0; b < blocks.length; b += 1) {
    const block = blocks[b]!;
    if (block.maxEnd <= startBp || block.minStart >= endBp) continue;
    const first = b * READ_BLOCK_SIZE;
    const limit = Math.min(first + READ_BLOCK_SIZE, len);
    for (let i = first; i < limit; i += 1) {
      const rec = records[i]!;
      if (rec.end > startBp && rec.start < endBp) return true;
    }
  }
  return false;
}

function readScanRange(records: ReadonlyArray<PileupRecord>, startBp: number, endBp: number) {
  const blocks = getOrBuildReadBlocks(records);
  if (!blocks) return { first: 0, limit: records.length };
  const outside = (block: ReadBlock) => block.maxEnd <= startBp || block.minStart >= endBp;
  let first = 0;
  let limit = blocks.length;
  while (first < limit && outside(blocks[first])) first++;
  while (limit > first && outside(blocks[limit - 1])) limit--;
  return {
    first: Math.min(first * READ_BLOCK_SIZE, records.length),
    limit: Math.min(limit * READ_BLOCK_SIZE, records.length),
  };
}

export interface ReadVisibleMembershipJob {
  readonly candidateLimit: number;
  readonly incomingLimit: number;
  readonly candidate: ReadonlyArray<PileupRecord>;
  readonly incoming: ReadonlyArray<PileupRecord>;
  readonly candidateRows: Int32Array | null;
  readonly startBp: number;
  readonly endBp: number;
  candidateCursor: number;
  incomingCursor: number;
  candidateNext: PileupRecord | null;
  incomingNext: PileupRecord | null;
  candidateDone: boolean;
  incomingDone: boolean;
  complete: boolean;
  equivalent: boolean;
}

export function beginReadVisibleMembershipJob(
  candidate: ReadonlyArray<PileupRecord>,
  incoming: ReadonlyArray<PileupRecord>,
  startBp: number,
  endBp: number,
  candidateRows: Int32Array | null = null
): ReadVisibleMembershipJob {
  const valid =
    Number.isFinite(startBp) &&
    Number.isFinite(endBp) &&
    endBp > startBp &&
    (candidateRows === null || candidateRows.length === candidate.length);
  const candidateRange = readScanRange(candidate, startBp, endBp);
  const incomingRange = readScanRange(incoming, startBp, endBp);
  return {
    candidate,
    incoming,
    candidateRows,
    startBp,
    endBp,
    candidateCursor: candidateRange.first,
    incomingCursor: incomingRange.first,
    candidateLimit: candidateRange.limit,
    incomingLimit: incomingRange.limit,
    candidateNext: null,
    incomingNext: null,
    candidateDone: false,
    incomingDone: false,
    complete: !valid || (candidate === incoming && candidateRows === null),
    equivalent: valid && candidate === incoming && candidateRows === null,
  };
}

export function advanceReadVisibleMembershipJob(
  job: ReadVisibleMembershipJob,
  maxItems: number,
  options?: { workBudgetMs?: number; now?: () => number }
): number {
  if (job.complete || maxItems <= 0) return 0;
  const workBudgetMs = options?.workBudgetMs;
  if (workBudgetMs !== undefined && (!Number.isFinite(workBudgetMs) || workBudgetMs <= 0)) {
    throw new TypeError('visible read membership work budget must be finite and positive');
  }
  const customClock = options?.now !== undefined;
  const now = options?.now ?? monotonicNow;
  const startedAt = workBudgetMs === undefined ? 0 : now();
  let consumed = 0;
  let nextBudgetCheck =
    workBudgetMs === undefined
      ? 0
      : customClock
        ? 4
        : Math.max(4, Math.min(1024, Math.floor(workBudgetMs * 256)));
  while (!job.complete && consumed < maxItems) {
    if (workBudgetMs !== undefined && consumed >= nextBudgetCheck) {
      const elapsed = now() - startedAt;
      if (elapsed >= workBudgetMs) break;
      if (customClock) {
        nextBudgetCheck = consumed + 4;
      } else {
        const remaining = workBudgetMs - elapsed;
        const step =
          elapsed > 0 && consumed > 0
            ? Math.max(4, Math.min(1024, Math.floor((remaining * 0.5) / (elapsed / consumed))))
            : 1024;
        nextBudgetCheck = consumed + step;
      }
    }
    if (job.candidateNext === null && !job.candidateDone) {
      if (job.candidateCursor < job.candidateLimit) {
        const index = job.candidateCursor++;
        const record = job.candidate[index];
        if (record.end > job.startBp && record.start < job.endBp) {
          if (job.candidateRows !== null && job.candidateRows[index] < 0) {
            job.complete = true;
            job.equivalent = false;
          } else job.candidateNext = record;
        }
        consumed += 1;
        continue;
      }
      job.candidateDone = true;
    }
    if (job.incomingNext === null && !job.incomingDone) {
      if (job.incomingCursor < job.incomingLimit) {
        const record = job.incoming[job.incomingCursor++];
        if (record.end > job.startBp && record.start < job.endBp) job.incomingNext = record;
        consumed += 1;
        continue;
      }
      job.incomingDone = true;
    }
    if (job.candidateNext === null || job.incomingNext === null) {
      job.complete = true;
      job.equivalent = job.candidateNext === null && job.incomingNext === null;
    } else if (job.candidateNext !== job.incomingNext) {
      job.complete = true;
      job.equivalent = false;
    } else {
      job.candidateNext = null;
      job.incomingNext = null;
    }
  }
  return consumed;
}

export function isReadVisibleMembershipJobComplete(job: ReadVisibleMembershipJob): boolean {
  return job.complete;
}

export function finishReadVisibleMembershipJob(job: ReadVisibleMembershipJob): boolean {
  if (!job.complete) throw new Error('Cannot finish incomplete visible read membership');
  return job.equivalent;
}

function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

import { BbiReaderWorkerClient, type BbiRequestHints } from './bbi-reader-worker-client';
import type {
  BbiHeaderSummary,
  BbiIntervalFeature,
  BbiQueryRegion,
  BbiQuantitativeRegion,
  BbiRangeGrant,
  BbiReaderWorkerLike,
} from './bbi-reader-worker-protocol';
import BbiReaderWorker from './bbi-reader-worker?worker&inline';

const MIN_POOL_WORKERS = 2;
const MAX_POOL_WORKERS = 4;

export interface BbiReaderRuntimeClient {
  open(
    sourceKey: string,
    format: 'bigwig' | 'bigbed',
    grant: BbiRangeGrant,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<BbiHeaderSummary>;
  peekOpen(
    sourceKey: string,
    format: 'bigwig' | 'bigbed'
  ): { readonly header: BbiHeaderSummary; readonly expiresAtMs: number } | null;
  queryQuantitative(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    basesPerSpan: number,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<ReadonlyArray<BbiQuantitativeRegion>>;
  queryIntervals(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>>;
  closeSource(sourceKey: string): Promise<void>;
  hasFailed(): boolean;
  dispose(): void;
}

function defaultPoolSize(): number {
  const concurrency =
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    Number.isFinite(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : 4;
  return Math.max(MIN_POOL_WORKERS, Math.min(MAX_POOL_WORKERS, Math.floor(concurrency / 2)));
}

export class BbiReaderWorkerPool implements BbiReaderRuntimeClient {
  private readonly maxWorkers: number;
  private readonly createWorker: () => BbiReaderWorkerLike;
  private readonly slots: Array<BbiReaderWorkerClient | null>;
  private readonly slotLoads: number[];
  private readonly sourceToSlot = new Map<string, number>();
  private disposed = false;

  constructor(options: {
    readonly maxWorkers?: number;
    readonly createWorker?: () => BbiReaderWorkerLike;
  } = {}) {
    this.maxWorkers = Math.max(1, Math.min(8, Math.floor(options.maxWorkers ?? defaultPoolSize())));
    this.createWorker = options.createWorker ?? (() => new BbiReaderWorker());
    this.slots = new Array<BbiReaderWorkerClient | null>(this.maxWorkers).fill(null);
    this.slotLoads = new Array<number>(this.maxWorkers).fill(0);
    this.slots[0] = new BbiReaderWorkerClient(this.createWorker());
  }

  open(
    sourceKey: string,
    format: 'bigwig' | 'bigbed',
    grant: BbiRangeGrant,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<BbiHeaderSummary> {
    if (this.disposed) return Promise.reject(new Error('BBI reader worker pool was disposed.'));
    return this.clientForSource(sourceKey).open(sourceKey, format, grant, signal, hints);
  }

  peekOpen(
    sourceKey: string,
    format: 'bigwig' | 'bigbed'
  ): { readonly header: BbiHeaderSummary; readonly expiresAtMs: number } | null {
    if (this.disposed) return null;
    const slot = this.sourceToSlot.get(sourceKey);
    if (slot === undefined) return null;
    const client = this.slots[slot];
    if (!client || client.hasFailed()) return null;
    return client.peekOpen(sourceKey, format);
  }

  queryQuantitative(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    basesPerSpan: number,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<ReadonlyArray<BbiQuantitativeRegion>> {
    if (this.disposed) return Promise.reject(new Error('BBI reader worker pool was disposed.'));
    return this.clientForSource(sourceKey).queryQuantitative(
      sourceKey,
      regions,
      basesPerSpan,
      signal,
      hints
    );
  }

  queryIntervals(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>> {
    if (this.disposed) return Promise.reject(new Error('BBI reader worker pool was disposed.'));
    return this.clientForSource(sourceKey).queryIntervals(sourceKey, regions, signal, hints);
  }

  async closeSource(sourceKey: string): Promise<void> {
    const slot = this.sourceToSlot.get(sourceKey);
    this.sourceToSlot.delete(sourceKey);
    if (slot === undefined) return;
    this.slotLoads[slot] = Math.max(0, this.slotLoads[slot] - 1);
    const client = this.slots[slot];
    if (!client || client.hasFailed()) return;
    await client.closeSource(sourceKey);
  }

  hasFailed(): boolean {
    const spawned = this.slots.filter((slot): slot is BbiReaderWorkerClient => slot !== null);
    return spawned.length > 0 && spawned.every((slot) => slot.hasFailed());
  }

  get activeWorkerCount(): number {
    return this.slots.filter((slot) => slot !== null && !slot.hasFailed()).length;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let index = 0; index < this.slots.length; index += 1) {
      this.slots[index]?.dispose();
      this.slots[index] = null;
      this.slotLoads[index] = 0;
    }
    this.sourceToSlot.clear();
  }

  private clientForSource(sourceKey: string): BbiReaderWorkerClient {
    let slot = this.sourceToSlot.get(sourceKey);
    if (slot === undefined) {
      slot = this.pickSlot();
      this.sourceToSlot.set(sourceKey, slot);
      this.slotLoads[slot] += 1;
    }
    const existing = this.slots[slot];
    if (existing && !existing.hasFailed()) return existing;
    if (existing) {
      existing.dispose();
      this.clearSlotSources(slot);
      this.sourceToSlot.set(sourceKey, slot);
      this.slotLoads[slot] = 1;
    }
    const replacement = new BbiReaderWorkerClient(this.createWorker());
    this.slots[slot] = replacement;
    return replacement;
  }

  private pickSlot(): number {
    let bestSlot = 0;
    let bestLoad = this.slotLoads[0];
    for (let index = 1; index < this.slots.length; index += 1) {
      const load = this.slotLoads[index];
      if (load < bestLoad) {
        bestLoad = load;
        bestSlot = index;
      }
    }
    return bestSlot;
  }

  private clearSlotSources(slot: number): void {
    for (const [key, assigned] of [...this.sourceToSlot.entries()]) {
      if (assigned === slot) this.sourceToSlot.delete(key);
    }
    this.slotLoads[slot] = 0;
  }
}

let sharedPool: BbiReaderWorkerPool | null = null;

export function getBbiReaderWorkerClient(): BbiReaderRuntimeClient {
  if (sharedPool?.hasFailed()) {
    sharedPool.dispose();
    sharedPool = null;
  }
  if (sharedPool) return sharedPool;
  sharedPool = new BbiReaderWorkerPool();
  return sharedPool;
}

export function disposeBbiReaderWorkerClient(): void {
  sharedPool?.dispose();
  sharedPool = null;
}

import { stat } from 'node:fs/promises';
import type { AssemblyAnnotationSceneReadRequest } from '../../shared/indexed-genome';
import type { AssemblyAnnotationSearchSourceContinuityEntryV1 } from './assembly-annotation-search-cache';

const MAX_RESIDENT_AUTHORITIES = 2;
const MAX_PENDING_AUTHORITIES = 8;
const MAX_AUTHORITY_CLAIMERS = 8;

export interface SearchSourceStat {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs?: number;
}

interface AuthorityEntry<Result> {
  readonly key: string;
  readonly promise: Promise<Result | null>;
  claimers: number;
  settled: boolean;
  invalidated: boolean;
}

export abstract class AssemblySearchAuthority<Result extends { readonly status: string }> {
  private readonly entries = new Map<string, AuthorityEntry<Result>>();

  #kind: string;

  protected constructor(kind: 'Annotation' | 'Protein') {
    this.#kind = kind;
  }

  protected claim(
    source: AssemblyAnnotationSceneReadRequest,
    load: () => Promise<Result | null>
  ): AuthorityEntry<Result> {
    const entry = this.getOrLoad(source, load);
    if (entry.claimers >= MAX_AUTHORITY_CLAIMERS) {
      throw new Error(`${this.#kind} search authority claimant capacity is full.`);
    }
    entry.claimers += 1;
    return entry;
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      if (entry.settled) this.entries.delete(entry.key);
      else entry.invalidated = true;
    }
  }

  invalidate(source: AssemblyAnnotationSceneReadRequest): boolean {
    const entry = this.entries.get(authorityKey(source));
    if (!entry) return false;
    if (entry.settled) return this.entries.delete(entry.key);
    entry.invalidated = true;
    return true;
  }

  residentCountForTests(): number {
    return this.entries.size;
  }

  private getOrLoad(
    source: AssemblyAnnotationSceneReadRequest,
    load: () => Promise<Result | null>
  ): AuthorityEntry<Result> {
    const key = authorityKey(source);
    const incumbent = this.entries.get(key);
    if (incumbent) {
      if (incumbent.invalidated) {
        throw new Error(`${this.#kind} search authority invalidation is still settling.`);
      }
      this.entries.delete(key);
      this.entries.set(key, incumbent);
      return incumbent;
    }

    const pendingCount = [...this.entries.values()].filter((entry) => !entry.settled).length;
    if (pendingCount >= MAX_PENDING_AUTHORITIES) {
      throw new Error(`${this.#kind} search authority preparation capacity is full.`);
    }

    const entry: AuthorityEntry<Result> = {
      key,
      promise: load(),
      claimers: 0,
      settled: false,
      invalidated: false,
    };
    this.entries.set(key, entry);
    void entry.promise.then(
      (result) => {
        entry.settled = true;
        if (entry.invalidated || !result || result.status === 'miss') this.evict(entry);
        else this.trimResidentAuthorities();
      },
      () => {
        entry.settled = true;
        this.evict(entry);
      }
    );
    return entry;
  }

  private trimResidentAuthorities(): void {
    for (;;) {
      const resident = [...this.entries.values()].filter(
        (entry) => entry.settled && !entry.invalidated
      );
      if (resident.length <= MAX_RESIDENT_AUTHORITIES) return;
      this.entries.delete(resident[0]!.key);
    }
  }

  protected evict(entry: AuthorityEntry<Result>): void {
    if (!entry.settled) {
      entry.invalidated = true;
      return;
    }
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
  }
}

export async function sourceContinuityMatches(
  expected: readonly AssemblyAnnotationSearchSourceContinuityEntryV1[],
  statSource: ((path: string) => Promise<SearchSourceStat>) | undefined,
  signal: AbortSignal | undefined,
  throwIfCancelled: (signal: AbortSignal | undefined) => void
): Promise<boolean> {
  const statFn = statSource ?? stat;
  try {
    const observed = await Promise.all(
      expected.map(async (entry) => {
        const current = await statFn(entry.sourcePath);
        return (
          current.size === entry.size &&
          current.mtimeMs === entry.mtimeMs &&
          (current.ctimeMs ?? null) === entry.ctimeMs
        );
      })
    );
    throwIfCancelled(signal);
    return observed.every(Boolean);
  } catch (error) {
    if (signal?.aborted) throw error;
    return false;
  }
}

function authorityKey(source: AssemblyAnnotationSceneReadRequest): string {
  return JSON.stringify([
    source.workspaceRoot,
    source.assemblyId,
    source.datasetContract,
    source.scope,
    source.chromosomes.map(({ chrom, length, sourcePath, manifest }) => [
      chrom,
      length,
      sourcePath ?? '',
      manifest?.fastaPath ?? '',
      manifest?.faiPath ?? '',
      manifest?.gffPath ?? '',
      manifest?.tbiPath ?? '',
    ]),
  ]);
}

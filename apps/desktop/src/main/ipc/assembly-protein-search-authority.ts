import {
  AssemblySearchAuthority,
  sourceContinuityMatches,
  type SearchSourceStat,
} from './assembly-search-authority';

import type {
  AssemblyAnnotationSceneReadRequest,
  AssemblyProteinSearchQueryResultV1,
} from '../../shared/indexed-genome';
import {
  readAssemblyProteinSearchCacheIndex,
  type AssemblyProteinSearchCacheIndexHit,
  type AssemblyProteinSearchCacheIndexReadResult,
} from './assembly-protein-search-cache';
import { queryAssemblyProteinSearchIndexHitOrMiss } from './assembly-protein-search-query';

interface AuthorityDeps {
  readonly assertSafePath: (path: string) => Promise<void>;
  readonly readCacheIndex?: (
    request: AssemblyAnnotationSceneReadRequest,
    deps: { assertSafePath: (path: string) => Promise<void> }
  ) => Promise<AssemblyProteinSearchCacheIndexReadResult | null>;
  readonly queryCacheHit?: (
    hit: AssemblyProteinSearchCacheIndexHit,
    query: string,
    limit: number,
    deps: { signal?: AbortSignal }
  ) => Promise<AssemblyProteinSearchQueryResultV1>;
  readonly statSource?: (path: string) => Promise<SearchSourceStat>;
}

export class AssemblyProteinSearchAuthority extends AssemblySearchAuthority<AssemblyProteinSearchCacheIndexReadResult> {
  constructor() {
    super('Protein');
  }

  async query(
    source: AssemblyAnnotationSceneReadRequest,
    query: string,
    limit: number,
    signal: AbortSignal | undefined,
    deps: AuthorityDeps
  ): Promise<AssemblyProteinSearchQueryResultV1 | null> {
    throwIfCancelled(signal);
    const entry = this.claim(source, () =>
      (deps.readCacheIndex ?? readAssemblyProteinSearchCacheIndex)(source, {
        assertSafePath: deps.assertSafePath,
      })
    );
    let cached: AssemblyProteinSearchCacheIndexReadResult | null;
    try {
      cached = await entry.promise;
    } finally {
      entry.claimers -= 1;
    }
    throwIfCancelled(signal);
    if (entry.invalidated) return null;
    if (!cached || cached.status === 'miss') return cached;
    await deps.assertSafePath(cached.payloadPath);
    const result = await (deps.queryCacheHit ?? queryAssemblyProteinSearchIndexHitOrMiss)(
      cached,
      query,
      limit,
      { signal }
    );
    throwIfCancelled(signal);
    if (result.status === 'miss') {
      this.evict(entry);
      return result;
    }
    if (
      !(await sourceContinuityMatches(
        cached.sourceContinuity,
        deps.statSource,
        signal,
        throwIfCancelled
      ))
    ) {
      this.evict(entry);
      return { status: 'miss', fingerprint: cached.fingerprint };
    }
    throwIfCancelled(signal);
    return result;
  }
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error('protein search query was cancelled');
  error.name = 'AbortError';
  throw error;
}

export const assemblyProteinSearchAuthority = new AssemblyProteinSearchAuthority();

import {
  AssemblySearchAuthority,
  sourceContinuityMatches,
  type SearchSourceStat,
} from './assembly-search-authority';

import type {
  AssemblyAnnotationSceneReadRequest,
  AssemblyAnnotationSearchQueryResultV1,
} from '../../shared/indexed-genome';
import {
  readAssemblyAnnotationSearchCacheIndex,
  type AssemblyAnnotationSearchCacheIndexHit,
  type AssemblyAnnotationSearchCacheIndexReadResult,
} from './assembly-annotation-search-cache';
import { queryAssemblyAnnotationSearchIndexHitOrMiss } from './assembly-annotation-search-query';

interface AssemblyAnnotationSearchAuthorityDeps {
  readonly assertSafePath: (path: string) => Promise<void>;
  readonly readCacheIndex?: (
    request: AssemblyAnnotationSceneReadRequest,
    deps: { assertSafePath: (path: string) => Promise<void> }
  ) => Promise<AssemblyAnnotationSearchCacheIndexReadResult | null>;
  readonly queryCacheHit?: (
    hit: AssemblyAnnotationSearchCacheIndexHit,
    query: string,
    limit: number,
    deps: { signal?: AbortSignal }
  ) => Promise<AssemblyAnnotationSearchQueryResultV1>;
  readonly statSource?: (path: string) => Promise<SearchSourceStat>;
}

export class AssemblyAnnotationSearchAuthority extends AssemblySearchAuthority<AssemblyAnnotationSearchCacheIndexReadResult> {
  constructor() {
    super('Annotation');
  }

  async query(
    source: AssemblyAnnotationSceneReadRequest,
    query: string,
    limit: number,
    signal: AbortSignal | undefined,
    deps: AssemblyAnnotationSearchAuthorityDeps
  ): Promise<AssemblyAnnotationSearchQueryResultV1 | null> {
    throwIfCancelled(signal);
    const entry = this.claim(source, () =>
      (deps.readCacheIndex ?? readAssemblyAnnotationSearchCacheIndex)(source, {
        assertSafePath: deps.assertSafePath,
      })
    );
    let cached: AssemblyAnnotationSearchCacheIndexReadResult | null;
    try {
      cached = await entry.promise;
    } finally {
      entry.claimers -= 1;
    }
    throwIfCancelled(signal);
    if (entry.invalidated) return null;
    if (!cached || cached.status === 'miss') return cached;

    await deps.assertSafePath(cached.payloadPath);
    throwIfCancelled(signal);
    const result = await (deps.queryCacheHit ?? queryAssemblyAnnotationSearchIndexHitOrMiss)(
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
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error('annotation search query was cancelled');
  error.name = 'AbortError';
  throw error;
}

export const assemblyAnnotationSearchAuthority = new AssemblyAnnotationSearchAuthority();

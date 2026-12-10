import {
  openRangeReadablePrepackedAnnotationSearchIndexV1,
  type PrepackedAnnotationSearchMatchV1,
  type PrepackedAnnotationSearchRangeIndexV1,
} from '@waypoint/genome-data';

import {
  payloadIdentityMatchesFileStat,
  type AssemblyAnnotationSearchCacheIndexHit,
  type AssemblyAnnotationSearchPayloadFileStatV2,
} from './assembly-annotation-search-cache';
import type { AssemblyAnnotationSearchQueryResultV1 } from '../../shared/indexed-genome';
import {
  openSearchIndexFile,
  readSearchIndexRange,
  SearchIndexSessions,
  type SearchIndexFile,
} from './search-index-sessions';

export interface AssemblyAnnotationSearchQueryFileStat extends AssemblyAnnotationSearchPayloadFileStatV2 {}

export interface AssemblyAnnotationSearchQueryFile extends SearchIndexFile {
  stat(): Promise<AssemblyAnnotationSearchQueryFileStat>;
}

interface AssemblyAnnotationSearchQueryDeps {
  openFile?: (path: string) => Promise<AssemblyAnnotationSearchQueryFile>;
  signal?: AbortSignal;
}

interface DiskQuerySession {
  readonly file: AssemblyAnnotationSearchQueryFile;
  readonly index: PrepackedAnnotationSearchRangeIndexV1;
}

const sessions = new SearchIndexSessions<DiskQuerySession>();

export async function queryAssemblyAnnotationSearchIndexHit(
  hit: AssemblyAnnotationSearchCacheIndexHit,
  query: string,
  limit: number,
  deps: AssemblyAnnotationSearchQueryDeps = {}
): Promise<PrepackedAnnotationSearchMatchV1[]> {
  throwIfQueryCancelled(deps.signal);
  return sessions.read(
    hit,
    () => openQuerySession(hit, deps),
    deps.signal,
    async (session) => {
      throwIfQueryCancelled(deps.signal);
      const currentIdentity = await session.file.stat();
      throwIfQueryCancelled(deps.signal);
      if (!payloadIdentityMatchesFileStat(hit.payloadIdentity, currentIdentity)) {
        throw new Error('annotation search payload changed after validation');
      }
      const matches = await session.index.query(query, limit, { signal: deps.signal });
      throwIfQueryCancelled(deps.signal);
      const finalIdentity = await session.file.stat();
      throwIfQueryCancelled(deps.signal);
      if (!payloadIdentityMatchesFileStat(hit.payloadIdentity, finalIdentity)) {
        throw new Error('annotation search payload changed during query');
      }
      return matches;
    }
  );
}

export async function queryAssemblyAnnotationSearchIndexHitOrMiss(
  hit: AssemblyAnnotationSearchCacheIndexHit,
  query: string,
  limit: number,
  deps: AssemblyAnnotationSearchQueryDeps = {}
): Promise<AssemblyAnnotationSearchQueryResultV1> {
  try {
    const candidates = await queryAssemblyAnnotationSearchIndexHit(hit, query, limit + 1, deps);
    return {
      status: 'hit',
      fingerprint: hit.fingerprint,
      featureCount: hit.manifest.featureCount,
      matches: candidates.slice(0, limit),
      truncated: candidates.length > limit,
    };
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    return { status: 'miss', fingerprint: hit.fingerprint };
  }
}

function throwIfQueryCancelled(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error('annotation search query was cancelled');
  error.name = 'AbortError';
  throw error;
}

export function disposeAssemblyAnnotationSearchQuerySessions(): Promise<void> {
  return sessions.dispose();
}

async function openQuerySession(
  hit: AssemblyAnnotationSearchCacheIndexHit,
  deps: AssemblyAnnotationSearchQueryDeps
): Promise<DiskQuerySession> {
  const file = await (deps.openFile ?? openSearchIndexFile)(hit.payloadPath);
  try {
    const identity = await file.stat();
    if (
      hit.payloadIdentity.size !== String(hit.byteCount) ||
      !payloadIdentityMatchesFileStat(hit.payloadIdentity, identity)
    ) {
      throw new Error('annotation search payload identity changed before validation');
    }

    const index = await openRangeReadablePrepackedAnnotationSearchIndexV1(hit.manifest, {
      byteLength: hit.byteCount,
      read: (byteOffset, byteLength) =>
        readSearchIndexRange(file, byteOffset, byteLength, 'annotation'),
    });
    if (!payloadIdentityMatchesFileStat(hit.payloadIdentity, await file.stat())) {
      throw new Error('annotation search payload changed during directory validation');
    }
    return { file, index };
  } catch (error) {
    await file.close().catch(() => undefined);
    throw error;
  }
}

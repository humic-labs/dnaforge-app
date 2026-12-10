import {
  openRangeReadablePrepackedProteinSearchIndexV1,
  type PrepackedProteinSearchRangeIndexV1,
  type PrepackedProteinSubsequenceFinderV1,
} from '@waypoint/genome-data';

import type { AssemblyProteinSearchQueryResultV1 } from '../../shared/indexed-genome';
import { payloadIdentityMatchesFileStat } from './assembly-annotation-search-cache';
import type { AssemblyProteinSearchCacheIndexHit } from './assembly-protein-search-cache';
import {
  openSearchIndexFile,
  readSearchIndexRange,
  SearchIndexSessions,
  type SearchIndexFile,
} from './search-index-sessions';

const nativeSubsequenceFinder: PrepackedProteinSubsequenceFinderV1 = (
  haystack,
  needle,
  fromIndex
) =>
  Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(
    Buffer.from(needle.buffer, needle.byteOffset, needle.byteLength),
    fromIndex
  );

export type AssemblyProteinSearchQueryFile = SearchIndexFile;

interface AssemblyProteinSearchQueryDeps {
  readonly openFile?: (path: string) => Promise<AssemblyProteinSearchQueryFile>;
  readonly signal?: AbortSignal;
}

interface QuerySession {
  readonly file: AssemblyProteinSearchQueryFile;
  readonly index: PrepackedProteinSearchRangeIndexV1;
}

const sessions = new SearchIndexSessions<QuerySession>();

export async function queryAssemblyProteinSearchIndexHitOrMiss(
  hit: AssemblyProteinSearchCacheIndexHit,
  query: string,
  limit: number,
  deps: AssemblyProteinSearchQueryDeps = {}
): Promise<AssemblyProteinSearchQueryResultV1> {
  try {
    throwIfCancelled(deps.signal);
    return await sessions.read<AssemblyProteinSearchQueryResultV1>(
      hit,
      () => openSession(hit, deps),
      deps.signal,
      async (session) => {
        throwIfCancelled(deps.signal);
        if (!payloadIdentityMatchesFileStat(hit.payloadIdentity, await session.file.stat())) {
          throw new Error('protein search payload changed after validation');
        }
        const result = await session.index.query(query, limit, { signal: deps.signal });
        throwIfCancelled(deps.signal);
        if (!payloadIdentityMatchesFileStat(hit.payloadIdentity, await session.file.stat())) {
          throw new Error('protein search payload changed during query');
        }
        return {
          status: 'hit',
          fingerprint: hit.fingerprint,
          featureCount: hit.manifest.featureCount,
          matches: result.matches,
          truncated: result.truncated,
          limit: result.limit,
        };
      }
    );
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    return { status: 'miss', fingerprint: hit.fingerprint };
  }
}

export function disposeAssemblyProteinSearchQuerySessions(): Promise<void> {
  return sessions.dispose();
}

async function openSession(
  hit: AssemblyProteinSearchCacheIndexHit,
  deps: AssemblyProteinSearchQueryDeps
): Promise<QuerySession> {
  const file = await (deps.openFile ?? openSearchIndexFile)(hit.payloadPath);
  try {
    if (
      hit.payloadIdentity.size !== String(hit.byteCount) ||
      !payloadIdentityMatchesFileStat(hit.payloadIdentity, await file.stat())
    ) {
      throw new Error('protein search payload identity changed before validation');
    }
    const index = await openRangeReadablePrepackedProteinSearchIndexV1(
      hit.manifest,
      {
        byteLength: hit.byteCount,
        read: (byteOffset, byteLength) =>
          readSearchIndexRange(file, byteOffset, byteLength, 'protein'),
      },
      { findSubsequence: nativeSubsequenceFinder }
    );
    if (!payloadIdentityMatchesFileStat(hit.payloadIdentity, await file.stat())) {
      throw new Error('protein search payload changed during metadata validation');
    }
    return { file, index };
  } catch (error) {
    await file.close().catch(() => undefined);
    throw error;
  }
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error('protein search query was cancelled');
  error.name = 'AbortError';
  throw error;
}

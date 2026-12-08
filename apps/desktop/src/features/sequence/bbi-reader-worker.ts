import { BigBed, BigWig } from '@gmod/bbi';

import { RefCountedRangeFile } from '../../shared/genome/ref-counted-range-file';
import {
  BbiOriginError,
  extractOriginErrorMeta,
  parseSidecarOriginErrorDetail,
} from '../../shared/genome/remote-origin-errors';
import {
  findBbiRangeGrantExpiredError,
  throwIfBbiRangeGrantExpiredResponse,
} from './bbi-range-grant-recovery';
import { readBbiWithSharedAbortRecovery } from './bbi-read-abort-recovery';
import { BbiRangeFile } from './bbi-range-file';
import { fetchBbiRangeWithRetry } from './bbi-range-fetch';
import { isTrustedRemoteSignalUrl } from './remote-signal-url';

import type {
  BbiHeaderSummary,
  BbiIntervalFeature,
  BbiQuantitativeRegion,
  BbiRangeGrant,
  BbiReaderWorkerRequest,
  BbiReaderWorkerResponse,
  BbiRequestPriority,
  BbiWorkerErrorPayload,
} from './bbi-reader-worker-protocol';

const MAX_BIGBED_QUERY_COMPRESSED_BYTES = 16 * 1024 * 1024;

interface BbiWorkerScope {
  onmessage: ((event: MessageEvent<BbiReaderWorkerRequest>) => void) | null;
  postMessage(message: BbiReaderWorkerResponse, transfer?: Transferable[]): void;
}

type OpenBbi = BigWig | BigBed;

interface ActiveSourceHints {
  priority: BbiRequestPriority;
  trackKey?: string;
}

interface OpenSourceEntry {
  readonly format: 'bigwig' | 'bigbed';
  readonly reader: OpenBbi;
  readonly filehandle: RefCountedRangeFile;
  readonly hints: ActiveSourceHints;
}

const PRIORITY_RANK: Record<BbiRequestPriority, number> = {
  core: 0,
  halo: 1,
  prefetch: 2,
};

const scope = globalThis as typeof globalThis & BbiWorkerScope;
const sources = new Map<string, OpenSourceEntry>();
const activeRequests = new Map<number, AbortController>();
const sourceRequestPriorities = new Map<string, Map<number, BbiRequestPriority>>();

scope.onmessage = (event) => {
  void handleRequest(event.data);
};

const MAX_TRACK_KEY_HEADER_LENGTH = 128;
const MAX_RANGE_ERROR_HEADER_LENGTH = 512;

function sanitizeTrackKeyHeader(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value
    .replace(/[^!-~]+/gu, '|')
    .replace(/^\|+|\|+$/gu, '')
    .slice(0, MAX_TRACK_KEY_HEADER_LENGTH);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeHeaderMessage(value: string): string {
  return value.replace(/[^ -~]+/gu, ' ').trim().slice(0, MAX_RANGE_ERROR_HEADER_LENGTH);
}

function updateSourcePriority(
  sourceKey: string,
  requestId: number,
  priority: BbiRequestPriority | undefined,
  trackKey: string | undefined
): () => void {
  const entry = sources.get(sourceKey);
  if (!entry) return () => undefined;
  const sanitizedTrackKey = sanitizeTrackKeyHeader(trackKey);
  if (sanitizedTrackKey) entry.hints.trackKey = sanitizedTrackKey;
  let active = sourceRequestPriorities.get(sourceKey);
  if (!active) {
    active = new Map();
    sourceRequestPriorities.set(sourceKey, active);
  }
  active.set(requestId, priority ?? 'core');
  recomputeEffectivePriority(entry, active);
  return () => {
    const map = sourceRequestPriorities.get(sourceKey);
    if (!map) return;
    map.delete(requestId);
    if (map.size === 0) {
      sourceRequestPriorities.delete(sourceKey);
      entry.hints.priority = 'core';
    } else {
      recomputeEffectivePriority(entry, map);
    }
  };
}

function recomputeEffectivePriority(
  entry: OpenSourceEntry,
  active: ReadonlyMap<number, BbiRequestPriority>
): void {
  let best: BbiRequestPriority = 'prefetch';
  for (const priority of active.values()) {
    if (PRIORITY_RANK[priority] < PRIORITY_RANK[best]) best = priority;
  }
  entry.hints.priority = best;
}

async function handleRequest(request: BbiReaderWorkerRequest): Promise<void> {
  if (request.type === 'cancel') {
    activeRequests.get(request.targetId)?.abort();
    return;
  }
  const controller = new AbortController();
  activeRequests.set(request.id, controller);
  let releasePriority: (() => void) | undefined;
  try {
    if (request.type === 'open') {
      const previous = sources.get(request.sourceKey);
      previous?.filehandle.dispose();
      const hints: ActiveSourceHints = {
        priority: request.priority ?? 'core',
        trackKey: sanitizeTrackKeyHeader(request.trackKey ?? request.grant.provenanceId),
      };
      const filehandle = new RefCountedRangeFile(remoteFileForGrant(request.grant, hints));
      const reader =
        request.format === 'bigwig'
          ? new BigWig({ filehandle })
          : new BigBed({ filehandle });
      sources.set(request.sourceKey, { format: request.format, reader, filehandle, hints });
      releasePriority = updateSourcePriority(
        request.sourceKey,
        request.id,
        request.priority,
        request.trackKey
      );
      const header = await readBbiWithSharedAbortRecovery(
        () => reader.getHeader({ signal: controller.signal }),
        controller.signal
      );
      const references = Object.values(header.refsByNumber)
        .filter((reference): reference is NonNullable<typeof reference> => reference != null)
        .map((reference) => ({ name: reference.name, length: reference.length }));
      postResult(request.id, {
        fileType: header.fileType,
        references,
        zoomReductionLevels: header.zoomLevels.map((level) => level.reductionLevel),
        ...(header.fileType === 'bigbed' && header.autoSql ? { autoSql: header.autoSql } : {}),
        ...(header.fileType === 'bigbed' ? { fieldCount: header.fieldCount } : {}),
        totalSummary: {
          basesCovered: header.totalSummary.basesCovered,
          scoreMin: header.totalSummary.scoreMin,
          scoreMax: header.totalSummary.scoreMax,
        },
      } satisfies BbiHeaderSummary);
      return;
    }
    if (request.type === 'close') {
      const existing = sources.get(request.sourceKey);
      existing?.filehandle.dispose();
      sources.delete(request.sourceKey);
      sourceRequestPriorities.delete(request.sourceKey);
      postResult(request.id, true);
      return;
    }
    const source = sources.get(request.sourceKey);
    if (!source) throw new Error(`BBI source "${request.sourceKey}" is not open`);
    releasePriority = updateSourcePriority(
      request.sourceKey,
      request.id,
      request.priority,
      request.trackKey
    );
    if (request.type === 'query-quantitative') {
      if (source.format !== 'bigwig' || !(source.reader instanceof BigWig)) {
        throw new Error('Quantitative queries require an admitted BigWig source');
      }
      const reader = source.reader;
      const packed = await readBbiWithSharedAbortRecovery(
        () =>
          reader.getFeaturesAsArraysMulti(
            request.regions.map((region) => ({
              refName: region.refName,
              start: region.start,
              end: region.end,
            })),
            {
              basesPerSpan: request.basesPerSpan,
              signal: controller.signal,
            }
          ),
        controller.signal
      );
      const regions: BbiQuantitativeRegion[] = request.regions.map((_region, index) => {
        const from = packed.regionOffsets[index] ?? 0;
        const to = packed.regionOffsets[index + 1] ?? from;
        return {
          starts: packed.starts.slice(from, to),
          ends: packed.ends.slice(from, to),
          values: packed.scores.slice(from, to),
        };
      });
      const transfer = regions.flatMap((region) => [
        region.starts.buffer,
        region.ends.buffer,
        region.values.buffer,
      ]);
      scope.postMessage({ id: request.id, type: 'result', result: regions }, transfer);
      return;
    }
    if (request.type === 'query-intervals') {
      if (source.format !== 'bigbed' || !(source.reader instanceof BigBed)) {
        throw new Error('Interval queries require an admitted BigBed source');
      }
      const regions = request.regions.map((region) => ({
        refName: region.refName,
        start: region.start,
        end: region.end,
      }));
      const reader = source.reader;
      const estimatedBytes = await readBbiWithSharedAbortRecovery(
        () => reader.getRegionByteSizeMulti(regions, { signal: controller.signal }),
        controller.signal
      );
      if (estimatedBytes > MAX_BIGBED_QUERY_COMPRESSED_BYTES) {
        throw new Error(
          `BigBed viewport needs ${estimatedBytes} compressed bytes; zoom in to keep one tile below ${MAX_BIGBED_QUERY_COMPRESSED_BYTES} bytes.`
        );
      }
      const decoded = await readBbiWithSharedAbortRecovery(
        () => reader.getFeaturesMulti(regions, { signal: controller.signal }),
        controller.signal
      );
      const result: ReadonlyArray<ReadonlyArray<BbiIntervalFeature>> = decoded.map((features) =>
        features.map((feature) => ({
          start: feature.start,
          end: feature.end,
          ...(feature.score === undefined ? {} : { score: feature.score }),
          ...(feature.rest === undefined ? {} : { rest: feature.rest }),
          ...(feature.uniqueId === undefined ? {} : { uniqueId: feature.uniqueId }),
        }))
      );
      postResult(request.id, result);
    }
  } catch (error) {
    const normalized =
      findBbiRangeGrantExpiredError(error) ??
      (error instanceof Error ? error : new Error(String(error)));
    scope.postMessage({
      id: request.id,
      type: 'error',
      error: serializeWorkerError(normalized, error),
    });
  } finally {
    releasePriority?.();
    activeRequests.delete(request.id);
  }
}

function serializeWorkerError(normalized: Error, original: unknown): BbiWorkerErrorPayload {
  const meta = extractOriginErrorMeta(original) ?? extractOriginErrorMeta(normalized);
  return {
    name: normalized.name,
    message: normalized.message,
    ...(meta?.origin !== undefined ? { origin: meta.origin } : {}),
    ...(meta?.originPhase !== undefined ? { originPhase: meta.originPhase } : {}),
    ...(meta?.failureClass !== undefined ? { failureClass: meta.failureClass } : {}),
    ...(meta?.retryAfterMs !== undefined ? { retryAfterMs: meta.retryAfterMs } : {}),
    ...(meta?.failureKind !== undefined ? { failureKind: meta.failureKind } : {}),
    ...(meta?.retryable !== undefined ? { retryable: meta.retryable } : {}),
    ...(meta?.statusCode !== undefined ? { statusCode: meta.statusCode } : {}),
  };
}

function postResult(
  id: number,
  result:
    | BbiHeaderSummary
    | ReadonlyArray<BbiQuantitativeRegion>
    | ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>
    | true
): void {
  scope.postMessage({ id, type: 'result', result });
}

function remoteFileForGrant(grant: BbiRangeGrant, hints: ActiveSourceHints): BbiRangeFile {
  if (grant.directRangeUrl) {
    if (!isTrustedRemoteSignalUrl(grant.directRangeUrl)) {
      throw new Error('The remote histogram URL is not a DNAForge SSH range endpoint.');
    }
    return new BbiRangeFile(grant.directRangeUrl, {
      overrides: {
        cache: 'no-store',
        credentials: 'omit',
      },
      fetch: fetchBbiRangeWithRetry,
    });
  }
  return new BbiRangeFile(`${grant.baseUrl.replace(/\/+$/, '')}/external/range`, {
    maxRangeBytes: grant.maxRangeBytes,
    headers: {
      'X-DNAForge-Source-Token': grant.sourceToken,
    },
    overrides: {
      cache: 'no-store',
      credentials: 'same-origin',
    },
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('X-DNAForge-Request-Priority', hints.priority);
      const trackKeyHeader = sanitizeTrackKeyHeader(hints.trackKey);
      if (trackKeyHeader) headers.set('X-DNAForge-Track-Key', trackKeyHeader);
      const response = await fetchBbiRangeWithRetry(input, { ...init, headers });
      if (response.ok) return response;
      await throwIfBbiRangeGrantExpiredResponse(response);
      let detail: unknown;
      try {
        const body = (await response.clone().json()) as { detail?: unknown };
        detail = body.detail;
      } catch {}
      const parsed = parseSidecarOriginErrorDetail(detail, {
        statusCode: response.status,
        retryAfterHeader: response.headers.get('retry-after'),
      });
      if (parsed && (parsed.origin || parsed.originPhase || parsed.failureClass)) {
        throw new BbiOriginError(
          parsed.message ?? `Remote track range read failed (HTTP ${response.status}).`,
          parsed
        );
      }
      const message = sanitizeHeaderMessage(parsed?.message ?? '');
      if (!message) return response;
      return new Response(response.body, {
        status: response.status,
        statusText: message,
        headers: {
          ...Object.fromEntries(response.headers.entries()),
          'X-DNAForge-Range-Error': message,
        },
      });
    },
  });
}

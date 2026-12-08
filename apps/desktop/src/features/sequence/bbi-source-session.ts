import {
  isIndexedBbiTrackSource,
  isUcscTrackSource,
  requireTrackAdmissionRequest,
  type AdmittedTrackSource,
} from '@waypoint/genome-data';
import type { Assembly } from '@waypoint/genome-renderer';

import {
  extractOriginErrorMeta,
  isOriginAdjudicatedBackoff,
} from '../../shared/genome/remote-origin-errors';
import { remoteSignalReferenceReceipt } from './attach-remote-signal-bigwig';
import { isBbiRangeGrantExpiredError } from './bbi-range-grant-recovery';
import type { BbiReaderRuntimeClient } from './bbi-reader-runtime';
import type { BbiHeaderSummary, BbiRangeGrant } from './bbi-reader-worker-protocol';
import { assertBbiReferencesCompatible } from './bbi-reference-compatibility';
import { admitIndexedTrack } from './indexed-track-client';
import { indexedRangeSourceFromTrackLocator } from './indexed-range-client';
import { directRemoteSignalGrant, isTrustedRemoteSignalUrl } from './remote-signal-url';
import { admitUcscTrack } from './ucsc-track-client';

const RANGE_GRANT_REFRESH_SKEW_MS = 30_000;

export interface BbiSessionReader {
  open: BbiReaderRuntimeClient['open'];
  peekOpen?: BbiReaderRuntimeClient['peekOpen'];
  closeSource: BbiReaderRuntimeClient['closeSource'];
}

export interface BbiQueryContext {
  readonly sourceKey: string;
  readonly header: BbiHeaderSummary;
}

export interface BbiSourceSession {
  execute<T>(signal: AbortSignal, operation: (context: BbiQueryContext) => Promise<T>): Promise<T>;
  dispose(): Promise<void>;
}

interface RefCountedOpenFlight {
  readonly promise: Promise<BbiHeaderSummary>;
  readonly controller: AbortController;
  readonly waiters: Set<AbortSignal>;
  settled: boolean;
}

function isDirectHttpUri(uri: string): boolean {
  return uri.startsWith('https://') || uri.startsWith('http://');
}

export function createBbiSourceSession(input: {
  readonly assembly: Assembly;
  readonly source: AdmittedTrackSource;
  readonly format: 'bigwig' | 'bigbed';
  readonly reader: BbiSessionReader;
  readonly admit?: typeof admitUcscTrack;
  readonly admitIndexed?: typeof admitIndexedTrack;
}): BbiSourceSession {
  const admit = input.admit ?? admitUcscTrack;
  const admitIndexed = input.admitIndexed ?? admitIndexedTrack;
  const customUcscAdmitOnly = input.admit !== undefined && input.admitIndexed === undefined;
  const ucscSource = isUcscTrackSource(input.source) ? input.source : null;
  const workerSourceKey = `${input.source.fingerprint}\u0000worker:${crypto.randomUUID()}`;
  let currentHeader: BbiHeaderSummary | null = null;
  let grantExpiresAtMs = 0;
  let openFlight: RefCountedOpenFlight | null = null;
  let openGeneration = 0;
  let recoveryPromise: Promise<void> | null = null;
  let lifecycleGeneration = 0;
  let lifecycle:
    | { phase: 'active' }
    | { phase: 'disposing' | 'disposed'; completion: Promise<void> } = { phase: 'active' };

  let admitSource: (signal: AbortSignal) => Promise<BbiRangeGrant>;

  if (ucscSource) {
    const assemblyName = input.assembly.chromosomes[0]?.chromosome.id ?? 'chr1';
    admitSource = async (signal: AbortSignal): Promise<BbiRangeGrant> => {
      const canTryDirectRefresh =
        !customUcscAdmitOnly &&
        openGeneration > 0 &&
        isDirectHttpUri(ucscSource.uri) &&
        ucscSource.expectedValidators !== undefined;
      if (canTryDirectRefresh) {
        try {
          return await admitIndexed(
            {
              source: { kind: 'url', url: ucscSource.uri },
              formatId: input.format,
              provenanceId: ucscSource.fingerprint,
            },
            { signal }
          );
        } catch (error) {
          if (signal.aborted || (error as { name?: unknown } | null)?.name === 'AbortError') {
            throw error;
          }
          const originMeta = extractOriginErrorMeta(error);
          if (isOriginAdjudicatedBackoff(originMeta)) throw error;
        }
      }
      return admit(
        {
          genome: ucscSource.provenance.ucscGenome,
          track: ucscSource.provenance.track,
          formatId: input.format,
          probeChrom: assemblyName,
          hubUrl: ucscSource.provenance.hubUrl,
        },
        { signal }
      );
    };
  } else {
    if (!isIndexedBbiTrackSource(input.source) || input.source.formatId !== input.format) {
      throw new Error(
        `The ${input.format === 'bigwig' ? 'BigWig' : 'BigBed'} reader needs an admitted UCSC, local, or URL source.`
      );
    }
    const indexedSource = input.source;
    if (isTrustedRemoteSignalUrl(indexedSource.uri)) {
      admitSource = () => Promise.resolve(directRemoteSignalGrant(indexedSource));
    } else {
      const request = requireTrackAdmissionRequest(indexedSource);
      if (request.source.kind === 'ucsc-track' || request.source.kind === 'htsget') {
        throw new Error(`The indexed BBI source cannot reopen ${request.source.kind}.`);
      }
      const admissionInput = {
        source: indexedRangeSourceFromTrackLocator(request.source),
        formatId: input.format,
        provenanceId: indexedSource.fingerprint,
      } as const;
      admitSource = (signal: AbortSignal) => {
        if (indexedSource.provenance.devScenarioFixture) {
          return admitIndexed(admissionInput, {
            localAuthorityContext: 'dev-scenario-fixture',
            signal,
          });
        }
        if (request.source.kind === 'local-file') {
          return admitIndexed(admissionInput, {
            localAuthorityContext: 'workspace-grounded',
            signal,
          });
        }
        return admitIndexed(admissionInput, { signal });
      };
    }
  }

  const assertActive = (generation: number): void => {
    if (lifecycle.phase !== 'active' || generation !== lifecycleGeneration) throw abortError();
  };

  const ensureOpen = (callerSignal?: AbortSignal): Promise<BbiHeaderSummary> => {
    if (lifecycle.phase !== 'active') return Promise.reject(abortError());
    if (callerSignal?.aborted) return Promise.reject(abortError());
    const generation = lifecycleGeneration;
    if (currentHeader && Date.now() < grantExpiresAtMs - RANGE_GRANT_REFRESH_SKEW_MS) {
      return Promise.resolve(currentHeader);
    }
    if (!openFlight) {
      const cached = input.reader.peekOpen?.(workerSourceKey, input.format);
      if (cached) {
        assertActive(generation);
        currentHeader = cached.header;
        grantExpiresAtMs = cached.expiresAtMs;
        openGeneration += 1;
        return Promise.resolve(cached.header);
      }
      const controller = new AbortController();
      const flight: RefCountedOpenFlight = {
        controller,
        waiters: new Set(),
        settled: false,
        promise: (async () => {
          const grant = await admitSource(controller.signal);
          assertActive(generation);
          if (controller.signal.aborted) throw abortError();
          assertGrantMatchesDurableSource(input.source, grant);
          const header = await input.reader.open(
            workerSourceKey,
            input.format,
            grant,
            controller.signal
          );
          assertActive(generation);
          if (controller.signal.aborted) throw abortError();
          await assertAssemblyCompatible(input.assembly, input.source, input.format, header);
          assertActive(generation);
          if (controller.signal.aborted) throw abortError();
          currentHeader = header;
          grantExpiresAtMs = grant.expiresAtMs;
          openGeneration += 1;
          return header;
        })(),
      };
      openFlight = flight;
      const clearFlight = (): void => {
        flight.settled = true;
        if (openFlight === flight) openFlight = null;
      };
      void flight.promise.then(clearFlight, clearFlight);
    }
    const activeFlight = openFlight;
    if (!callerSignal) return activeFlight.promise;
    return awaitRefCountedOpen(activeFlight, callerSignal, () => {
      if (openFlight === activeFlight) openFlight = null;
    });
  };

  const recoverMissingGrant = async (
    failedGeneration: number,
    callerSignal?: AbortSignal
  ): Promise<void> => {
    if (lifecycle.phase !== 'active') throw abortError();
    if (callerSignal?.aborted) throw abortError();
    if (openGeneration !== failedGeneration) return;
    if (!recoveryPromise) {
      const generation = lifecycleGeneration;
      recoveryPromise = (async () => {
        assertActive(generation);
        await input.reader.closeSource(workerSourceKey);
        assertActive(generation);
        currentHeader = null;
        grantExpiresAtMs = 0;
        openFlight?.controller.abort();
        openFlight = null;
        await ensureOpen();
        assertActive(generation);
      })();
      const pendingRecovery = recoveryPromise;
      const clearPendingRecovery = (): void => {
        if (recoveryPromise === pendingRecovery) recoveryPromise = null;
      };
      void pendingRecovery.then(clearPendingRecovery, clearPendingRecovery);
    }
    await awaitWithSignal(recoveryPromise, callerSignal);
  };

  return {
    async execute<T>(
      signal: AbortSignal,
      operation: (context: BbiQueryContext) => Promise<T>
    ): Promise<T> {
      if (signal.aborted) throw abortError();
      const generation = lifecycleGeneration;
      assertActive(generation);
      let header = await ensureOpen(signal);
      assertActive(generation);
      if (signal.aborted) throw abortError();
      const failedGeneration = openGeneration;
      try {
        const result = await operation({ sourceKey: workerSourceKey, header });
        assertActive(generation);
        return result;
      } catch (error) {
        if (signal.aborted || !isBbiRangeGrantExpiredError(error)) throw error;
        await recoverMissingGrant(failedGeneration, signal);
        if (signal.aborted) throw abortError();
        header = await ensureOpen(signal);
        assertActive(generation);
        if (signal.aborted) throw abortError();
        const result = await operation({ sourceKey: workerSourceKey, header });
        assertActive(generation);
        return result;
      }
    },
    dispose(): Promise<void> {
      if (lifecycle.phase !== 'active') return lifecycle.completion;
      lifecycleGeneration += 1;
      const pending: Promise<unknown>[] = [];
      if (openFlight) {
        openFlight.controller.abort();
        pending.push(openFlight.promise);
      }
      if (recoveryPromise) pending.push(recoveryPromise);
      const completion = (async () => {
        if (pending.length > 0) await Promise.allSettled(pending);
        await input.reader.closeSource(workerSourceKey);
        currentHeader = null;
        grantExpiresAtMs = 0;
        openFlight = null;
        recoveryPromise = null;
      })();
      lifecycle = { phase: 'disposing', completion };
      void completion.then(
        () => {
          lifecycle = { phase: 'disposed', completion };
        },
        () => undefined
      );
      return completion;
    },
  };
}

function awaitRefCountedOpen(
  flight: RefCountedOpenFlight,
  callerSignal: AbortSignal,
  clearIfCurrent: () => void
): Promise<BbiHeaderSummary> {
  if (callerSignal.aborted) return Promise.reject(abortError());
  flight.waiters.add(callerSignal);
  return new Promise<BbiHeaderSummary>((resolve, reject) => {
    let settled = false;
    const detach = (): void => {
      callerSignal.removeEventListener('abort', onAbort);
      flight.waiters.delete(callerSignal);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      detach();
      if (flight.waiters.size === 0 && !flight.settled) {
        flight.settled = true;
        clearIfCurrent();
        flight.controller.abort();
      }
      reject(abortError());
    };
    callerSignal.addEventListener('abort', onAbort, { once: true });
    flight.promise.then(
      (header) => {
        if (settled) return;
        settled = true;
        detach();
        resolve(header);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        reject(error);
      }
    );
    if (callerSignal.aborted) onAbort();
  });
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

function assertGrantMatchesDurableSource(source: AdmittedTrackSource, grant: BbiRangeGrant): void {
  const expected = source.expectedValidators;
  const changed =
    grant.sourceUri !== source.uri ||
    (expected?.contentLength !== undefined && grant.byteLength !== expected.contentLength) ||
    (expected?.etag !== undefined && grant.etag !== expected.etag) ||
    (expected?.lastModified !== undefined && grant.lastModified !== expected.lastModified);
  if (changed) {
    throw new Error(
      'The indexed genomic source changed since it was added. Remove it and add the current file again.'
    );
  }
}

async function assertAssemblyCompatible(
  assembly: Assembly,
  source: AdmittedTrackSource,
  format: 'bigwig' | 'bigbed',
  header: BbiHeaderSummary
): Promise<void> {
  if (header.fileType !== format) {
    throw new Error(
      `The admitted source is ${header.fileType}, not ${format === 'bigwig' ? 'BigWig' : 'BigBed'}.`
    );
  }
  if (
    format === 'bigwig' &&
    isIndexedBbiTrackSource(source) &&
    isTrustedRemoteSignalUrl(source.uri)
  ) {
    await remoteSignalReferenceReceipt({
      assemblyId: assembly.id,
      expected: assembly.chromosomes.map((placement) => ({
        name: placement.chromosome.id,
        length: placement.chromosome.length,
      })),
      actual: header.references,
    });
    return;
  }
  await assertBbiReferencesCompatible({
    assemblyId: assembly.id,
    expected: assembly.chromosomes.map(({ chromosome }) => {
      const sourceName = source.referenceReceipt.contigMap[chromosome.id];
      return {
        name: chromosome.id,
        length: chromosome.length,
        ...(sourceName ? { aliases: [sourceName] } : {}),
      };
    }),
    actual: header.references,
    formatName: format === 'bigwig' ? 'BigWig' : 'BigBed',
    allowSourceSubset: true,
  });
}

export function bbiAbortError(): Error {
  const error = new Error('BBI tile request cancelled.');
  error.name = 'AbortError';
  return error;
}

function abortError(): Error {
  return bbiAbortError();
}

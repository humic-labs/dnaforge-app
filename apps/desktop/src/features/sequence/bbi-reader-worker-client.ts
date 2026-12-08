import {
  BbiOriginError,
  isValidOriginFailureClass,
  isValidOriginPhase,
} from '../../shared/genome/remote-origin-errors';
import type {
  BbiHeaderSummary,
  BbiIntervalFeature,
  BbiQueryRegion,
  BbiQuantitativeRegion,
  BbiRangeGrant,
  BbiReaderWorkerLike,
  BbiReaderWorkerRequest,
  BbiReaderWorkerResponse,
  BbiRequestPriority,
  BbiWorkerErrorPayload,
} from './bbi-reader-worker-protocol';

type PendingResult =
  | BbiHeaderSummary
  | ReadonlyArray<BbiQuantitativeRegion>
  | ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>
  | true;
const RANGE_GRANT_REFRESH_SKEW_MS = 30_000;

export interface BbiRequestHints {
  readonly priority?: BbiRequestPriority;
  readonly trackKey?: string;
}

export class BbiReaderWorkerClient {
  private nextId = 1;
  private lifetime: { phase: 'active' } | { phase: 'failed' | 'disposed'; error: Error } = {
    phase: 'active',
  };
  private readonly openedSources = new Map<
    string,
    {
      readonly format: 'bigwig' | 'bigbed';
      readonly sourceToken: string;
      readonly expiresAtMs: number;
      readonly header: BbiHeaderSummary;
    }
  >();
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: PendingResult) => void;
      readonly reject: (error: Error) => void;
      readonly cleanup?: () => void;
    }
  >();

  constructor(private readonly worker: BbiReaderWorkerLike) {
    worker.addEventListener('message', this.handleMessage);
    worker.addEventListener('error', this.handleWorkerError);
    worker.addEventListener('messageerror', this.handleWorkerMessageError);
  }

  open(
    sourceKey: string,
    format: 'bigwig' | 'bigbed',
    grant: BbiRangeGrant,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<BbiHeaderSummary> {
    if (this.lifetime.phase !== 'active') return Promise.reject(this.lifetime.error);
    const cached = this.peekOpen(sourceKey, format);
    if (cached && this.openedSources.get(sourceKey)?.sourceToken === grant.sourceToken) {
      return Promise.resolve(cached.header);
    }
    return (
      this.request(
        {
          id: this.allocId(),
          type: 'open',
          sourceKey,
          format,
          grant,
          ...(hints?.priority ? { priority: hints.priority } : {}),
          ...(hints?.trackKey ? { trackKey: hints.trackKey } : {}),
        },
        signal
      ) as Promise<BbiHeaderSummary>
    ).then((header) => {
      if (this.lifetime.phase !== 'active') throw this.lifetime.error;
      this.openedSources.set(sourceKey, {
        format,
        sourceToken: grant.sourceToken,
        expiresAtMs: grant.expiresAtMs,
        header,
      });
      return header;
    });
  }

  peekOpen(
    sourceKey: string,
    format: 'bigwig' | 'bigbed'
  ): { readonly header: BbiHeaderSummary; readonly expiresAtMs: number } | null {
    if (this.lifetime.phase !== 'active') return null;
    const cached = this.openedSources.get(sourceKey);
    if (
      !cached ||
      cached.format !== format ||
      Date.now() >= cached.expiresAtMs - RANGE_GRANT_REFRESH_SKEW_MS
    ) {
      return null;
    }
    return { header: cached.header, expiresAtMs: cached.expiresAtMs };
  }

  queryQuantitative(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    basesPerSpan: number,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<ReadonlyArray<BbiQuantitativeRegion>> {
    return this.request(
      {
        id: this.allocId(),
        type: 'query-quantitative',
        sourceKey,
        regions,
        basesPerSpan,
        ...(hints?.priority ? { priority: hints.priority } : {}),
        ...(hints?.trackKey ? { trackKey: hints.trackKey } : {}),
      },
      signal
    ) as Promise<ReadonlyArray<BbiQuantitativeRegion>>;
  }

  queryIntervals(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    signal?: AbortSignal,
    hints?: BbiRequestHints
  ): Promise<ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>> {
    return this.request(
      {
        id: this.allocId(),
        type: 'query-intervals',
        sourceKey,
        regions,
        ...(hints?.priority ? { priority: hints.priority } : {}),
        ...(hints?.trackKey ? { trackKey: hints.trackKey } : {}),
      },
      signal
    ) as Promise<ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>>;
  }

  async closeSource(sourceKey: string): Promise<void> {
    this.openedSources.delete(sourceKey);
    await this.request({ id: this.allocId(), type: 'close', sourceKey });
  }

  hasFailed(): boolean {
    return this.lifetime.phase === 'failed';
  }

  dispose(): void {
    if (this.lifetime.phase === 'disposed') return;
    const error = new Error('BBI reader worker was disposed.');
    this.lifetime = { phase: 'disposed', error };
    this.rejectAll(error);
    this.worker.removeEventListener('message', this.handleMessage);
    this.worker.removeEventListener('error', this.handleWorkerError);
    this.worker.removeEventListener('messageerror', this.handleWorkerMessageError);
    this.worker.terminate?.();
    this.openedSources.clear();
  }

  private request(request: BbiReaderWorkerRequest, signal?: AbortSignal): Promise<PendingResult> {
    if (this.lifetime.phase !== 'active') return Promise.reject(this.lifetime.error);
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const abort = () => {
        const pending = this.pending.get(request.id);
        if (!pending) return;
        pending.cleanup?.();
        this.pending.delete(request.id);
        pending.reject(abortError());
        try {
          this.worker.postMessage({ id: this.allocId(), type: 'cancel', targetId: request.id });
        } catch (error) {
          this.failWorker(error instanceof Error ? error : new Error(String(error)));
        }
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', abort) : undefined;
      this.pending.set(request.id, { resolve, reject, cleanup });
      signal?.addEventListener('abort', abort, { once: true });
      try {
        this.worker.postMessage(request);
      } catch (error) {
        this.failWorker(error instanceof Error ? error : new Error(String(error)));
      }
      if (signal?.aborted) abort();
    });
  }

  private allocId(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  private handleMessage = (event: Readonly<{ data: BbiReaderWorkerResponse }>): void => {
    const response = event.data;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    pending.cleanup?.();
    if (response.type === 'result') {
      pending.resolve(response.result);
      return;
    }
    pending.reject(deserializeWorkerError(response.error));
  };

  private handleWorkerError = (event: Event): void => {
    const workerEvent = event as ErrorEvent;
    const detail =
      workerEvent.error instanceof Error
        ? workerEvent.error.message
        : workerEvent.message || 'The BigWig reader worker stopped unexpectedly.';
    this.failWorker(new Error(`BigWig reader worker failed: ${detail}`));
  };

  private handleWorkerMessageError = (): void => {
    this.failWorker(new Error('BigWig reader worker returned an unreadable message.'));
  };

  private failWorker(error: Error): void {
    if (this.lifetime.phase !== 'active') return;
    this.lifetime = { phase: 'failed', error };
    this.openedSources.clear();
    this.rejectAll(error);
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.cleanup?.();
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function deserializeWorkerError(payload: BbiWorkerErrorPayload): Error {
  const hasOriginMeta =
    payload.origin !== undefined ||
    payload.originPhase !== undefined ||
    payload.failureClass !== undefined ||
    payload.retryAfterMs !== undefined ||
    payload.failureKind !== undefined;
  if (hasOriginMeta) {
    const originError = new BbiOriginError(payload.message, {
      ...(payload.origin !== undefined ? { origin: payload.origin } : {}),
      ...(isValidOriginPhase(payload.originPhase) ? { originPhase: payload.originPhase } : {}),
      ...(isValidOriginFailureClass(payload.failureClass)
        ? { failureClass: payload.failureClass }
        : {}),
      ...(payload.retryAfterMs !== undefined ? { retryAfterMs: payload.retryAfterMs } : {}),
      ...(payload.failureKind !== undefined ? { failureKind: payload.failureKind } : {}),
      ...(payload.retryable !== undefined ? { retryable: payload.retryable } : {}),
      ...(payload.statusCode !== undefined ? { statusCode: payload.statusCode } : {}),
    });
    if (payload.name && payload.name !== 'BbiOriginError') originError.name = payload.name;
    return originError;
  }
  const error = new Error(payload.message);
  error.name = payload.name;
  return error;
}

function abortError(): Error {
  const error = new Error('BBI reader request cancelled.');
  error.name = 'AbortError';
  return error;
}

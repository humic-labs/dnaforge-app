import { ReaderWorkerRequests } from './reader-worker-requests';
import type {
  BbiHeaderSummary,
  BbiIntervalFeature,
  BbiQueryRegion,
  BbiQuantitativeRegion,
  BbiRangeGrant,
  BbiReaderWorkerLike,
  BbiReaderWorkerRequest,
  BbiReaderWorkerResponse,
} from './bbi-reader-worker-protocol';

type PendingResult = Extract<BbiReaderWorkerResponse, { type: 'result' }>['result'];
const RANGE_GRANT_REFRESH_SKEW_MS = 30_000;

export class BbiReaderWorkerClient {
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
  private readonly requests = new ReaderWorkerRequests<PendingResult>(
    'BBI reader request cancelled.',
    (request) => this.worker.postMessage(request),
    (error) => this.failWorker(error)
  );

  constructor(private readonly worker: BbiReaderWorkerLike) {
    worker.addEventListener('message', this.requests.handleMessage);
    worker.addEventListener('error', this.handleWorkerError);
    worker.addEventListener('messageerror', this.handleWorkerMessageError);
  }

  open(
    sourceKey: string,
    format: 'bigwig' | 'bigbed',
    grant: BbiRangeGrant,
    signal?: AbortSignal
  ): Promise<BbiHeaderSummary> {
    if (this.lifetime.phase !== 'active') return Promise.reject(this.lifetime.error);
    const cached = this.peekOpen(sourceKey, format);
    if (cached && this.openedSources.get(sourceKey)?.sourceToken === grant.sourceToken) {
      return Promise.resolve(cached.header);
    }
    return (
      this.request(
        { id: this.requests.allocateId(), type: 'open', sourceKey, format, grant },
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
    signal?: AbortSignal
  ): Promise<ReadonlyArray<BbiQuantitativeRegion>> {
    return this.request(
      {
        id: this.requests.allocateId(),
        type: 'query-quantitative',
        sourceKey,
        regions,
        basesPerSpan,
      },
      signal
    ) as Promise<ReadonlyArray<BbiQuantitativeRegion>>;
  }

  queryIntervals(
    sourceKey: string,
    regions: ReadonlyArray<BbiQueryRegion>,
    signal?: AbortSignal
  ): Promise<ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>> {
    return this.request(
      {
        id: this.requests.allocateId(),
        type: 'query-intervals',
        sourceKey,
        regions,
      },
      signal
    ) as Promise<ReadonlyArray<ReadonlyArray<BbiIntervalFeature>>>;
  }

  async closeSource(sourceKey: string): Promise<void> {
    this.openedSources.delete(sourceKey);
    await this.request({ id: this.requests.allocateId(), type: 'close', sourceKey });
  }

  hasFailed(): boolean {
    return this.lifetime.phase === 'failed';
  }

  dispose(): void {
    if (this.lifetime.phase === 'disposed') return;
    const error = new Error('BBI reader worker was disposed.');
    this.lifetime = { phase: 'disposed', error };
    this.requests.rejectAll(error);
    this.worker.removeEventListener('message', this.requests.handleMessage);
    this.worker.removeEventListener('error', this.handleWorkerError);
    this.worker.removeEventListener('messageerror', this.handleWorkerMessageError);
    this.worker.terminate?.();
    this.openedSources.clear();
  }

  private request(request: BbiReaderWorkerRequest, signal?: AbortSignal): Promise<PendingResult> {
    if (this.lifetime.phase !== 'active') return Promise.reject(this.lifetime.error);
    return this.requests.send(request.id, signal, () => this.worker.postMessage(request));
  }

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
    this.requests.rejectAll(error);
  }
}

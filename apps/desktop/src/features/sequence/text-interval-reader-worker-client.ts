import { ReaderWorkerRequests } from './reader-worker-requests';
import type {
  TextIntervalQueryOptions,
  TextIntervalQueryRegion,
  TextIntervalRegionQueryResult,
  TextIntervalScientificKind,
  TextIntervalTrackFormatId,
} from '@waypoint/genome-data';

import type {
  TextIntervalHeaderSummary,
  TextIntervalReaderWorkerLike,
  TextIntervalReaderWorkerRequest,
  TextIntervalReaderWorkerResponse,
} from './text-interval-reader-worker-protocol';

type PendingResult = Extract<TextIntervalReaderWorkerResponse, { type: 'result' }>['result'];

export class TextIntervalReaderWorkerClient {
  private workerDetached = false;
  private lifetime: { phase: 'active' } | { phase: 'failed' | 'disposed'; error: Error } = {
    phase: 'active',
  };
  private readonly requests = new ReaderWorkerRequests<PendingResult>(
    'Text interval reader request cancelled.',
    (request) => this.worker.postMessage(request),
    (error) => this.failWorker(error)
  );

  constructor(private readonly worker: TextIntervalReaderWorkerLike) {
    worker.addEventListener('message', this.requests.handleMessage);
    worker.addEventListener('error', this.handleWorkerError);
    worker.addEventListener('messageerror', this.handleWorkerMessageError);
  }

  open(
    sourceKey: string,
    formatId: TextIntervalTrackFormatId,
    bytes: Uint8Array,
    scientificKind?: TextIntervalScientificKind,
    signal?: AbortSignal
  ): Promise<TextIntervalHeaderSummary> {
    const transferableBytes = Uint8Array.from(bytes);
    const request: TextIntervalReaderWorkerRequest = {
      id: this.requests.allocateId(),
      type: 'open',
      sourceKey,
      formatId,
      ...(scientificKind ? { scientificKind } : {}),
      bytes: transferableBytes,
    };
    return this.request(request, signal, [
      transferableBytes.buffer,
    ]) as Promise<TextIntervalHeaderSummary>;
  }

  query(
    sourceKey: string,
    regions: ReadonlyArray<TextIntervalQueryRegion>,
    options: TextIntervalQueryOptions,
    signal?: AbortSignal
  ): Promise<ReadonlyArray<TextIntervalRegionQueryResult>> {
    return this.request(
      { id: this.requests.allocateId(), type: 'query', sourceKey, regions, options },
      signal
    ) as Promise<ReadonlyArray<TextIntervalRegionQueryResult>>;
  }

  async closeSource(sourceKey: string): Promise<void> {
    await this.request({ id: this.requests.allocateId(), type: 'close', sourceKey });
  }

  hasFailed(): boolean {
    return this.lifetime.phase === 'failed';
  }

  dispose(): void {
    if (this.lifetime.phase === 'disposed') return;
    const error = new Error('Text interval reader worker was disposed.');
    this.lifetime = { phase: 'disposed', error };
    this.requests.rejectAll(error);
    this.detachAndTerminateWorker();
  }

  private request(
    request: TextIntervalReaderWorkerRequest,
    signal?: AbortSignal,
    transfer?: ReadonlyArray<Transferable>
  ): Promise<PendingResult> {
    if (this.lifetime.phase !== 'active') return Promise.reject(this.lifetime.error);
    return this.requests.send(request.id, signal, () => this.worker.postMessage(request, transfer));
  }

  private handleWorkerError = (event: Event): void => {
    const workerEvent = event as ErrorEvent;
    const detail =
      workerEvent.error instanceof Error
        ? workerEvent.error.message
        : workerEvent.message || 'The text interval reader stopped unexpectedly.';
    this.failWorker(new Error(`Text interval reader worker failed: ${detail}`));
  };

  private handleWorkerMessageError = (): void => {
    this.failWorker(new Error('Text interval reader worker returned an unreadable message.'));
  };

  private failWorker(error: Error): void {
    if (this.lifetime.phase !== 'active') return;
    this.lifetime = { phase: 'failed', error };
    this.requests.rejectAll(error);
    this.detachAndTerminateWorker();
  }

  private detachAndTerminateWorker(): void {
    if (this.workerDetached) return;
    this.workerDetached = true;
    this.worker.removeEventListener('message', this.requests.handleMessage);
    this.worker.removeEventListener('error', this.handleWorkerError);
    this.worker.removeEventListener('messageerror', this.handleWorkerMessageError);
    this.worker.terminate?.();
  }
}

type WorkerReply<Result> =
  | { id: number; type: 'result'; result: Result }
  | { id: number; type: 'error'; error: { name: string; message: string } };

type CancelRequest = { id: number; type: 'cancel'; targetId: number };

export class ReaderWorkerRequests<Result> {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: Result) => void; reject: (error: Error) => void; cleanup?: () => void }
  >();

  constructor(
    private readonly cancelledMessage: string,
    private readonly sendCancel: (request: CancelRequest) => void,
    private readonly failWorker: (error: Error) => void
  ) {}

  allocateId(): number {
    return this.nextId++;
  }

  send(id: number, signal: AbortSignal | undefined, post: () => void): Promise<Result> {
    if (signal?.aborted) return Promise.reject(this.abortError());
    return new Promise((resolve, reject) => {
      const abort = () => {
        const pending = this.pending.get(id);
        if (!pending) return;
        pending.cleanup?.();
        this.pending.delete(id);
        pending.reject(this.abortError());
        this.tryPost(() =>
          this.sendCancel({ id: this.allocateId(), type: 'cancel', targetId: id })
        );
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', abort) : undefined;
      this.pending.set(id, { resolve, reject, cleanup });
      signal?.addEventListener('abort', abort, { once: true });
      this.tryPost(post);
      if (signal?.aborted) abort();
    });
  }

  readonly handleMessage = ({ data }: { data: WorkerReply<Result> }): void => {
    const pending = this.pending.get(data.id);
    if (!pending) return;
    this.pending.delete(data.id);
    pending.cleanup?.();
    if (data.type === 'result') {
      pending.resolve(data.result);
      return;
    }
    const error = new Error(data.error.message);
    error.name = data.error.name;
    pending.reject(error);
  };

  rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.cleanup?.();
      pending.reject(error);
    }
    this.pending.clear();
  }

  private tryPost(post: () => void): void {
    try {
      post();
    } catch (error) {
      this.failWorker(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private abortError(): Error {
    const error = new Error(this.cancelledMessage);
    error.name = 'AbortError';
    return error;
  }
}

import type { FilehandleOptions, GenericFilehandle } from 'generic-filehandle2';

interface RangeFlightWaiter {
  readonly resolve: (value: Uint8Array<ArrayBuffer>) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup?: () => void;
}

interface RangeFlight {
  readonly key: string;
  readonly controller: AbortController;
  readonly waiters: Set<RangeFlightWaiter>;
  settled: boolean;
}

function makeAbortError(): Error {
  const error = new Error('BBI byte-range read cancelled.');
  error.name = 'AbortError';
  return error;
}

export class RefCountedRangeFile implements GenericFilehandle {
  private readonly inFlight = new Map<string, RangeFlight>();
  private disposed = false;

  constructor(private readonly delegate: GenericFilehandle) {}

  async read(
    length: number,
    position = 0,
    opts: FilehandleOptions = {}
  ): Promise<Uint8Array<ArrayBuffer>> {
    if (this.disposed) throw makeAbortError();
    const signal = opts.signal;
    if (signal?.aborted) throw makeAbortError();

    const key = `${position}:${length}`;
    let flight = this.inFlight.get(key);
    if (!flight) {
      const controller = new AbortController();
      const created: RangeFlight = {
        key,
        controller,
        waiters: new Set(),
        settled: false,
      };
      this.inFlight.set(key, created);
      flight = created;
      void this.delegate
        .read(length, position, { ...opts, signal: controller.signal })
        .then(
          (payload) => this.resolveFlight(created, payload),
          (error: unknown) => this.rejectFlight(created, error)
        );
    }

    const activeFlight = flight;
    return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const waiter: RangeFlightWaiter = {
        resolve,
        reject,
        cleanup: signal ? () => signal.removeEventListener('abort', onAbort) : undefined,
      };
      const onAbort = (): void => {
        if (!activeFlight.waiters.delete(waiter)) return;
        waiter.cleanup?.();
        reject(makeAbortError());
        if (activeFlight.waiters.size === 0 && !activeFlight.settled) {
          activeFlight.settled = true;
          if (this.inFlight.get(activeFlight.key) === activeFlight) {
            this.inFlight.delete(activeFlight.key);
          }
          activeFlight.controller.abort();
        }
      };
      activeFlight.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  async readFile(opts?: FilehandleOptions): Promise<Uint8Array<ArrayBuffer>>;
  async readFile<T extends BufferEncoding>(
    opts: Omit<FilehandleOptions, 'encoding'> & { encoding: T }
  ): Promise<string>;
  async readFile(
    opts?: FilehandleOptions | (Omit<FilehandleOptions, 'encoding'> & { encoding: BufferEncoding })
  ): Promise<Uint8Array<ArrayBuffer> | string> {
    if (opts && 'encoding' in opts && opts.encoding) {
      return this.delegate.readFile(
        opts as Omit<FilehandleOptions, 'encoding'> & { encoding: BufferEncoding }
      );
    }
    return this.delegate.readFile(opts as FilehandleOptions | undefined);
  }

  async stat() {
    return this.delegate.stat();
  }

  async close(): Promise<void> {
    this.dispose();
    await this.delegate.close?.();
  }

  get activeFlightCount(): number {
    return this.inFlight.size;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const flight of [...this.inFlight.values()]) {
      if (flight.settled) continue;
      flight.settled = true;
      const error = makeAbortError();
      for (const waiter of [...flight.waiters]) {
        waiter.cleanup?.();
        waiter.reject(error);
      }
      flight.waiters.clear();
      flight.controller.abort();
    }
    this.inFlight.clear();
  }

  private resolveFlight(flight: RangeFlight, payload: Uint8Array<ArrayBuffer>): void {
    if (flight.settled) return;
    flight.settled = true;
    if (this.inFlight.get(flight.key) === flight) this.inFlight.delete(flight.key);
    const waiters = [...flight.waiters];
    flight.waiters.clear();
    for (const waiter of waiters) {
      waiter.cleanup?.();
      waiter.resolve(payload);
    }
  }

  private rejectFlight(flight: RangeFlight, error: unknown): void {
    if (flight.settled) return;
    flight.settled = true;
    if (this.inFlight.get(flight.key) === flight) this.inFlight.delete(flight.key);
    const waiters = [...flight.waiters];
    flight.waiters.clear();
    for (const waiter of waiters) {
      waiter.cleanup?.();
      waiter.reject(error);
    }
  }
}

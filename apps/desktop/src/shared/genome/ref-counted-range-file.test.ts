import { describe, expect, it, vi } from 'vitest';
import type { FilehandleOptions, GenericFilehandle } from 'generic-filehandle2';

import { RefCountedRangeFile } from './ref-counted-range-file';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockFile(
  readImpl: (
    length: number,
    position?: number,
    opts?: FilehandleOptions
  ) => Promise<Uint8Array<ArrayBuffer>>
): GenericFilehandle {
  return {
    read: vi.fn(readImpl),
    readFile: vi.fn(),
    stat: vi.fn().mockResolvedValue({ size: 4096 }),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as GenericFilehandle;
}

describe('RefCountedRangeFile', () => {
  it('deduplicates concurrent identical reads and isolates single-waiter abort from surviving waiters', async () => {
    const flight = deferred<Uint8Array<ArrayBuffer>>();
    const signals: Array<AbortSignal | undefined> = [];
    const underlying = makeMockFile((_length, _position, opts) => {
      signals.push(opts?.signal);
      return flight.promise;
    });
    const file = new RefCountedRangeFile(underlying);

    const firstAbort = new AbortController();
    const secondAbort = new AbortController();

    const firstRead = file.read(4, 64, { signal: firstAbort.signal });
    const secondRead = file.read(4, 64, { signal: secondAbort.signal });

    expect(underlying.read).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(file.activeFlightCount).toBe(1);

    firstAbort.abort();
    await expect(firstRead).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]?.aborted).toBe(false);

    const payload = new Uint8Array([11, 22, 33, 44]);
    flight.resolve(payload);

    const secondResult = await secondRead;
    expect([...secondResult]).toEqual([11, 22, 33, 44]);
    expect(file.activeFlightCount).toBe(0);
  });

  it('aborts the upstream read immediately when the last active waiter cancels and allows fresh reads', async () => {
    let calls = 0;
    const signals: Array<AbortSignal | undefined> = [];
    const underlying = makeMockFile((length, _position, opts) => {
      calls += 1;
      signals.push(opts?.signal);
      if (calls === 1) {
        return new Promise<Uint8Array<ArrayBuffer>>((_resolve, reject) => {
          opts?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true }
          );
        });
      }
      return Promise.resolve(new Uint8Array(length).fill(7));
    });
    const file = new RefCountedRangeFile(underlying);

    const firstAbort = new AbortController();
    const secondAbort = new AbortController();
    const firstRead = file.read(8, 128, { signal: firstAbort.signal });
    const secondRead = file.read(8, 128, { signal: secondAbort.signal });

    expect(underlying.read).toHaveBeenCalledTimes(1);
    firstAbort.abort();
    await expect(firstRead).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]?.aborted).toBe(false);

    secondAbort.abort();
    await expect(secondRead).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]?.aborted).toBe(true);
    expect(file.activeFlightCount).toBe(0);

    const fresh = await file.read(4, 128);
    expect([...fresh]).toEqual([7, 7, 7, 7]);
  });

  it('aborts active reads on dispose and rejects subsequent reads', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const underlying = makeMockFile((_length, _position, opts) => {
      signals.push(opts?.signal);
      return new Promise<Uint8Array<ArrayBuffer>>((_resolve, reject) => {
        opts?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('disposed', 'AbortError')),
          { once: true }
        );
      });
    });
    const file = new RefCountedRangeFile(underlying);

    const pending = file.read(4, 0);
    file.dispose();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]?.aborted).toBe(true);
    expect(file.activeFlightCount).toBe(0);

    await expect(file.read(4, 0)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

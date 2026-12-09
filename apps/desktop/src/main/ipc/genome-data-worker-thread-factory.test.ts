import { EventEmitter } from 'node:events';
import type { Worker } from 'node:worker_threads';

import type { IndexedGenomeManifest } from '@waypoint/genome-data';
import { describe, expect, it, vi } from 'vitest';

import {
  GenomeDataWorkerThreadSource,
  getGenomeDataWorkerThreadStats,
} from './genome-data-worker-thread-client';
import type {
  GenomeDataThreadRequest,
  GenomeDataThreadResponse,
} from './genome-data-worker-thread-protocol';

const workerFactory = vi.hoisted(() => ({
  current: null as Worker | null,
}));

vi.mock('./genome-data-worker-thread-entry?nodeWorker', () => ({
  default: () => {
    if (!workerFactory.current) throw new Error('test worker was not installed');
    return workerFactory.current;
  },
}));

import {
  closeFailedGenomeDataWorkerThreadSources,
  createGenomeDataWorkerThreadSource,
} from './genome-data-worker-thread-factory';

const manifest: IndexedGenomeManifest = {
  chrom: 'chrI',
  fastaPath: '/tmp/chrI.fa',
  faiPath: '/tmp/chrI.fa.fai',
};

describe('createGenomeDataWorkerThreadSource', () => {
  it('terminates and releases a worker whose initialization rejects', async () => {
    const worker = new InitWorker('rejected');
    workerFactory.current = worker as unknown as Worker;
    const activeBefore = getGenomeDataWorkerThreadStats().activeWorkers;

    await expect(createGenomeDataWorkerThreadSource(manifest)).rejects.toThrow(
      'injected initialization failure'
    );

    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(getGenomeDataWorkerThreadStats().activeWorkers).toBe(activeBefore);
    expect(worker.eventNames()).toHaveLength(0);
  });

  it('cancels initialization and physically terminates the worker when its owner leaves', async () => {
    const worker = new InitWorker('pending');
    workerFactory.current = worker as unknown as Worker;
    const activeBefore = getGenomeDataWorkerThreadStats().activeWorkers;
    const controller = new AbortController();

    const creation = createGenomeDataWorkerThreadSource(manifest, undefined, {
      signal: controller.signal,
    });
    controller.abort();

    await expect(creation).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(getGenomeDataWorkerThreadStats().activeWorkers).toBe(activeBefore);
    expect(worker.eventNames()).toHaveLength(0);
  });

  it('retains worker accounting after termination fails and allows a later close retry', async () => {
    const worker = new InitWorker('ready');
    worker.terminate.mockRejectedValueOnce(new Error('terminate failed'));
    const activeBefore = getGenomeDataWorkerThreadStats().activeWorkers;
    const source = new GenomeDataWorkerThreadSource(worker as unknown as Worker);
    await source.init(manifest);

    await expect(source.close()).rejects.toThrow('terminate failed');
    expect(getGenomeDataWorkerThreadStats().activeWorkers).toBe(activeBefore + 1);
    expect(worker.eventNames()).toHaveLength(0);

    await expect(source.close()).resolves.toBeUndefined();
    expect(worker.terminate).toHaveBeenCalledTimes(2);
    expect(getGenomeDataWorkerThreadStats().activeWorkers).toBe(activeBefore);
  });

  it('quarantines a failed initialization owner until its termination can be retried', async () => {
    const worker = new InitWorker('rejected');
    worker.terminate.mockRejectedValueOnce(new Error('terminate failed'));
    workerFactory.current = worker as unknown as Worker;
    const activeBefore = getGenomeDataWorkerThreadStats().activeWorkers;

    await expect(createGenomeDataWorkerThreadSource(manifest)).rejects.toThrow(
      'initialization and termination both failed'
    );
    expect(getGenomeDataWorkerThreadStats().activeWorkers).toBe(activeBefore + 1);

    await expect(closeFailedGenomeDataWorkerThreadSources()).resolves.toBeUndefined();
    expect(worker.terminate).toHaveBeenCalledTimes(2);
    expect(getGenomeDataWorkerThreadStats().activeWorkers).toBe(activeBefore);
  });
});

class InitWorker extends EventEmitter {
  readonly terminate = vi.fn(async () => undefined);

  constructor(private readonly outcome: 'ready' | 'rejected' | 'pending') {
    super();
  }

  postMessage(message: GenomeDataThreadRequest): void {
    if (message.type !== 'init' || this.outcome === 'pending') return;
    queueMicrotask(() => {
      const response: GenomeDataThreadResponse =
        this.outcome === 'ready'
          ? { id: message.id, type: 'result', result: undefined }
          : {
              id: message.id,
              type: 'error',
              error: { name: 'Error', message: 'injected initialization failure' },
            };
      this.emit('message', response);
    });
  }
}

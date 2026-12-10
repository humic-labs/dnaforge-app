// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { WorkerEventTarget } from '../../test/fixtures/worker-events';

import type { Assembly } from '@waypoint/genome-renderer';

import { CoverageCorridorFloorWorkerClient } from './coverage-corridor-floor-worker-client';
import type {
  CoverageCorridorFloorWorkerInput,
  CoverageCorridorFloorWorkerLike,
  CoverageCorridorFloorWorkerRequest,
  CoverageCorridorFloorWorkerResponse,
} from './coverage-corridor-floor-worker-protocol';
import type {
  AuthenticatedCoverageCorridorFloorPayload,
  PreparedCoverageCorridorFloor,
} from './coverage-corridor-floor';

class FakeWorker extends WorkerEventTarget<CoverageCorridorFloorWorkerResponse> implements CoverageCorridorFloorWorkerLike {
  readonly requests: CoverageCorridorFloorWorkerRequest[] = [];
  readonly transfers: Transferable[][] = [];
  terminateCount = 0;

  postMessage(message: CoverageCorridorFloorWorkerRequest, transfer: Transferable[] = []): void {
    this.requests.push(message);
    this.transfers.push(transfer);
  }

  terminate(): void {
    this.terminateCount += 1;
  }

  respond(response: CoverageCorridorFloorWorkerResponse): void {
    this.events.dispatchEvent(new MessageEvent('message', { data: response }));
  }
}

function authenticatedPayload(): AuthenticatedCoverageCorridorFloorPayload {
  return {
    bytes: new ArrayBuffer(8),
    contractHeader: 'coverage-corridor-floor.v1',
    sourceHeader: 'source',
  };
}

function workerInput(): CoverageCorridorFloorWorkerInput {
  return {
    baseUrl: 'http://sidecar',
    source: { bamPath: '/data/HG002.bam' },
    assembly: {} as Assembly,
  };
}

describe('CoverageCorridorFloorWorkerClient', () => {
  it('publishes one prepared pair and terminates the one-shot worker', async () => {
    const worker = new FakeWorker();
    const client = new CoverageCorridorFloorWorkerClient(worker);
    const prepared = {
      floor: { layers: new Map() },
      atlas: { data: new Float32Array([1]) },
    } as unknown as PreparedCoverageCorridorFloor;

    const payload = authenticatedPayload();
    const pending = client.prepare(workerInput(), payload);
    expect(worker.requests).toEqual([{ id: 1, type: 'prepare', input: workerInput(), payload }]);
    expect(worker.transfers[0]).toEqual([payload.bytes]);
    worker.respond({ id: 1, type: 'result', result: prepared });

    await expect(pending).resolves.toBe(prepared);
    expect(worker.terminateCount).toBe(1);
  });

  it('cancels the exact preparation and terminates its worker on driver abort', async () => {
    const worker = new FakeWorker();
    const client = new CoverageCorridorFloorWorkerClient(worker);
    const controller = new AbortController();

    const payload = authenticatedPayload();
    const pending = client.prepare(workerInput(), payload, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.requests).toEqual([
      { id: 1, type: 'prepare', input: workerInput(), payload },
      { id: 2, type: 'cancel', targetId: 1 },
    ]);
    expect(worker.terminateCount).toBe(1);
  });
});

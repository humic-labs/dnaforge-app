import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OperationSnapshot } from '@waypoint/api-client';

import type { CoverageCorridorFloorWorkerInput } from './coverage-corridor-floor-worker-protocol';
import { loadPreparedCoverageCorridorFloorInWorker } from './coverage-corridor-floor-worker-runtime';

const { startPreparation, waitForTerminal, fetchFloor, prepareFloor } = vi.hoisted(() => ({
  startPreparation: vi.fn(),
  waitForTerminal: vi.fn(),
  fetchFloor: vi.fn(),
  prepareFloor: vi.fn(),
}));

vi.mock('../../services/managed-operations', () => ({
  managedOperations: { waitForTerminal },
}));
vi.mock('./alignment-coverage-operation-client', () => ({
  startAlignmentCoverageOperation: startPreparation,
}));
vi.mock('./coverage-corridor-floor-worker?worker&inline', () => ({
  default: class CoverageWorker {},
}));
vi.mock('./coverage-corridor-floor-worker-client', () => ({
  CoverageCorridorFloorWorkerClient: class {
    prepare = prepareFloor;
  },
}));
vi.mock('./coverage-corridor-floor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./coverage-corridor-floor')>()),
  fetchAuthenticatedCoverageCorridorFloorPayload: fetchFloor,
}));

const bamPath = '/data/synthetic.bam';
const indexPath = bamPath + '.bai';
const generation = {
  contract: 'aligned-read-source-generation.v1' as const,
  alignment: {
    canonicalPath: bamPath,
    size: 32,
    mtimeNs: '1',
    ctimeNs: '2',
    device: '3',
    inode: '4',
  },
  index: {
    canonicalPath: indexPath,
    size: 17,
    mtimeNs: '1',
    ctimeNs: '2',
    device: '3',
    inode: '5',
  },
};
const input: CoverageCorridorFloorWorkerInput = {
  baseUrl: 'http://sidecar',
  source: { bamPath, indexPath, generation },
  assembly: {
    id: 'synthetic-assembly',
    displayName: 'Synthetic assembly',
    totalLengthBp: 24,
    chromosomes: [
      {
        chromosome: { id: 'contig-1', displayName: 'Contig 1', length: 16 },
        globalStartBp: 0,
        globalEndBp: 16,
        order: 0,
      },
      {
        chromosome: { id: 'contig-2', displayName: 'Contig 2', length: 8 },
        globalStartBp: 16,
        globalEndBp: 24,
        order: 1,
      },
    ],
  },
};
const operation = {
  id: 'coverage-1',
  kind: 'alignment-coverage-preparation',
};
const payload = { bytes: new ArrayBuffer(8), contractHeader: 'coverage-corridor-floor.v1' };

beforeEach(() => {
  vi.resetAllMocks();
  startPreparation.mockResolvedValue(operation);
  fetchFloor.mockResolvedValue(payload);
  prepareFloor.mockResolvedValue(null);
});

describe('local coverage floor preparation', () => {
  it('waits for the exact source and all contigs before requesting the floor', async () => {
    const settled = Promise.withResolvers<Partial<OperationSnapshot>>();
    waitForTerminal.mockReturnValue(settled.promise);
    const { signal } = new AbortController();

    const loading = loadPreparedCoverageCorridorFloorInWorker(input, signal);
    await Promise.resolve();

    expect(startPreparation).toHaveBeenCalledWith({
      assemblyId: input.assembly.id,
      bamPath,
      indexPath,
      sourceGeneration: generation,
      chroms: ['contig-1', 'contig-2'],
    });
    expect(waitForTerminal).toHaveBeenCalledWith(operation.id, { signal });
    expect(fetchFloor).not.toHaveBeenCalled();

    settled.resolve({ ...operation, state: 'succeeded', result_status: 'available' });
    await expect(loading).resolves.toBeNull();
    expect(fetchFloor).toHaveBeenCalledWith({ ...input, signal });
    expect(prepareFloor).toHaveBeenCalledWith(input, payload, signal);
  });

  it('reports a failed preparation without fetching an unavailable floor', async () => {
    waitForTerminal.mockResolvedValue({ ...operation, state: 'failed' });

    await expect(loadPreparedCoverageCorridorFloorInWorker(input)).rejects.toThrow(
      'Overview coverage preparation failed'
    );
    expect(fetchFloor).not.toHaveBeenCalled();
  });
});

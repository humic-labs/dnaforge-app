import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoverageCorridorFloorWorkerInput } from './coverage-corridor-floor-worker-protocol';
import { loadPreparedCoverageCorridorFloorInWorker } from './coverage-corridor-floor-worker-runtime';

const { startPreparation, waitForStartedPreparation, fetchFloor, prepareFloor } = vi.hoisted(
  () => ({
    startPreparation: vi.fn(),
    waitForStartedPreparation: vi.fn(),
    fetchFloor: vi.fn(),
    prepareFloor: vi.fn(),
  })
);

vi.mock('./alignment-coverage-operation-client', () => ({
  startAlignmentCoverageOperation: startPreparation,
  waitForStartedAlignmentCoverageOperation: waitForStartedPreparation,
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
const payload = { bytes: new ArrayBuffer(8), contractHeader: 'coverage-corridor-floor.v1' };

beforeEach(() => {
  vi.resetAllMocks();
  waitForStartedPreparation.mockResolvedValue(undefined);
  fetchFloor.mockResolvedValue(payload);
  prepareFloor.mockResolvedValue(null);
});

describe('local coverage floor preparation', () => {
  it('waits for the exact source and all contigs before requesting the floor', async () => {
    const settled = Promise.withResolvers<void>();
    waitForStartedPreparation.mockReturnValue(settled.promise);
    const { signal } = new AbortController();

    const loading = loadPreparedCoverageCorridorFloorInWorker(input, signal);
    await Promise.resolve();

    expect(waitForStartedPreparation).toHaveBeenCalledWith(
      {
        assemblyId: input.assembly.id,
        bamPath,
        indexPath,
        sourceGeneration: generation,
        chroms: ['contig-1', 'contig-2'],
      },
      signal
    );
    expect(startPreparation).not.toHaveBeenCalled();
    expect(fetchFloor).not.toHaveBeenCalled();

    settled.resolve();
    await expect(loading).resolves.toBeNull();
    expect(fetchFloor).toHaveBeenCalledWith({ ...input, signal });
    expect(prepareFloor).toHaveBeenCalledWith(input, payload, signal);
  });

  it('can read a prepared floor without starting a separate alignment operation', async () => {
    startPreparation.mockRejectedValue(new Error('Coverage operation capacity unavailable'));

    await expect(loadPreparedCoverageCorridorFloorInWorker(input)).resolves.toBeNull();
    expect(startPreparation).not.toHaveBeenCalled();
    expect(fetchFloor).toHaveBeenCalledOnce();
  });

  it('reports a failed preparation without fetching an unavailable floor', async () => {
    waitForStartedPreparation.mockRejectedValue(new Error('Overview coverage preparation failed'));

    await expect(loadPreparedCoverageCorridorFloorInWorker(input)).rejects.toThrow(
      'Overview coverage preparation failed'
    );
    expect(fetchFloor).not.toHaveBeenCalled();
  });
});

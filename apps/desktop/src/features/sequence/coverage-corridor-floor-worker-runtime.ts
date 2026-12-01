import { waitForStartedAlignmentCoverageOperation } from './alignment-coverage-operation-client';
import { CoverageCorridorFloorWorkerClient } from './coverage-corridor-floor-worker-client';
import CoverageCorridorFloorWorker from './coverage-corridor-floor-worker?worker&inline';
import {
  coverageCorridorFloorSegments,
  fetchAuthenticatedCoverageCorridorFloorPayload,
  type PreparedCoverageCorridorFloor,
} from './coverage-corridor-floor';
import type { CoverageCorridorFloorWorkerInput } from './coverage-corridor-floor-worker-protocol';

export async function loadPreparedCoverageCorridorFloorInWorker(
  input: CoverageCorridorFloorWorkerInput,
  signal?: AbortSignal
): Promise<PreparedCoverageCorridorFloor | null> {
  const { assembly, source } = input;
  if (source.generation && source.indexPath) {
    await waitForStartedAlignmentCoverageOperation(
      {
        assemblyId: assembly.id,
        bamPath: source.bamPath,
        indexPath: source.indexPath,
        ...(source.referencePath ? { referencePath: source.referencePath } : {}),
        sourceGeneration: source.generation,
        chroms: coverageCorridorFloorSegments(assembly).map(({ chrom }) => chrom),
      },
      signal
    );
  }
  const payload = await fetchAuthenticatedCoverageCorridorFloorPayload({
    ...input,
    signal,
  });
  const client = new CoverageCorridorFloorWorkerClient(new CoverageCorridorFloorWorker());
  return client.prepare(input, payload, signal);
}

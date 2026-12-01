import { managedOperations } from '../../services/managed-operations';
import { startAlignmentCoverageOperation } from './alignment-coverage-operation-client';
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
    signal?.throwIfAborted();
    const operation = await startAlignmentCoverageOperation({
      assemblyId: assembly.id,
      bamPath: source.bamPath,
      indexPath: source.indexPath,
      ...(source.referencePath ? { referencePath: source.referencePath } : {}),
      sourceGeneration: source.generation,
      chroms: coverageCorridorFloorSegments(assembly).map(({ chrom }) => chrom),
    });
    const settled = await managedOperations.waitForTerminal(operation.id, { signal });
    if (settled.state !== 'succeeded' || settled.result_status !== 'available') {
      throw new Error(settled.error?.message ?? 'Overview coverage preparation failed.');
    }
  }
  const payload = await fetchAuthenticatedCoverageCorridorFloorPayload({
    ...input,
    signal,
  });
  const client = new CoverageCorridorFloorWorkerClient(new CoverageCorridorFloorWorker());
  return client.prepare(input, payload, signal);
}

import { runWorkerRequest } from '../worker-request';
import type { Worker } from 'node:worker_threads';

import type {
  AssemblyCompiledBroadRasterWorkerJobV1,
  AssemblyCompiledBroadRasterWorkerResultV1,
} from './assembly-compiled-broad-raster-worker-job';

export type AssemblyCompiledBroadRasterWorkerRequestV1 = Readonly<{
  type: 'prepare';
  job: AssemblyCompiledBroadRasterWorkerJobV1;
}>;

export type AssemblyCompiledBroadRasterWorkerResponseV1 =
  | Readonly<{ type: 'result'; result: AssemblyCompiledBroadRasterWorkerResultV1 }>
  | Readonly<{ type: 'error'; error: { name: string; message: string } }>;

interface AssemblyCompiledBroadRasterWorkerClientOptionsV1 {
  readonly createWorker: () => Worker;
  readonly signal?: AbortSignal;
}

function abortError(): Error {
  const error = new Error('Compiled broad raster preparation was aborted.');
  error.name = 'AbortError';
  return error;
}

function structuredWorkerError(error: { name: string; message: string }): Error {
  const reconstructed = new Error(error.message);
  reconstructed.name = error.name;
  return reconstructed;
}

export function runAssemblyCompiledBroadRasterWorkerV1(
  job: AssemblyCompiledBroadRasterWorkerJobV1,
  options: AssemblyCompiledBroadRasterWorkerClientOptionsV1
): Promise<AssemblyCompiledBroadRasterWorkerResultV1> {
  const worker = options.createWorker();
  return runWorkerRequest<
    AssemblyCompiledBroadRasterWorkerResponseV1,
    AssemblyCompiledBroadRasterWorkerResultV1
  >(worker, { type: 'prepare', job } satisfies AssemblyCompiledBroadRasterWorkerRequestV1, {
    cancellation: { signal: options.signal, error: abortError },
    exitError: (code) =>
      new Error(`Compiled broad raster worker exited before completion (code ${code}).`),
    reply(message) {
      if (message?.type === 'result') {
        return { value: message.result };
      } else if (message?.type === 'error') {
        return { error: structuredWorkerError(message.error) };
      } else {
        return { error: new Error('Compiled broad raster worker sent an invalid response.') };
      }
    },
  });
}

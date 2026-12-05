import { runWorkerRequest } from '../worker-request';
import type { Worker } from 'node:worker_threads';

import {
  LOCAL_PROJECTION_WORKER_RESULT_SCHEMA,
  runLocalProjectionWorkerJob,
  type LocalProjectionWorkerJob,
  type LocalProjectionWorkerResult,
} from './local-projection-worker-job';

type WorkerResponse =
  | Readonly<{ type: 'result'; result: LocalProjectionWorkerResult }>
  | Readonly<{ type: 'error'; error: { name: string; message: string } }>;

export async function buildLocalProjectionPlansInDedicatedWorker(
  job: LocalProjectionWorkerJob,
  createWorker?: () => Worker
): Promise<LocalProjectionWorkerResult> {
  const immutableJob = snapshotWorkerJob(job);
  if (!createWorker && process.env.VITEST) return runLocalProjectionWorkerJob(immutableJob);
  const worker = createWorker ? createWorker() : await createPackagedWorker();
  return runWorker(immutableJob, worker);
}

function snapshotWorkerJob(job: LocalProjectionWorkerJob): LocalProjectionWorkerJob {
  const snapshot = structuredClone(job);
  Object.freeze(snapshot.sourceObjects);
  Object.freeze(snapshot.resolutions);
  for (const allocation of snapshot.allocations) Object.freeze(allocation);
  Object.freeze(snapshot.allocations);
  return Object.freeze(snapshot);
}

async function createPackagedWorker(): Promise<Worker> {
  const module = await import('./local-projection-worker-entry?nodeWorker');
  return module.default({});
}

function runWorker(
  job: LocalProjectionWorkerJob,
  worker: Worker
): Promise<LocalProjectionWorkerResult> {
  return runWorkerRequest<WorkerResponse, LocalProjectionWorkerResult>(worker, job, {
    exitError: (code) => new Error(`Local projection worker exited early (code ${code}).`),
    reply(message) {
      if (
        message?.type === 'result' &&
        message.result.schema === LOCAL_PROJECTION_WORKER_RESULT_SCHEMA
      ) {
        return { value: message.result };
      } else if (message?.type === 'error') {
        const error = new Error(message.error.message);
        error.name = message.error.name;
        return { error };
      } else {
        return { error: new Error('Local projection worker sent an invalid response.') };
      }
    },
  });
}

import { runWorkerRequest } from '../worker-request';
import type { Worker } from 'node:worker_threads';

import type {
  PortablePreparedReferenceSearchAdmissionWorkerJobV1,
  PortablePreparedReferenceSearchAdmissionWorkerResultV1,
} from './portable-prepared-reference-search-admission-worker-job';

type WorkerResponse =
  | Readonly<{ type: 'result'; result: PortablePreparedReferenceSearchAdmissionWorkerResultV1 }>
  | Readonly<{ type: 'error'; error: { name: string; message: string } }>;

export function admitPortablePreparedReferenceSearchInDedicatedWorkerV1(
  job: PortablePreparedReferenceSearchAdmissionWorkerJobV1,
  createWorker?: () => Worker
): Promise<PortablePreparedReferenceSearchAdmissionWorkerResultV1> {
  return createPortableSearchAdmissionWorker(createWorker).then((worker) =>
    runPortableSearchAdmissionWorker(job, worker)
  );
}

async function createPortableSearchAdmissionWorker(createWorker?: () => Worker): Promise<Worker> {
  if (createWorker) return createWorker();
  const module =
    await import('./portable-prepared-reference-search-admission-worker-entry?nodeWorker');
  return module.default({});
}

function runPortableSearchAdmissionWorker(
  job: PortablePreparedReferenceSearchAdmissionWorkerJobV1,
  worker: Worker
): Promise<PortablePreparedReferenceSearchAdmissionWorkerResultV1> {
  return runWorkerRequest<WorkerResponse, PortablePreparedReferenceSearchAdmissionWorkerResultV1>(
    worker,
    job,
    {
      exitError: (code) =>
        new Error(`Portable search admission worker exited early (code ${code}).`),
      reply(message) {
        if (message?.type === 'result') {
          return { value: message.result };
        } else if (message?.type === 'error') {
          const error = new Error(message.error.message);
          error.name = message.error.name;
          return { error };
        } else {
          return { error: new Error('Portable search admission worker sent an invalid response.') };
        }
      },
    }
  );
}

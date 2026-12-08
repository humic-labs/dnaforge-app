import { runWorkerRequest } from '../worker-request';
import type { Worker } from 'node:worker_threads';

import {
  portablePreparedReferenceSceneAdmissionWorkerContractV1,
  type PortablePreparedReferenceSceneAdmissionWorkerJobV1,
  type PortablePreparedReferenceSceneAdmissionWorkerResultV1,
} from './portable-prepared-reference-scene-admission-worker-job';

type WorkerResponse =
  | Readonly<{ type: 'result'; result: PortablePreparedReferenceSceneAdmissionWorkerResultV1 }>
  | Readonly<{ type: 'error'; error: { name: string; message: string } }>;

export function admitPortablePreparedReferenceSceneInDedicatedWorkerV1(
  job: PortablePreparedReferenceSceneAdmissionWorkerJobV1,
  createWorker?: () => Worker
): Promise<PortablePreparedReferenceSceneAdmissionWorkerResultV1> {
  return createPortableSceneAdmissionWorker(createWorker).then((worker) =>
    runPortableSceneAdmissionWorker(job, worker)
  );
}

async function createPortableSceneAdmissionWorker(createWorker?: () => Worker): Promise<Worker> {
  if (createWorker) return createWorker();
  const module =
    await import('./portable-prepared-reference-scene-admission-worker-entry?nodeWorker');
  return module.default({});
}

function runPortableSceneAdmissionWorker(
  job: PortablePreparedReferenceSceneAdmissionWorkerJobV1,
  worker: Worker
): Promise<PortablePreparedReferenceSceneAdmissionWorkerResultV1> {
  return runWorkerRequest<WorkerResponse, PortablePreparedReferenceSceneAdmissionWorkerResultV1>(
    worker,
    job,
    {
      waitForTermination: false,
      exitError: (code) =>
        new Error(`Portable scene admission worker exited early (code ${code}).`),
      reply(message) {
        if (message?.type === 'result') {
          const result = message.result;
          const isRangeCatalog = 'projection' in result && result.projection === 'range-catalog';
          const baseIsValid =
            result?.contract === portablePreparedReferenceSceneAdmissionWorkerContractV1() &&
            (isRangeCatalog ||
              ('validatedPayload' in result &&
                result.validatedPayload instanceof Uint8Array &&
                result.validatedPayload.byteLength === result.byteCount));
          const projectionIsValid =
            job.projection === 'admit-persisted-compiled-broad-interaction'
              ? 'projection' in result &&
                result.projection === 'persisted-compiled-broad-interaction' &&
                result.byteCount === job.manifest.byteLength &&
                result.payloadSha256 === job.expectedPayloadSha256 &&
                result.manifest?.integrity?.payloadSha256 === job.expectedPayloadSha256 &&
                result.manifest?.sourceScene?.payloadSha256 ===
                  job.manifest.sourceScene.payloadSha256 &&
                result.manifest?.sourceScene?.contractSha256 ===
                  job.manifest.sourceScene.contractSha256
              : job.projection === 'range-catalog'
                ? isRangeCatalog &&
                  result.sourceByteCount === job.manifest.byteLength &&
                  result.sourcePayloadSha256 === job.expectedPayloadSha256 &&
                  result.sourceContractSha256 === job.expectedProjectionContractSha256 &&
                  result.rangeCatalog?.sourceScene?.byteLength === job.manifest.byteLength &&
                  result.rangeCatalog.sourceScene.payloadSha256 === job.expectedPayloadSha256 &&
                  result.rangeCatalog.sourceScene.contractSha256 ===
                    job.expectedProjectionContractSha256
                : job.projection === 'compiled-broad-interaction'
                  ? 'projection' in result &&
                    result.projection === 'compiled-broad-interaction' &&
                    result.sourceByteCount === job.manifest.byteLength &&
                    result.sourcePayloadSha256 === job.expectedPayloadSha256 &&
                    result.manifest?.sourceScene?.byteLength === job.manifest.byteLength &&
                    result.manifest.sourceScene.payloadSha256 === job.expectedPayloadSha256 &&
                    result.manifest.sourceScene.contractSha256 ===
                      job.expectedProjectionContractSha256 &&
                    result.manifest.datasetContract?.datasetId ===
                      job.projectionDatasetContract?.datasetId &&
                    result.manifest.datasetContract?.datasetVersion ===
                      job.projectionDatasetContract?.datasetVersion &&
                    result.manifest.datasetContract?.sourceSha256 ===
                      job.projectionDatasetContract?.sourceSha256 &&
                    result.manifest.byteLength === result.byteCount &&
                    result.manifest.integrity?.payloadSha256 === result.payloadSha256
                  : !('projection' in result) &&
                    result.byteCount === job.manifest.byteLength &&
                    result.payloadSha256 === job.expectedPayloadSha256;
          if (!baseIsValid || !projectionIsValid) {
            return { error: new Error('Portable scene admission worker sent an invalid result.') };
          }
          return { value: result };
        }
        if (message?.type === 'error') {
          const error = new Error(message.error.message);
          error.name = message.error.name;
          return { error };
        }
        return { error: new Error('Portable scene admission worker sent an invalid response.') };
      },
    }
  );
}

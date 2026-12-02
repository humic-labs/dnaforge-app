import { parentPort } from 'node:worker_threads';
import { preferCurrentThread } from '../thread-scheduling.cjs';
import type { MigrationRenderValidationResponse } from '../../shared/benchling-migration-render-validation';
import {
  MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA,
  MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA,
  validateMigrationRenderRequestInMain,
  type MainRenderValidationWorkerJob,
} from './main-render-validation';

preferCurrentThread('userInitiated');

export type MainRenderValidationWorkerResponse =
  | Readonly<{
      type: 'result';
      schema: typeof MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA;
      response: MigrationRenderValidationResponse;
    }>
  | Readonly<{
      type: 'error';
      error: { name: string; message: string };
    }>;

if (!parentPort) {
  throw new Error('Main render validation worker started without a parent port.');
}

parentPort.once('message', async (job: MainRenderValidationWorkerJob) => {
  try {
    if (job?.schema !== MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA) {
      throw new Error('Main render validation worker received an unsupported job.');
    }
    const response = await validateMigrationRenderRequestInMain(job.request);
    post({
      type: 'result',
      schema: MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA,
      response,
    });
  } catch (error) {
    const normalized = error instanceof Error ? error : new Error(String(error));
    post({
      type: 'error',
      error: {
        name: normalized.name,
        message: normalized.message,
      },
    });
  }
});

function post(response: MainRenderValidationWorkerResponse): void {
  parentPort?.postMessage(response);
}

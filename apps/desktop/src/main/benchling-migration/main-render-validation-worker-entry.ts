import { serveSingleWorkerRequest, type SingleWorkerReply } from '../single-request-worker';
import {
  MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA,
  MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA,
  validateMigrationRenderRequestInMain,
  type MainRenderValidationWorkerJob,
} from './main-render-validation';

async function validate(job: MainRenderValidationWorkerJob) {
  if (job?.schema !== MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA) {
    throw new Error('Main render validation worker received an unsupported job.');
  }
  const response = await validateMigrationRenderRequestInMain(job.request);
  return { schema: MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA, response } as const;
}

export type MainRenderValidationWorkerResponse = SingleWorkerReply<
  Awaited<ReturnType<typeof validate>>
>;

serveSingleWorkerRequest('Main render validation', validate);

import { runWorkerRequest } from '../worker-request';
import type { Worker } from 'node:worker_threads';
import {
  parseMigrationRenderValidationResponse,
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from '../../shared/benchling-migration-render-validation';
import {
  MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA,
  MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA,
  validateMigrationRenderRequestInMain,
  type MainRenderValidationWorkerJob,
} from './main-render-validation';
import type { MainRenderValidationWorkerResponse } from './main-render-validation-worker-entry';

export type MainRenderValidationWorkerOptions = Readonly<{
  timeoutMs: number;
  createWorker?: () => Worker;
}>;

export async function validateMigrationRenderRequestInDedicatedWorker(
  request: MigrationRenderValidationRequest,
  options: MainRenderValidationWorkerOptions
): Promise<MigrationRenderValidationResponse> {
  if (!options.createWorker && process.env.VITEST) {
    return parseMigrationRenderValidationResponse(
      await validateMigrationRenderRequestInMain(request)
    );
  }
  const job: MainRenderValidationWorkerJob = {
    schema: MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA,
    request,
  };
  const worker = options.createWorker ? options.createWorker() : await createPackagedWorker();
  return runWorkerRequest<MainRenderValidationWorkerResponse, MigrationRenderValidationResponse>(
    worker,
    job,
    {
      timeout: { ms: options.timeoutMs, message: 'Destination render validation timed out.' },
      exitError: (code) => new Error(`The validation worker exited early (code ${code}).`),
      reply(message) {
        if (
          message?.type === 'result' &&
          message.schema === MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA
        ) {
          try {
            return { value: parseMigrationRenderValidationResponse(message.response) };
          } catch (error) {
            return {
              error:
                error instanceof Error
                  ? error
                  : new Error('The validation worker returned malformed evidence.'),
            };
          }
        }
        if (message?.type === 'error') {
          const error = new Error(message.error.message);
          error.name = message.error.name;
          return { error };
        }
        return { error: new Error('The validation worker returned an invalid response.') };
      },
    }
  );
}

async function createPackagedWorker(): Promise<Worker> {
  const module = await import('./main-render-validation-worker-entry?nodeWorker');
  return module.default({});
}

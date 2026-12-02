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
  return new Promise<MigrationRenderValidationResponse>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      worker.removeListener('exit', onExit);
    };
    const finish = (
      outcome:
        | { kind: 'resolve'; value: MigrationRenderValidationResponse }
        | { kind: 'reject'; error: Error }
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker
        .terminate()
        .catch(() => undefined)
        .then(() => {
          if (outcome.kind === 'resolve') resolvePromise(outcome.value);
          else rejectPromise(outcome.error);
        });
    };
    const onMessage = (message: MainRenderValidationWorkerResponse): void => {
      if (
        message?.type === 'result' &&
        message.schema === MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA
      ) {
        try {
          finish({
            kind: 'resolve',
            value: parseMigrationRenderValidationResponse(message.response),
          });
        } catch (error) {
          finish({
            kind: 'reject',
            error:
              error instanceof Error
                ? error
                : new Error('The validation worker returned malformed evidence.'),
          });
        }
        return;
      }
      if (message?.type === 'error') {
        const error = new Error(message.error.message);
        error.name = message.error.name;
        finish({ kind: 'reject', error });
        return;
      }
      finish({
        kind: 'reject',
        error: new Error('The validation worker returned an invalid response.'),
      });
    };
    const onError = (error: Error): void => finish({ kind: 'reject', error });
    const onExit = (code: number): void =>
      finish({
        kind: 'reject',
        error: new Error(`The validation worker exited early (code ${code}).`),
      });
    timer = setTimeout(
      () =>
        finish({
          kind: 'reject',
          error: new Error('Destination render validation timed out.'),
        }),
      options.timeoutMs
    );
    timer.unref?.();
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage(job);
  });
}

async function createPackagedWorker(): Promise<Worker> {
  const module = await import('./main-render-validation-worker-entry?nodeWorker');
  return module.default({});
}

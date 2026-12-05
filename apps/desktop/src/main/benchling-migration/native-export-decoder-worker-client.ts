import { runWorkerRequest } from '../worker-request';
import type { Worker } from 'node:worker_threads';

import type { NativeExportDecoderWorkerResponse } from './native-export-decoder-worker-entry';
import {
  NATIVE_EXPORT_DECODER_WORKER_JOB_SCHEMA,
  NATIVE_EXPORT_DECODER_WORKER_RESULT_SCHEMA,
  runNativeExportDecoderWorkerJob,
} from './native-export-decoder-worker-job';
import type {
  DecodedLocalNativeExportEvidence,
  DecodeLocalBenchlingNativeExportInput,
  NativeExportDecodeProgressListener,
} from './native-export-decoder';

export async function decodeLocalNativeExportInDedicatedWorker(
  input: DecodeLocalBenchlingNativeExportInput,
  createWorker?: () => Worker,
  onProgress?: NativeExportDecodeProgressListener
): Promise<DecodedLocalNativeExportEvidence> {
  const job = { schema: NATIVE_EXPORT_DECODER_WORKER_JOB_SCHEMA, input } as const;
  if (!createWorker && process.env.VITEST) {
    return (await runNativeExportDecoderWorkerJob(job, onProgress)).decoded;
  }
  const worker = createWorker ? createWorker() : await createPackagedWorker();
  return runWorkerRequest<NativeExportDecoderWorkerResponse, DecodedLocalNativeExportEvidence>(
    worker,
    job,
    {
      exitError: (code) => new Error(`Native export decoder worker exited early (code ${code}).`),
      reply(message) {
        if (message?.type === 'progress') {
          const { completed, total } = message.progress ?? {};
          if (
            !Number.isSafeInteger(completed) ||
            !Number.isSafeInteger(total) ||
            completed < 0 ||
            total <= 0 ||
            completed > total
          ) {
            return { error: new Error('Native export decoder worker sent invalid progress.') };
          }
          onProgress?.({ completed, total });
          return undefined;
        }
        if (
          message?.type === 'result' &&
          message.result?.schema === NATIVE_EXPORT_DECODER_WORKER_RESULT_SCHEMA &&
          Array.isArray(message.result.decoded?.sourceObjects) &&
          Array.isArray(message.result.decoded?.entries)
        ) {
          return { value: message.result.decoded };
        }
        if (message?.type === 'error') {
          const error = new Error(message.error.message) as Error & {
            code?: string;
            entryPath?: string;
          };
          error.name = message.error.name;
          error.code = message.error.code;
          error.entryPath = message.error.entryPath;
          return { error };
        }
        return { error: new Error('Native export decoder worker sent an invalid response.') };
      },
    }
  );
}

async function createPackagedWorker(): Promise<Worker> {
  const module = await import('./native-export-decoder-worker-entry?nodeWorker');
  return module.default({});
}

import { runWorkerSession } from './worker-request';
import type { Worker } from 'node:worker_threads';

import type { ValidatedDesktopSyncLatestBundleEnvelope } from './workspace-sync-bundle-integrity';
import type { WorkspaceSyncLatestWorkerResponse } from './workspace-sync-latest-worker-entry';

interface WorkspaceSyncLatestWorkerOptions {
  readonly createWorker?: () => Worker;
  readonly loadWorker?: () => Promise<Worker>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const MAX_LATEST_WORKER_MS = 30_000;

function stoppedError(): Error {
  const error = new Error('Workspace sync latest parsing was stopped.');
  error.name = 'AbortError';
  return error;
}

async function createPackagedWorker(): Promise<Worker> {
  const module = await import('./workspace-sync-latest-worker-entry?nodeWorker');
  return module.default({});
}

export async function parseAndValidateDesktopSyncLatestInDedicatedWorker(
  bytes: Uint8Array,
  options: WorkspaceSyncLatestWorkerOptions = {}
): Promise<ValidatedDesktopSyncLatestBundleEnvelope> {
  const worker = options.createWorker
    ? options.createWorker()
    : await (options.loadWorker ?? createPackagedWorker)();
  const timeoutMs = Math.max(
    1,
    Math.min(options.timeoutMs ?? MAX_LATEST_WORKER_MS, MAX_LATEST_WORKER_MS)
  );

  return runWorkerSession<
    WorkspaceSyncLatestWorkerResponse,
    ValidatedDesktopSyncLatestBundleEnvelope
  >(
    worker,
    {
      timeout: {
        ms: timeoutMs,
        message: 'Workspace sync latest parsing exceeded its execution deadline.',
      },
      cancellation: { signal: options.signal, error: stoppedError },
      exitError: (code) => new Error(`Workspace sync latest worker exited early (code ${code}).`),
      reply(message) {
        if (message?.type === 'result') return { value: message.latest };
        if (message?.type === 'error') {
          const error = new Error(message.error.message);
          error.name = message.error.name;
          return { error };
        }
        return { error: new Error('Workspace sync latest worker sent an invalid response.') };
      },
    },
    (onError) => {
      const transferable =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      try {
        worker.postMessage(transferable, [transferable.buffer]);
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    }
  );
}

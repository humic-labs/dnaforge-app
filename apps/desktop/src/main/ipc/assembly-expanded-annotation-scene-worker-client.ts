import type { DedicatedWorkerLikeV1 } from './process-worker';
import type { SourceAnnotationAliasesV1 } from '@waypoint/genome-renderer/pure';
import type { SearchJobPairV1 } from './assembly-search-chromosome-pool';

import type {
  ExpandedAnnotationSceneWorkerJob,
  ExpandedAnnotationSceneInventoryWorkerResult,
  ExpandedAnnotationSceneWorkerResult,
  ExpandedAnnotationSceneWorkerSetJob,
  ExpandedAnnotationSceneWorkerSetResult,
} from './assembly-expanded-annotation-scene-compiler';
import type {
  AssemblyAnnotationSearchWorkerProgress,
  AssemblyAnnotationSearchWorkerJob,
  AssemblyAnnotationSearchWorkerResult,
} from './assembly-annotation-search-compiler';
import type {
  AssemblyProteinSearchWorkerJob,
  AssemblyProteinSearchWorkerResult,
} from './assembly-protein-search-build';

export type ExpandedAnnotationSceneWorkerRequest =
  | { type: 'compile'; job: ExpandedAnnotationSceneWorkerJob }
  | { type: 'inventory'; job: ExpandedAnnotationSceneWorkerJob }
  | { type: 'source-aliases'; job: ExpandedAnnotationSceneWorkerJob; expectedPayloadSha256: string }
  | { type: 'compile-set'; job: ExpandedAnnotationSceneWorkerSetJob }
  | { type: 'compile-search'; job: AssemblyAnnotationSearchWorkerJob }
  | { type: 'compile-protein-search'; job: AssemblyProteinSearchWorkerJob }
  | { type: 'compile-searches'; job: SearchJobPairV1 };

export type ExpandedAnnotationSceneWorkerResponse =
  | { type: 'result'; result: ExpandedAnnotationSceneWorkerResult }
  | { type: 'inventory-result'; result: ExpandedAnnotationSceneInventoryWorkerResult }
  | { type: 'source-aliases-result'; result: readonly SourceAnnotationAliasesV1[] }
  | { type: 'set-result'; result: ExpandedAnnotationSceneWorkerSetResult }
  | { type: 'search-progress'; progress: AssemblyAnnotationSearchWorkerProgress }
  | { type: 'search-result'; result: AssemblyAnnotationSearchWorkerResult }
  | { type: 'protein-search-result'; result: AssemblyProteinSearchWorkerResult }
  | { type: 'searches-result'; result: PairedSearchWorkerResultV1 }
  | { type: 'error'; error: { name: string; message: string } };

type WorkerOutcomeV1<T> = { value: T } | { error: { name: string; message: string } };

export interface PairedSearchWorkerResultV1 {
  readonly annotation: WorkerOutcomeV1<AssemblyAnnotationSearchWorkerResult>;
  readonly protein: WorkerOutcomeV1<AssemblyProteinSearchWorkerResult>;
}

interface ExpandedAnnotationSceneWorkerClientOptions {
  createWorker: () => DedicatedWorkerLikeV1;
  signal?: AbortSignal;
  onAnnotationSearchProgress?: (progress: AssemblyAnnotationSearchWorkerProgress) => void;
}

function abortError(): Error {
  const error = new Error('Expanded annotation scene compilation was aborted.');
  error.name = 'AbortError';
  return error;
}

function structuredWorkerError(error: { name: string; message: string }): Error {
  const reconstructed = new Error(error.message);
  reconstructed.name = error.name;
  return reconstructed;
}

function runWorker<T>(
  options: ExpandedAnnotationSceneWorkerClientOptions,
  request: ExpandedAnnotationSceneWorkerRequest,
  isResult: (
    message: ExpandedAnnotationSceneWorkerResponse
  ) => message is ExpandedAnnotationSceneWorkerResponse & { result: T },
  name: string,
  exitTiming: 'early' | 'before completion'
): Promise<T> {
  const worker = options.createWorker();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      worker.removeListener('exit', onExit);
      options.signal?.removeEventListener('abort', onAbort);
      void worker
        .terminate()
        .catch(() => undefined)
        .then(settle);
    };
    const onError = (error: Error) => finish(() => reject(error));
    const onExit = (code: number) =>
      onError(new Error(`${name} worker exited ${exitTiming} (code ${code}).`));
    const onAbort = () => onError(abortError());
    const onMessage = (message: ExpandedAnnotationSceneWorkerResponse) => {
      if (isResult(message)) {
        const value = message.result;
        finish(() => resolve(value));
      } else if (message?.type === 'error') {
        onError(structuredWorkerError(message.error));
      } else if (
        message?.type === 'search-progress' &&
        (request.type === 'compile-search' || request.type === 'compile-searches')
      ) {
        options.onAnnotationSearchProgress?.(message.progress);
      } else {
        onError(new Error(`${name} worker sent an invalid response.`));
      }
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    else worker.postMessage(request);
  });
}

export function runRetainedSourceAnnotationAliasesWorkerV1(
  job: ExpandedAnnotationSceneWorkerJob,
  expectedPayloadSha256: string,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<readonly SourceAnnotationAliasesV1[]> {
  return runWorker(
    options,
    { type: 'source-aliases', job, expectedPayloadSha256 },
    (message) => message?.type === 'source-aliases-result',
    'Retained annotation source',
    'before completion'
  );
}

export function runExpandedAnnotationSceneWorker(
  job: ExpandedAnnotationSceneWorkerJob,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<ExpandedAnnotationSceneWorkerResult> {
  return runWorker(
    options,
    { type: 'compile', job },
    (message) => message?.type === 'result',
    'Expanded annotation scene',
    'before completion'
  );
}

export function runExpandedAnnotationSceneSetWorker(
  job: ExpandedAnnotationSceneWorkerSetJob,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<ExpandedAnnotationSceneWorkerSetResult> {
  return runWorker(
    options,
    { type: 'compile-set', job },
    (message) => message?.type === 'set-result',
    'Expanded annotation scene-set',
    'before completion'
  );
}

export function runExpandedAnnotationSceneInventoryWorker(
  job: ExpandedAnnotationSceneWorkerJob,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<ExpandedAnnotationSceneInventoryWorkerResult> {
  return runWorker(
    options,
    { type: 'inventory', job },
    (message) => message?.type === 'inventory-result',
    'Expanded annotation inventory',
    'early'
  );
}

export function runAssemblyAnnotationSearchWorker(
  job: AssemblyAnnotationSearchWorkerJob,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<AssemblyAnnotationSearchWorkerResult> {
  return runWorker(
    options,
    { type: 'compile-search', job },
    (message) => message?.type === 'search-result',
    'Assembly annotation search',
    'early'
  );
}

export function runAssemblyProteinSearchWorker(
  job: AssemblyProteinSearchWorkerJob,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<AssemblyProteinSearchWorkerResult> {
  return runWorker(
    options,
    { type: 'compile-protein-search', job },
    (message) => message?.type === 'protein-search-result',
    'Assembly protein search',
    'early'
  );
}

export function runAssemblySearchesWorker(
  job: SearchJobPairV1,
  options: ExpandedAnnotationSceneWorkerClientOptions
): Promise<PairedSearchWorkerResultV1> {
  return runWorker(
    options,
    { type: 'compile-searches', job },
    (message) => message?.type === 'searches-result',
    'Assembly search',
    'early'
  );
}

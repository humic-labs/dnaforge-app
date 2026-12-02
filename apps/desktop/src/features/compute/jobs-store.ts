import { create } from 'zustand';

import { platform } from '../../platform';
import type {
  ComputeImportDetails,
  ComputeJobIntentInput,
  ComputeJobIntentReceipt,
  ComputeJobRecord,
  ComputeJobsListOptions,
  ComputeJobsSnapshot,
} from '../../shared/compute-jobs-ipc';
import { createCollectionStoreRuntime } from '../jobs/collection-store-runtime';

export type { ComputeJobRecord, ComputeJobState } from '../../shared/compute-jobs-ipc';

export interface ComputeJobsState {
  jobs: ComputeJobRecord[];
  scopedJobs: ComputeJobRecord[];
  loading: boolean;
  error: string | null;

  observedAtMs: number | null;

  collectionStale: boolean;

  coverage: Omit<ComputeJobsSnapshot, 'jobs'> | null;
  refresh(options?: ComputeJobsListOptions): Promise<void>;
  recordIntent(input: ComputeJobIntentInput): Promise<ComputeJobIntentReceipt>;
  markSubmitted(id: string, remoteId: string): Promise<ComputeJobRecord | null>;
  markFailed(id: string, error: string): Promise<ComputeJobRecord | null>;
  markSubmissionUnknown(id: string, error: string): Promise<ComputeJobRecord | null>;
  markCanceled(id: string, providerState: string): Promise<ComputeJobRecord | null>;
  markImported(
    id: string,
    paths: string[],
    details?: ComputeImportDetails | null
  ): Promise<ComputeJobRecord | null>;
  invalidateRuntime(): void;
  resetForTests(): void;
}

function upsert(jobs: ComputeJobRecord[], job: ComputeJobRecord | null): ComputeJobRecord[] {
  if (!job) return jobs;
  return [job, ...jobs.filter((j) => j.id !== job.id)];
}

export const useComputeJobsStore = create<ComputeJobsState>((set) => {
  const runtime = createCollectionStoreRuntime();
  let scopedRequestSequence = 0;
  let collectionLimit = 200;

  const write = async <T extends ComputeJobRecord | null>(
    operation: () => Promise<T>
  ): Promise<T> => {
    const token = runtime.beginWrite();
    set({ loading: false, collectionStale: true });
    let job: T;
    try {
      job = await operation();
    } catch (error) {
      if (runtime.failWrite(token)) {
        set({ loading: false, collectionStale: true });
      }
      throw error;
    }
    if (runtime.isCurrentRuntime(token.runtime)) {
      const accepted = job !== null && runtime.finishWrite(token, job.id);
      if (job === null) runtime.finishWrite(token);
      set((state) => ({
        jobs: accepted ? upsert(state.jobs, job) : state.jobs,
        loading: false,
        collectionStale: true,
        ...(accepted ? { error: null, observedAtMs: Date.now() } : {}),
      }));
    }
    return job;
  };

  return {
    jobs: [],
    scopedJobs: [],
    loading: false,
    error: null,
    observedAtMs: null,
    collectionStale: true,
    coverage: null,

    async refresh(options) {
      const scoped = options?.proteinSequence !== undefined || Boolean(options?.states?.length);
      const requestedLimit = Math.min(Math.max(options?.limit ?? 200, 1), 1000);
      if (scoped) {
        const scopedRuntime = runtime.currentRuntime();
        const scopedRequest = ++scopedRequestSequence;
        const query = {
          ...options,
          ...(options?.states ? { states: [...options.states] } : {}),
          limit: requestedLimit,
        };
        try {
          const jobs = await platform().compute.listJobs(query);
          if (!runtime.isCurrentRuntime(scopedRuntime) || scopedRequest !== scopedRequestSequence) {
            return;
          }
          if (runtime.hasPendingWrites()) return;
          const ids = new Set(jobs.map((job) => job.id));
          set((state) => ({
            jobs: [...jobs, ...state.jobs.filter((job) => !ids.has(job.id))],
            scopedJobs: jobs,
            observedAtMs: Date.now(),
          }));
        } catch (error) {
          if (!runtime.isCurrentRuntime(scopedRuntime) || scopedRequest !== scopedRequestSequence) {
            return;
          }
          set({
            error: error instanceof Error ? error.message : 'Could not load compute jobs.',
          });
        }
        return;
      }

      const token = runtime.beginRead();
      if (Number.isFinite(requestedLimit)) {
        collectionLimit = Math.max(collectionLimit, requestedLimit);
      }
      set({ loading: true });
      try {
        const snapshot = await platform().compute.listJobsSnapshot({
          historyLimit: collectionLimit,
        });
        if (!runtime.isCurrentRead(token)) return;
        if (runtime.hasPendingWrites()) {
          set({ loading: false, collectionStale: true });
          return;
        }
        runtime.clearAcknowledgments();
        const { jobs, ...coverage } = snapshot;
        set({
          jobs,
          coverage,
          loading: false,
          error: null,
          collectionStale: false,
          observedAtMs: Date.now(),
        });
      } catch (error) {
        if (!runtime.isCurrentRead(token)) return;
        set({
          loading: false,
          collectionStale: true,
          error: error instanceof Error ? error.message : 'Could not load compute jobs.',
        });
      }
    },

    async markSubmissionUnknown(id, error) {
      return write(() => platform().compute.markJobSubmissionUnknown(id, error));
    },

    async recordIntent(input) {
      return write(() => platform().compute.recordJobIntent(input));
    },

    async markSubmitted(id, remoteId) {
      return write(() => platform().compute.markJobSubmitted(id, remoteId));
    },

    async markFailed(id, error) {
      return write(() => platform().compute.markJobFailed(id, error));
    },

    async markCanceled(id, providerState) {
      return write(() => platform().compute.markJobCanceled(id, providerState));
    },

    async markImported(id, paths, details) {
      return write(() => platform().compute.markJobImported(id, paths, details));
    },

    invalidateRuntime() {
      runtime.invalidateRuntime();
      scopedRequestSequence += 1;
      set({ loading: false, error: null, collectionStale: true });
    },

    resetForTests() {
      runtime.reset();
      scopedRequestSequence += 1;
      collectionLimit = 200;
      set({
        jobs: [],
        scopedJobs: [],
        loading: false,
        error: null,
        observedAtMs: null,
        collectionStale: true,
        coverage: null,
      });
    },
  };
});

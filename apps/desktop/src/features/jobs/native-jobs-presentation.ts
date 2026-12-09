import type {
  JobsSidebarCollectionObservation,
  JobsSidebarJob,
  JobsSidebarObservation,
  JobsSidebarSnapshot,
} from './presentation';

export interface NativeJobsSource<Job> {
  readonly jobs: readonly Job[];
  readonly observedAtMs: number | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly collectionStale?: boolean;
}

export interface NativeJobCounts {
  readonly jobCount: number;
  readonly activeCount: number;
  readonly terminalCount: number;
  readonly historyComplete: boolean;
}

export function projectNativeJobsSnapshot<Job>(
  source: NativeJobsSource<Job>,
  nowMs: number,
  counts: NativeJobCounts | null | undefined,
  staleReason: string | undefined,
  unloadedReason: string,
  presentJob: (job: Job, observation: JobsSidebarObservation) => JobsSidebarJob
): JobsSidebarSnapshot {
  const { observedAtMs, error } = source;
  const unavailable = error || (observedAtMs !== null && staleReason);
  let collectionObservation: JobsSidebarCollectionObservation;
  if (unavailable) {
    collectionObservation = {
      state: 'unavailable',
      ...(observedAtMs !== null ? { observedAtMs } : {}),
      reason: unavailable,
      canReconnect: true,
    };
  } else if (observedAtMs === null) {
    collectionObservation = {
      state: 'connecting',
      ...(source.loading ? {} : { reason: unloadedReason }),
    };
  } else {
    collectionObservation = { state: 'current', observedAtMs };
  }
  const observed = observedAtMs ?? nowMs;
  const observation: JobsSidebarObservation =
    error || staleReason
      ? { freshness: 'stale', observedAtMs: observed, reason: error ?? staleReason }
      : { freshness: 'current', observedAtMs: observed };
  return {
    nowMs,
    collectionObservation,
    jobs: source.jobs.map((job) => presentJob(job, { ...observation })),
    ...(counts
      ? {
          historySummary: {
            operationCount: counts.jobCount,
            activeCount: counts.activeCount,
            terminalCount: counts.terminalCount,
            historyComplete: counts.historyComplete,
          },
        }
      : {}),
  };
}

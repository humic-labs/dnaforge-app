import { beforeEach, vi } from 'vitest';

import type { ComputeJobRecord } from '../../shared/compute-jobs-ipc';

const mocks = vi.hoisted(() => ({
  listJobs: vi.fn(),
  listJobsSnapshot: vi.fn(),
  recordJobIntent: vi.fn(),
  markJobSubmitted: vi.fn(),
  markJobFailed: vi.fn(),
  markJobCanceled: vi.fn(),
  markJobImported: vi.fn(),
}));

vi.mock('../../platform', () => ({
  platform: () => ({ compute: mocks }),
}));

import { useComputeJobsStore } from './jobs-store';

const NOW = Date.UTC(2026, 8, 15, 22, 0, 0);

function job(overrides: Partial<ComputeJobRecord> = {}): ComputeJobRecord {
  return {
    id: 'compute-local-1',
    provider: 'tamarind',
    toolId: 'esmfold',
    label: 'Hosted folding proof',
    settingsHash: 'settings-hash',
    settings: {},
    remoteId: 'provider-job-1',
    state: 'submitted',
    providerState: 'QUEUED',
    costEstimate: null,
    costEstimateUnit: null,
    costActual: null,
    costActualUnit: null,
    workspaceRoot: '/workspace',
    importedPaths: [],
    lastError: null,
    pollCount: 0,
    nextPollAt: null,
    createdAt: new Date(NOW - 10_000).toISOString(),
    updatedAt: new Date(NOW - 1_000).toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  useComputeJobsStore.getState().resetForTests();

  mocks.listJobsSnapshot.mockImplementation(async ({ historyLimit }: { historyLimit: number }) => {
    const jobs = (await mocks.listJobs({ limit: historyLimit })) as ComputeJobRecord[];
    const activeCount = jobs.filter((row) =>
      ['intent', 'submitted', 'queued', 'running'].includes(row.state)
    ).length;
    return {
      jobs,
      jobCount: jobs.length,
      activeCount,
      terminalCount: jobs.length - activeCount,
      activeComplete: true,
      historyComplete: true,
      historyLimit,
    };
  });
});

export { job, mocks, NOW };

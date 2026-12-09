import { describe, expect, it } from 'vitest';
import type { ComputeJobRecord } from '../../shared/compute-jobs-ipc';
import { job, mocks } from './jobs-store-test-fixture';
import { useComputeJobsStore } from './jobs-store';

describe('same-job write acknowledgement ownership', () => {
  it('keeps the later cancel acknowledgement when a submitted acknowledgement arrives last', async () => {
    const submitted = Promise.withResolvers<ComputeJobRecord>();
    mocks.markJobSubmitted.mockReturnValueOnce(submitted.promise);
    const first = useComputeJobsStore.getState().markSubmitted('compute-local-1', 'provider-job-1');
    mocks.markJobCanceled.mockResolvedValueOnce(
      job({ state: 'canceled', providerState: 'Stopped' })
    );
    await useComputeJobsStore.getState().markCanceled('compute-local-1', 'Stopped');
    submitted.resolve(job());
    await first;
    expect(useComputeJobsStore.getState().jobs).toEqual([
      job({ state: 'canceled', providerState: 'Stopped' }),
    ]);
  });

  it('retains an earlier successful acknowledgement when a later mutation fails', async () => {
    const submitted = Promise.withResolvers<ComputeJobRecord>();
    mocks.markJobSubmitted.mockReturnValueOnce(submitted.promise);
    const first = useComputeJobsStore.getState().markSubmitted('compute-local-1', 'provider-job-1');
    mocks.markJobCanceled.mockRejectedValueOnce(new Error('native disconnected'));
    await expect(
      useComputeJobsStore.getState().markCanceled('compute-local-1', 'Stopped')
    ).rejects.toThrow('native disconnected');
    submitted.resolve(job());
    await first;
    expect(useComputeJobsStore.getState().jobs).toEqual([job()]);
  });

  it('does not discard a different job acknowledgement when another job settles first', async () => {
    const submitted = Promise.withResolvers<ComputeJobRecord>();
    mocks.markJobSubmitted.mockReturnValueOnce(submitted.promise);
    const first = useComputeJobsStore.getState().markSubmitted('compute-local-1', 'provider-job-1');
    const other = job({ id: 'compute-local-2', state: 'canceled' });
    mocks.markJobCanceled.mockResolvedValueOnce(other);
    await useComputeJobsStore.getState().markCanceled(other.id, 'Stopped');
    submitted.resolve(job());
    await first;
    expect(useComputeJobsStore.getState().jobs).toEqual([job(), other]);
  });
});

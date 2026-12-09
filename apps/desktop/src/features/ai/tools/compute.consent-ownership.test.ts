import { jobsBridge } from '../../../main/__tests__/compute-tools-platform-fixture';
import { describe, expect, it, vi } from 'vitest';
import { api, run, submitArgs } from '../../../test/ai/compute-tool-fixture';
import { useConfirmDialogStore } from '../../../components/confirm-dialog-store';
import { useComputeConsentStore } from '../../compute/public/agent-tools';
import { computeSubmitTool } from './compute';

describe('compute submission budget ownership', () => {
  it.each(['job cap', 'cost cap'] as const)(
    'rechecks the %s after an overlapping submission is acknowledged',
    async (limit) => {
      useComputeConsentStore
        .getState()
        .setBudget(
          limit === 'job cap' ? { maxJobs: 1, maxCost: 100 } : { maxJobs: 100, maxCost: 0.6 }
        );
      useComputeConsentStore.getState().recordConfirmation('tamarind');
      let acknowledge!: (value: unknown) => void;
      const response = {
        status: 200,
        data: {
          provider: 'tamarind',
          remote_id: 'first-job',
          tool_id: 'alphafold',
          artifact_refs: [],
        },
      };
      api.submit.mockReturnValueOnce(
        new Promise((resolve) => {
          acknowledge = resolve;
        })
      );
      const first = run(computeSubmitTool, submitArgs);
      await vi.waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
      const second = run(computeSubmitTool, {
        ...submitArgs,
        settings: { sequence: 'MKKLLAA' },
        label: 'different-job',
      });
      try {
        acknowledge(response);
        await first;
        await vi.waitFor(() => expect(useConfirmDialogStore.getState().request).not.toBeNull());
        expect(api.submit).toHaveBeenCalledTimes(1);
        useConfirmDialogStore.getState().resolveCurrent(false);
        await expect(second).resolves.toMatchObject({ ok: false, error: 'user_declined' });
        expect(jobsBridge.recordJobIntent).toHaveBeenCalledTimes(1);
      } finally {
        acknowledge(response);
        useConfirmDialogStore.getState().resolveCurrent(false);
        await Promise.allSettled([first, second]);
      }
    }
  );
});

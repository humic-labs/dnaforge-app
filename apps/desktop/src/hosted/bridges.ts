import { hostedDurableSync, hostedWorkspaceSessionController } from './controller';
import { createHostedAgentConfirm } from './dialogs';
import { createHostedGenome } from './genome';
import { createHostedLims } from './lims';
import {
  createHostedReferenceAssets,
  hostedPreparedReferences,
} from './reference-genomes/hosted-reference-genomes';

export const hostedAgentConfirm = createHostedAgentConfirm();
export const hostedLims = createHostedLims({
  getAccountId: () => hostedWorkspaceSessionController.getState?.()?.principal?.id ?? null,
  subscribeAccountChange: (onAccountChange) => {
    let lastAccountId = hostedWorkspaceSessionController.getState?.()?.principal?.id ?? null;
    const checkController = () => {
      const nextAccountId = hostedWorkspaceSessionController.getState?.()?.principal?.id ?? null;
      if (nextAccountId !== lastAccountId) {
        lastAccountId = nextAccountId;
        onAccountChange(nextAccountId);
      }
    };
    const unsubscribeController = hostedWorkspaceSessionController.subscribe?.(checkController);
    const unsubscribeSync = hostedDurableSync.onAccountChange?.((nextAccountId) => {
      lastAccountId = nextAccountId;
      onAccountChange(nextAccountId);
    });
    return () => {
      unsubscribeController?.();
      unsubscribeSync?.();
    };
  },
});
export const hostedGenome = createHostedGenome(hostedPreparedReferences);
export const hostedReferenceAssets = createHostedReferenceAssets();

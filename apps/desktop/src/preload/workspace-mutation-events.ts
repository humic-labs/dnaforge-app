import { rendererIpc } from '../shared/ipc-contract';
import type { WorkspaceSyncReplicaLifecycleEvent } from '../shared/workspace-sync-ipc';
import type {
  WorkspaceRendererMutationEvent,
  WorkspaceRendererMutationEvents,
  WorkspaceRendererMutationAck,
} from '../shared/workspace-renderer-mutation';

function lifecycleListener<
  Event extends WorkspaceRendererMutationEvent | WorkspaceSyncReplicaLifecycleEvent,
>(
  callback: (event: Event) => void | Promise<void>,
  ackChannel: 'workspace:mutationAck' | 'cloudSync:replicaAppliedAck'
) {
  return (_event: Electron.IpcRendererEvent, payload: Event) => {
    const acknowledge = (result: { status: 'ok' } | { status: 'failed'; error?: string }) => {
      if (payload.phase === 'released' || payload.phase === 'aborted') return;
      const ack: WorkspaceRendererMutationAck = {
        deliveryId: payload.deliveryId,
        phase: payload.phase,
        ...result,
      };
      rendererIpc.send(ackChannel, ack);
    };
    void Promise.resolve()
      .then(() => callback(payload))
      .then(
        () => acknowledge({ status: 'ok' }),
        (error: unknown) => {
          if (ackChannel === 'cloudSync:replicaAppliedAck') {
            console.error(`[cloudSync] replica ${payload.phase} failed:`, error);
            const message =
              error instanceof Error ? error.message : error === undefined ? '' : String(error);
            acknowledge({ status: 'failed', ...(message ? { error: message.slice(0, 500) } : {}) });
          } else {
            const cause = error ?? new Error('Document refresh failed');
            acknowledge({
              status: 'failed',
              error: (cause instanceof Error ? cause.message : String(cause)).slice(0, 500),
            });
          }
        }
      );
  };
}

export function createWorkspaceMutationEvents(): WorkspaceRendererMutationEvents {
  return {
    onLifecycle(callback) {
      const listener = lifecycleListener(callback, 'workspace:mutationAck');
      rendererIpc.on('workspace:mutation', listener);
      return () => rendererIpc.removeListener('workspace:mutation', listener);
    },
  };
}

export function subscribeCloudReplicaLifecycle(
  callback: (event: WorkspaceSyncReplicaLifecycleEvent) => void | Promise<void>
) {
  const listener = lifecycleListener(callback, 'cloudSync:replicaAppliedAck');
  rendererIpc.on('cloudSync:replicaApplied', listener);
  return () => rendererIpc.removeListener('cloudSync:replicaApplied', listener);
}

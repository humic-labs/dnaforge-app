import type {
  WorkspaceSyncReplicaAppliedEvent,
  WorkspaceSyncReplicaLifecycleEvent,
  WorkspaceSyncReplicaPreparingEvent,
} from './workspace-sync-ipc';
import type {
  WorkspaceRendererMutationEvent,
  WorkspaceRendererMutationIdentity,
} from './workspace-renderer-mutation';

type CloudIdentity = Pick<
  WorkspaceSyncReplicaPreparingEvent,
  'workspaceRoot' | 'workspaceUuid' | 'remoteVersionId'
>;
type Preparation = Omit<WorkspaceSyncReplicaPreparingEvent, 'deliveryId' | 'phase'>;

export function cloudWorkspaceIdentity(notice: CloudIdentity): WorkspaceRendererMutationIdentity {
  return {
    workspaceRoot: notice.workspaceRoot,
    source: {
      kind: 'cloud-sync',
      workspaceUuid: notice.workspaceUuid,
      remoteVersionId: notice.remoteVersionId,
    },
  };
}

export function cloudWorkspacePreparation(notice: Preparation) {
  return {
    ...cloudWorkspaceIdentity(notice),
    affectedNotebookIds: notice.affectedNotebookIds,
    affectedDesignIds: notice.affectedDesignIds,
    affectedEntityIds: [...new Set([...notice.affectedNotebookIds, ...notice.affectedDesignIds])],
  };
}

export function cloudWorkspaceApplied(
  notice: Omit<WorkspaceSyncReplicaAppliedEvent, 'deliveryId' | 'phase' | 'mutationToken'>
) {
  return {
    ...cloudWorkspacePreparation(notice),
    changedPaths: notice.changedPaths,
    deletedPaths: notice.deletedPaths,
    deletedDesignIds: notice.deletedDesignIds,
    deletedEntityIds: notice.deletedDesignIds,
    ...(notice.warnings ? { warnings: notice.warnings } : {}),
  };
}

export function cloudWorkspaceMutation(
  event: WorkspaceSyncReplicaLifecycleEvent
): WorkspaceRendererMutationEvent {
  const { deliveryId } = event;
  if (event.phase === 'preparing')
    return { ...cloudWorkspacePreparation(event), deliveryId, phase: 'preparing' };
  if (event.phase === 'applied')
    return {
      ...cloudWorkspaceApplied(event),
      deliveryId,
      phase: 'applied',
      mutationToken: event.mutationToken,
    };
  return {
    ...cloudWorkspaceIdentity(event),
    deliveryId,
    phase: 'released',
    disposition: event.committed ? 'needs-recovery' : 'unchanged',
  };
}

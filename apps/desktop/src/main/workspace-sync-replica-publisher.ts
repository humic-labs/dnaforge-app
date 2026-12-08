import {
  cloudWorkspacePreparation,
  cloudWorkspaceApplied,
  cloudWorkspaceIdentity,
} from '../shared/cloud-workspace-mutation';
import type {
  WorkspaceSyncReplicaAppliedEvent,
  WorkspaceSyncReplicaAbortedEvent,
  WorkspaceSyncReplicaLifecycleEvent,
  WorkspaceSyncReplicaPreparingEvent,
} from '../shared/workspace-sync-ipc';
import type { WorkspaceRendererMutationEvent } from '../shared/workspace-renderer-mutation';
import {
  WorkspaceRendererMutationPublisher,
  type WorkspaceRendererMutationPublisherDeps,
  type WorkspaceRendererMutationTarget,
} from './workspace-renderer-mutation-publisher';

export type WorkspaceSyncReplicaAppliedNotice = Omit<
  WorkspaceSyncReplicaAppliedEvent,
  'deliveryId' | 'phase' | 'mutationToken'
>;
export type WorkspaceSyncReplicaPreparingNotice = Omit<
  WorkspaceSyncReplicaPreparingEvent,
  'deliveryId' | 'phase'
>;
type WorkspaceSyncReplicaAbortedNotice = Omit<
  WorkspaceSyncReplicaAbortedEvent,
  'deliveryId' | 'phase'
>;
export type WorkspaceSyncReplicaRendererTarget = WorkspaceRendererMutationTarget;
export interface WorkspaceSyncReplicaPublisherDeps extends Omit<
  WorkspaceRendererMutationPublisherDeps,
  'send'
> {
  send(target: WorkspaceSyncReplicaRendererTarget, event: WorkspaceSyncReplicaLifecycleEvent): void;
}

function cloudEvent(event: WorkspaceRendererMutationEvent): WorkspaceSyncReplicaLifecycleEvent {
  if (event.source.kind !== 'cloud-sync')
    throw new Error('Cloud handoff received another mutation source.');
  const base = {
    deliveryId: event.deliveryId,
    workspaceRoot: event.workspaceRoot,
    workspaceUuid: event.source.workspaceUuid,
    remoteVersionId: event.source.remoteVersionId,
  };
  if (event.phase === 'released')
    return {
      ...base,
      phase: 'aborted',
      ...(event.disposition === 'needs-recovery' ? { committed: true } : {}),
    };
  const affected = {
    affectedNotebookIds: event.affectedNotebookIds,
    affectedDesignIds: event.affectedDesignIds,
  };
  if (event.phase === 'preparing') return { ...base, ...affected, phase: 'preparing' };
  return {
    ...base,
    ...affected,
    phase: 'applied',
    mutationToken: event.mutationToken,
    changedPaths: event.changedPaths,
    deletedPaths: event.deletedPaths,
    deletedDesignIds: event.deletedDesignIds,
    ...(event.warnings ? { warnings: event.warnings } : {}),
  };
}

export class WorkspaceSyncReplicaPublisher {
  private readonly publisher: WorkspaceRendererMutationPublisher;
  constructor(deps: WorkspaceSyncReplicaPublisherDeps) {
    this.publisher = new WorkspaceRendererMutationPublisher({
      ...deps,
      send: (target, event) => deps.send(target, cloudEvent(event)),
    });
  }
  start(): void {
    this.publisher.start();
  }
  stop(): void {
    this.publisher.stop();
  }
  prepare(notice: WorkspaceSyncReplicaPreparingNotice): Promise<string | null> {
    return this.publisher.prepare(cloudWorkspacePreparation(notice));
  }
  publish(id: string | null, notice: WorkspaceSyncReplicaAppliedNotice): Promise<void> {
    return this.publisher.publish(id, cloudWorkspaceApplied(notice));
  }
  abort(id: string | null, notice: WorkspaceSyncReplicaAbortedNotice): void {
    this.publisher.abort(
      id,
      cloudWorkspaceIdentity(notice),
      notice.committed ? 'needs-recovery' : 'unchanged'
    );
  }
}

import type { ResourceId, ResourceRevisionId, WorkspacePath } from './identity';
import type { ResourceState, WorkspaceResourceSlotView } from './types';
import { defineResourceRevision } from './records';
import { getResourceStateRecord, type ResourceStateRecord } from './resource-state';
import { composeIndexedWorkspaceSlots, buildMergedSnapshotIndexes } from './merge-structure';
import {
  emptyWorkspaceIndexes,
  inspectWorkspaceResourceInIndexes,
  listWorkspaceResourcesInIndexes,
  updateWorkspaceResourceIndexes,
  type WorkspaceIndexError,
  type WorkspaceIndexes,
} from './workspace-index';

function invalidIndexReason(
  error: Exclude<WorkspaceIndexError, { kind: 'path-conflict' }>
): string {
  return error.kind === 'invalid-materialized-path'
    ? `invalid materialized path: ${error.error.kind}`
    : error.reason;
}

function indexFailure(label: string, error: WorkspaceIndexError): never {
  if (error.kind === 'path-conflict') {
    throw new Error(`${label} conflicted while building history: ${JSON.stringify([error])}`);
  }
  throw new Error(`${label} was rejected while building history: ${invalidIndexReason(error)}`);
}

export class WorkspaceSnapshotComparison {
  private readonly states = new Map<ResourceRevisionId, ResourceStateRecord>();

  empty() {
    return emptyWorkspaceIndexes();
  }

  place(
    indexes: WorkspaceIndexes,
    resourceId: ResourceId,
    path: WorkspacePath | null,
    state: ResourceState | undefined,
    label: string
  ) {
    const previous = inspectWorkspaceResourceInIndexes(indexes, resourceId);
    const previousState = previous ? (this.states.get(previous.revisionId) ?? null) : null;
    const nextState = state ? getResourceStateRecord(state) : path ? previousState : null;
    if (path && !nextState) throw new Error('An active snapshot resource needs content.');
    if (previous && previousState?.hash === nextState?.hash && previous.path === path)
      return { indexes, slot: previous };
    const revisionId =
      previous && previousState?.hash === nextState?.hash
        ? previous.revisionId
        : defineResourceRevision({
            resourceId,
            stateHash: nextState?.hash ?? null,
            parentIds: previous ? [previous.revisionId] : [],
            origin: previous ? null : { kind: 'created' },
            tombstone: path === null,
          }).view.id;
    const slot: WorkspaceResourceSlotView = {
      resourceId,
      revisionId,
      path,
      lastPath: path ?? previous?.path ?? null,
      tombstone: path === null,
    };
    const updated = updateWorkspaceResourceIndexes({
      indexes,
      resourceId,
      nextSlot: slot,
      previousState,
      nextState: nextState ?? null,
    });
    if (!updated.ok) indexFailure(label, updated.error);
    if (nextState) this.states.set(revisionId, nextState);
    return { indexes: updated.value.indexes, slot };
  }

  merge(base: WorkspaceIndexes, left: WorkspaceIndexes, right: WorkspaceIndexes) {
    const joined = composeIndexedWorkspaceSlots(base, left, right);
    if (joined.conflicts.length) return joined;
    const result = buildMergedSnapshotIndexes(
      joined.slots,
      (slot) => this.states.get(slot.revisionId) ?? null
    );
    if (result.ok)
      return { slots: listWorkspaceResourcesInIndexes(result.value.indexes), conflicts: [] };
    if (result.error.kind === 'path-conflict') return { slots: [], conflicts: [result.error] };
    throw new Error(`The revision model refused the merge: ${invalidIndexReason(result.error)}`);
  }
}

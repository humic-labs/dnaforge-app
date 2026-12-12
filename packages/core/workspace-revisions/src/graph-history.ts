import type {
  OperationReceiptRecord,
  RecoveryCandidateRecord,
  ResourceRevisionRecord,
  WorkspaceVersionRecord,
} from './graph-records';
import type {
  OperationId,
  RecoveryCandidateId,
  ResourceRevisionId,
  ResourceStateHash,
  WorkspaceVersionId,
} from './identity';
import { PersistentIndex } from './persistent-index';
import type { ResourceStateRecord } from './resource-state';

export interface RevisionHistoryIndexes {
  readonly resourceStates: PersistentIndex<ResourceStateHash, ResourceStateRecord>;
  readonly resourceRevisions: PersistentIndex<ResourceRevisionId, ResourceRevisionRecord>;
  readonly workspaceVersions: PersistentIndex<WorkspaceVersionId, WorkspaceVersionRecord>;
  readonly operationReceipts: PersistentIndex<OperationId, OperationReceiptRecord>;
  readonly recoveryCandidates: PersistentIndex<RecoveryCandidateId, RecoveryCandidateRecord>;
}

export function emptyRevisionHistoryIndexes(): RevisionHistoryIndexes {
  return {
    resourceStates: new PersistentIndex((record) => record.hash),
    resourceRevisions: new PersistentIndex((record) => record.view.id),
    workspaceVersions: new PersistentIndex((record) => record.view.id),
    operationReceipts: new PersistentIndex((record) => record.write.id),
    recoveryCandidates: new PersistentIndex((record) => record.view.id),
  };
}

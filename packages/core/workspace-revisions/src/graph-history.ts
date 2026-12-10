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
    resourceStates: PersistentIndex.empty('resource-states', (record) => record.hash),
    resourceRevisions: PersistentIndex.empty('resource-revisions', (record) => record.view.id),
    workspaceVersions: PersistentIndex.empty('workspace-versions', (record) => record.view.id),
    operationReceipts: PersistentIndex.empty('operation-receipts', (record) => record.write.id),
    recoveryCandidates: PersistentIndex.empty('recovery-candidates', (record) => record.view.id),
  };
}

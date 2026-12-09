import type Database from 'better-sqlite3';

export type WorkspaceSyncEligibilityErrorCode =
  | 'WORKSPACE_NOT_FOUND'
  | 'WORKSPACE_NOT_MANAGED'
  | 'WORKSPACE_ARCHIVED'
  | 'WORKSPACE_TRASHED';

interface WorkspaceSyncEligibilityRow {
  id: number;
  repo_uuid: string | null;
  archived_at: number | null;
  trashed_at: number | null;
}

export interface WorkspaceSyncRow extends WorkspaceSyncEligibilityRow {
  name: string;
  path: string;
}

export function selectEligibleSyncWorkspace<Column extends 'name' | 'path'>(
  db: Database.Database,
  workspaceUuid: string,
  columns: readonly [Column, ...Column[]],
  operation: 'bind sync' | 'be watched for sync' | 'be snapshotted for sync',
  ErrorType: new (code: WorkspaceSyncEligibilityErrorCode, message: string) => Error
): WorkspaceSyncEligibilityRow & Pick<WorkspaceSyncRow, Column> {
  const workspace = db
    .prepare(
      `SELECT id, ${columns.join(', ')}, repo_uuid, archived_at, trashed_at
       FROM workspaces
       WHERE repo_uuid = ?
       LIMIT 1`
    )
    .get(workspaceUuid) as
    | (WorkspaceSyncEligibilityRow & Pick<WorkspaceSyncRow, Column>)
    | undefined;
  if (!workspace) {
    throw new ErrorType(
      'WORKSPACE_NOT_FOUND',
      `Managed workspace not found for repo_uuid ${workspaceUuid}`
    );
  }
  if (!workspace.repo_uuid) {
    const kind = operation === 'bind sync' ? 'a managed workspace' : 'managed';
    throw new ErrorType('WORKSPACE_NOT_MANAGED', `Workspace ${workspaceUuid} is not ${kind}`);
  }
  if (workspace.archived_at !== null) {
    throw new ErrorType(
      'WORKSPACE_ARCHIVED',
      `Workspace ${workspaceUuid} is archived and cannot ${operation}`
    );
  }
  if (workspace.trashed_at !== null) {
    throw new ErrorType(
      'WORKSPACE_TRASHED',
      `Workspace ${workspaceUuid} is trashed and cannot ${operation}`
    );
  }
  return workspace;
}

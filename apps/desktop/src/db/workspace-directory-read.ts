import { platform } from '../platform';
import type { WorkspaceAccess } from '../shared/workspace-access';
import type { WorkspaceRootStatus } from '../shared/workspace-root-recovery';

export interface WorkspaceRow {
  id: number;
  repo_uuid: string | null;
  name: string;
  path: string;
  origin_path: string | null;
  created_at: number;
  last_opened_at: number | null;
  archived_at: number | null;
  trashed_at: number | null;
  access_mode?: WorkspaceAccess;
}

export function readWorkspaceRows() {
  return platform().db.select<WorkspaceRow[]>('SELECT * FROM workspaces');
}

export function readWorkspaceDirectory() {
  let rootStatus: Promise<WorkspaceRootStatus[]> | undefined;
  return {
    rows: readWorkspaceRows(),
    restoring: platform()
      .db.select<{ workspace_id: number; status: string }[]>(
        'SELECT workspace_id, status FROM workspace_sync_restore_locks'
      )
      .then(
        (locks) =>
          new Set(
            locks.filter((lock) => lock.status !== 'completed').map((lock) => lock.workspace_id)
          )
      ),
    rootStatus: (enabled: boolean) =>
      enabled ? (rootStatus ??= platform().workspace.rootStatus()) : [],
  };
}

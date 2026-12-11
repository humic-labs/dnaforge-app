import { platform } from '../platform';
import type { WorkspaceRow } from '../shared/workspace-access';
import type { WorkspaceRootStatus } from '../shared/workspace-root-recovery';

export type { WorkspaceRow } from '../shared/workspace-access';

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

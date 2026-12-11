export type WorkspaceAccess = 'writable' | 'reference';

export const DEFAULT_WORKSPACE_ACCESS: WorkspaceAccess = 'writable';

export interface WorkspaceOwnerDiscovery {
  name?: string;
  recordOpen?: boolean;
}

export function workspaceCanContributeRecentEdits(
  access: WorkspaceAccess | null | undefined
): boolean {
  return access == null || access === 'writable';
}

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

export function workspaceContributesRecentEdits(row: WorkspaceRow): boolean {
  return workspaceCanContributeRecentEdits(row.access_mode) && !row.archived_at && !row.trashed_at;
}

export function normalizeWorkspaceTimestamp(value: number | null | undefined): number | null {
  if (value == null) return null;
  return value >= 1_000_000_000 && value < 10_000_000_000 ? value * 1000 : value;
}

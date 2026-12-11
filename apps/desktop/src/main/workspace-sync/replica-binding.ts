import type Database from 'better-sqlite3';

export interface ReplicaBindingRow {
  workspace_id: number;
  workspace_uuid: string;
  path: string;
  owner_account_id: string;
  remote_workspace_id: string | null;
  enabled: number;
  remote_latest_version_id: string | null;
  remote_latest_version_number: number | null;
  remote_latest_content_sha256: string | null;
  last_acked_local_head_sha: string | null;
  last_downloaded_at: number | null;
  updated_at: number;
}

export function readReplicaBinding(
  db: Database.Database,
  field: 'workspace_uuid' | 'remote_workspace_id',
  value: string | null
): ReplicaBindingRow | undefined {
  return db
    .prepare(
      `SELECT b.workspace_id,
              b.workspace_uuid,
              w.path,
              b.owner_account_id,
              b.remote_workspace_id,
              b.enabled,
              b.remote_latest_version_id,
              b.remote_latest_version_number,
              b.remote_latest_content_sha256,
              b.last_acked_local_head_sha,
              b.last_downloaded_at,
              b.updated_at
       FROM workspace_sync_bindings b
       JOIN workspaces w ON w.id = b.workspace_id
       WHERE b.${field} = ?
       LIMIT 1`
    )
    .get(value) as ReplicaBindingRow | undefined;
}

export function detachReplicaBinding(
  db: Database.Database,
  binding: ReplicaBindingRow,
  nowMs: number,
  expected: { remoteWorkspaceId: string | null; workspaceUuid?: string }
): boolean {
  const result = db
    .prepare(
      `UPDATE workspace_sync_bindings
       SET remote_workspace_id = NULL,
           enabled = 0,
           remote_latest_version_id = NULL,
           remote_latest_version_number = NULL,
           remote_latest_content_sha256 = NULL,
           last_acked_local_head_sha = NULL,
           last_downloaded_at = NULL,
           updated_at = @nowMs
       WHERE workspace_id = @workspace_id
         AND remote_workspace_id IS @remoteWorkspaceId
         AND (@expectedWorkspaceUuid IS NULL OR workspace_uuid = @expectedWorkspaceUuid)
         AND enabled = @enabled
         AND remote_latest_version_id IS @remote_latest_version_id
         AND remote_latest_version_number IS @remote_latest_version_number
         AND remote_latest_content_sha256 IS @remote_latest_content_sha256
         AND last_acked_local_head_sha IS @last_acked_local_head_sha
         AND last_downloaded_at IS @last_downloaded_at`
    )
    .run({
      ...binding,
      nowMs,
      remoteWorkspaceId: expected.remoteWorkspaceId,
      expectedWorkspaceUuid: expected.workspaceUuid ?? null,
    });
  return result.changes === 1;
}

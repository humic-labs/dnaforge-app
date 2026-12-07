import type Database from 'better-sqlite3';
import { enqueueWorkspaceSyncJob } from '../workspace-sync-queue';

export interface BoundWorkspaceSeed {
  workspaceId?: number;
  workspaceUuid?: string;
  name?: string;
  workspacePath?: string;
  accountId?: string;
  remoteWorkspaceId: string | null;
  remoteLatestVersionId?: string | null;
  remoteLatestVersionNumber?: number | null;
  remoteLatestContentSha256?: string | null;
  lastAckedLocalHeadSha?: string | null;
}

export function seedBoundWorkspace(db: Database.Database, input: BoundWorkspaceSeed): void {
  const { workspaceId = 1, workspaceUuid = 'workspace-a' } = input;
  db.prepare(
    `INSERT INTO workspaces (id, name, path, repo_uuid, created_at, last_opened_at)
     VALUES (?, ?, ?, ?, 1, 1)`
  ).run(
    workspaceId,
    input.name ?? 'Project A',
    input.workspacePath ?? `/managed/${workspaceUuid}/repo`,
    workspaceUuid
  );
  db.prepare(
    `INSERT INTO workspace_sync_bindings (
      workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
      remote_latest_version_id, remote_latest_version_number, remote_latest_content_sha256,
      last_acked_local_head_sha, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 1, 1)`
  ).run(
    workspaceId,
    workspaceUuid,
    input.accountId ?? 'account-a',
    input.remoteWorkspaceId,
    input.remoteLatestVersionId ?? null,
    input.remoteLatestVersionNumber ?? null,
    input.remoteLatestContentSha256 ?? null,
    input.lastAckedLocalHeadSha ?? null
  );
}

export function enqueueWorkspaceAUpload(
  db: Database.Database,
  input: {
    id: string;
    nowMs: number;
    localHeadSha?: string;
    baseRemoteVersionId?: string;
    bundleContentSha256?: string;
  }
) {
  const { id, nowMs, localHeadSha = 'head-a', baseRemoteVersionId, bundleContentSha256 } = input;
  const key =
    baseRemoteVersionId === undefined
      ? `upload:workspace-a:${localHeadSha}`
      : `upload:workspace-a:${baseRemoteVersionId}:${localHeadSha}`;
  return enqueueWorkspaceSyncJob(db, {
    id,
    workspaceId: 1,
    operation: 'upload',
    idempotencyKey: key,
    ...(baseRemoteVersionId === undefined ? {} : { baseRemoteVersionId }),
    localHeadSha,
    ...(bundleContentSha256 === undefined ? {} : { bundleContentSha256 }),
    nowMs,
  });
}

export function queueRow(db: Database.Database, id: string): Record<string, unknown> {
  return db.prepare(`SELECT * FROM workspace_sync_queue WHERE id = ?`).get(id) as Record<
    string,
    unknown
  >;
}

export function queueCount(db: Database.Database): number {
  return (
    db.prepare(`SELECT COUNT(*) AS count FROM workspace_sync_queue`).get() as { count: number }
  ).count;
}

export function bindingState(db: Database.Database): Record<string, unknown> {
  return db.prepare(`SELECT * FROM workspace_sync_bindings WHERE workspace_id = 1`).get() as Record<
    string,
    unknown
  >;
}

export function seedSyncDevice(db: Database.Database): void {
  db.prepare(
    `INSERT INTO workspace_sync_device (id, device_id, created_at, updated_at)
     VALUES (1, 'device-a', 1, 1)`
  ).run();
}

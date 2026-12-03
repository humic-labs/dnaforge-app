import type Database from 'better-sqlite3';
import { scientificWorkTables } from '../scientific-object-schema';
import { readWorkspaceSyncRendererDeliveryStatus } from '../workspace-sync-renderer-refresh-pending';
import { acceptWorkspaceSyncRestoreTelemetry } from '../workspace-sync-restore-telemetry';

interface WorkspaceIdentityRow {
  id: number;
  name: string;
  path: string;
  repo_uuid: string | null;
  origin_path: string | null;
}

export const REPLACEMENT_ARCHIVED_PROJECTION_TABLES = new Set([
  'workspace_sync_renderer_deliveries',
  'workspace_sync_merge_conflicts',
  'indexed_files',
  'graph_nodes',
  'graph_edges',
  'primers',
  'catalog_entities',
  'catalog_entity_files',
  'catalog_workspace_placements',
]);

export const REPLACEMENT_PRIVATE_AUTHORITY_TABLES = new Set([
  ...scientificWorkTables,
  'scientific_workspace_identities',
  'native_catalog_publication_outbox',
  'scientific_revision_records',
  'scientific_revision_refs',
  'scientific_revision_blobs',
  'scientific_materialization_jobs',
]);

export const REPLACEMENT_ACTIVE_IDENTITY_TABLES = new Set([
  'lims_schema',
  'lims_schema_revision',
  'lims_entity',
  'lims_link',
  'lims_audit',
  'workspace_sync_bindings',
  'workspace_sync_queue',
  'workspace_sync_versions',
  'workspace_sync_restore_locks',
  'workspace_sync_merge_conflicts',
]);

export function assertReplacementPrivateAuthorityEmpty(
  db: Database.Database,
  workspaceId: number
): void {
  if (readWorkspaceSyncRendererDeliveryStatus(db, workspaceId).pendingCount > 0) {
    throw new Error(
      'Cannot replace this local workspace while its committed screen delivery needs recovery.'
    );
  }
  for (const table of REPLACEMENT_PRIVATE_AUTHORITY_TABLES) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
      continue;
    if (db.prepare(`SELECT 1 FROM ${table} WHERE workspace_id = ? LIMIT 1`).get(workspaceId)) {
      throw new Error(
        table.startsWith('scientific_')
          ? 'Cannot replace this local workspace: preserve its accepted scientific history and delivery receipts in the original project.'
          : 'Cannot replace this local workspace: preserve its pending publication in the original workspace first.'
      );
    }
  }
}

export function createWorkspaceRestoreShell(
  db: Database.Database,
  input: {
    workspaceUuid: string;
    displayName: string;
    repoPath: string;
    lockId: string;
    sourceRemoteVersionId: string;
    remoteWorkspaceId: string;
    ownerAccountId: string;
    ownerOrgId: string | null;
    nowMs: number;
    restoreLockTtlMs: number;
  }
): number {
  return db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO workspaces (
           name, path, repo_uuid, origin_path, created_at, last_opened_at, archived_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        input.displayName,
        input.repoPath,
        input.workspaceUuid,
        input.nowMs,
        input.nowMs,
        input.nowMs
      );
    const workspaceId = Number(info.lastInsertRowid);
    db.prepare(
      `INSERT INTO workspace_sync_restore_locks (
        workspace_id, lock_id, source_remote_version_id,
        remote_workspace_id, owner_account_id, owner_org_id, status,
        started_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'restoring', ?, ?)`
    ).run(
      workspaceId,
      input.lockId,
      input.sourceRemoteVersionId,
      input.remoteWorkspaceId,
      input.ownerAccountId,
      input.ownerOrgId,
      input.nowMs,
      input.nowMs + input.restoreLockTtlMs
    );
    acceptWorkspaceSyncRestoreTelemetry(db, input.lockId);
    return workspaceId;
  })();
}

export function transferReplacementWorkspaceIdentity(
  db: Database.Database,
  input: {
    sourceWorkspaceId: number;
    restoreWorkspaceId: number;
    restoreLockId: string;
    nowMs: number;
  }
): void {
  if (input.sourceWorkspaceId === input.restoreWorkspaceId) {
    throw new Error('Replacement staging workspace must be distinct from its source workspace.');
  }
  const selectWorkspace = db.prepare(
    `SELECT id, name, path, repo_uuid, origin_path
     FROM workspaces
     WHERE id = ?`
  );
  const source = selectWorkspace.get(input.sourceWorkspaceId) as WorkspaceIdentityRow | undefined;
  const staged = selectWorkspace.get(input.restoreWorkspaceId) as WorkspaceIdentityRow | undefined;
  if (!source?.repo_uuid || !staged?.repo_uuid) {
    throw new Error('Replacement workspace identity changed before cutover.');
  }

  const previousSourceLock = db
    .prepare(`SELECT status FROM workspace_sync_restore_locks WHERE workspace_id = ?`)
    .get(source.id) as { status: string } | undefined;
  if (
    previousSourceLock &&
    previousSourceLock.status !== 'completed' &&
    previousSourceLock.status !== 'canceled'
  ) {
    throw new Error('The source workspace already has an active restore intent.');
  }
  if (previousSourceLock) {
    db.prepare(`DELETE FROM workspace_sync_restore_locks WHERE workspace_id = ?`).run(source.id);
  }

  archiveReplacementSourceProjections(db, source.id, staged.id);

  const temporaryStagedPath = `${staged.path}.identity-swap-${input.restoreLockId}`;
  const stagedReleased = db
    .prepare(
      `UPDATE workspaces
       SET path = ?, repo_uuid = NULL
       WHERE id = ? AND path = ? AND repo_uuid = ?`
    )
    .run(temporaryStagedPath, staged.id, staged.path, staged.repo_uuid).changes;
  if (stagedReleased !== 1) {
    throw new Error('Replacement staging workspace changed before cutover.');
  }

  const sourceActivated = db
    .prepare(
      `UPDATE workspaces
       SET name = ?, path = ?, repo_uuid = ?, origin_path = NULL,
           last_opened_at = ?, archived_at = NULL, trashed_at = NULL
       WHERE id = ? AND path = ? AND repo_uuid = ?`
    )
    .run(
      staged.name,
      staged.path,
      staged.repo_uuid,
      input.nowMs,
      source.id,
      source.path,
      source.repo_uuid
    ).changes;
  if (sourceActivated !== 1) {
    throw new Error('Source workspace changed before replacement cutover.');
  }

  const sourceArchived = db
    .prepare(
      `UPDATE workspaces
       SET name = ?, path = ?, repo_uuid = ?, origin_path = ?,
           last_opened_at = ?, archived_at = ?, trashed_at = NULL
       WHERE id = ? AND path = ? AND repo_uuid IS NULL`
    )
    .run(
      source.name,
      source.path,
      source.repo_uuid,
      source.origin_path,
      input.nowMs,
      input.nowMs,
      staged.id,
      temporaryStagedPath
    ).changes;
  if (sourceArchived !== 1) {
    throw new Error('Replacement staging workspace could not archive the prior local copy.');
  }

  const lockTransferred = db
    .prepare(
      `UPDATE workspace_sync_restore_locks
       SET workspace_id = ?
       WHERE workspace_id = ? AND lock_id = ? AND status = 'restoring'`
    )
    .run(source.id, staged.id, input.restoreLockId).changes;
  if (lockTransferred !== 1) {
    throw new Error('Replacement restore intent changed before cutover.');
  }
}

export function archiveReplacementSourceProjections(
  db: Database.Database,
  sourceWorkspaceId: number,
  archivedWorkspaceId: number
): void {
  assertReplacementPrivateAuthorityEmpty(db, sourceWorkspaceId);
  const workspaceReferenceTables = (
    db
      .prepare(
        `SELECT name
         FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         ORDER BY name`
      )
      .all() as Array<{ name: string }>
  ).filter(({ name }) => {
    if (!/^[A-Za-z0-9_]+$/.test(name)) {
      throw new Error('Database contains an unsafe table name.');
    }
    const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${name})`).all() as Array<{
      table: string;
      from: string;
    }>;
    return foreignKeys.some(
      (foreignKey) => foreignKey.table === 'workspaces' && foreignKey.from === 'workspace_id'
    );
  });

  for (const { name } of workspaceReferenceTables) {
    if (
      !REPLACEMENT_ARCHIVED_PROJECTION_TABLES.has(name) &&
      !REPLACEMENT_ACTIVE_IDENTITY_TABLES.has(name) &&
      !REPLACEMENT_PRIVATE_AUTHORITY_TABLES.has(name)
    ) {
      throw new Error(`Replacement cutover has no workspace identity policy for table ${name}.`);
    }
  }

  for (const table of REPLACEMENT_ARCHIVED_PROJECTION_TABLES) {
    if (!workspaceReferenceTables.some(({ name }) => name === table)) continue;
    db.prepare(`UPDATE ${table} SET workspace_id = ? WHERE workspace_id = ?`).run(
      archivedWorkspaceId,
      sourceWorkspaceId
    );
  }
}

import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { MANAGED_WORKSPACE_MARKER } from '../workspace-git/import';
import type {
  DesktopSyncMaterializableVersion,
  DesktopSyncWorkspaceSummaryResponse,
} from '../workspace-sync-project-types';
import {
  acceptWorkspaceSyncRestoreTelemetry,
  settleWorkspaceSyncRestoreTelemetry,
} from '../workspace-sync-restore-telemetry';
import { isRecord } from './http-client';
import { isNodeError, type ReplicaDurabilityBarrier } from './replica-fs';
import { createWorkspaceRestoreShell } from './replacement-migration';

export const DEFAULT_RESTORE_LOCK_TTL_MS = 10 * 60_000;

export class UnusableReusableRestorePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnusableReusableRestorePathError';
  }
}

export interface ExistingBindingRow {
  workspace_uuid: string;
  workspace_id: number;
  path: string;
  remote_workspace_id: string;
  enabled: number;
  remote_latest_version_id: string | null;
  remote_latest_version_number: number | null;
  remote_latest_content_sha256: string | null;
  last_acked_local_head_sha: string | null;
  last_downloaded_at: number | null;
}

export interface WorkspaceCollisionRow {
  id: number;
  repo_uuid: string | null;
}

export interface ReusableRestoreIntentRow {
  workspace_id: number;
  workspace_uuid: string;
  workspace_path: string;
  lock_id: string;
  source_remote_version_id: string | null;
  remote_workspace_id: string;
  owner_account_id: string;
  owner_org_id: string | null;
  status: 'failed';
}

export interface FreshRestoreIntent {
  reusable: false;
  workspaceUuid: string;
  workspaceId: number;
  workspacePath: string;
  lockId: string;
}

export interface RestartedRestoreIntent {
  reusable: true;
  workspaceUuid: string;
  workspaceId: number;
  workspacePath: string;
  lockId: string;
}

export type WorkspaceRestoreIntent = FreshRestoreIntent | RestartedRestoreIntent;

export interface RestoreIntentCreationInput {
  managedRootDir: string;
  remote: DesktopSyncWorkspaceSummaryResponse;
  latest: DesktopSyncMaterializableVersion;
  ownerAccountId: string;
  nowMs: number;
  createWorkspaceUuid?: () => string;
  createRestoreLockId?: () => string;
  restoreLockTtlMs?: number;
}

interface CompletedRestoreLockRow {
  lock_id: string;
}

export function ownerOrgId(remote: DesktopSyncWorkspaceSummaryResponse): string | null {
  return remote.owner.kind === 'org' ? remote.owner.orgId : null;
}

export function selectWorkspaceByUuid(
  db: Database.Database,
  workspaceUuid: string
): WorkspaceCollisionRow | null {
  const row = db
    .prepare(`SELECT id, repo_uuid FROM workspaces WHERE repo_uuid = ? LIMIT 1`)
    .get(workspaceUuid) as WorkspaceCollisionRow | undefined;
  return row ?? null;
}

export function parseLocalWorkspaceId(value: string): string {
  const trimmed = value.trim();
  const windowsBaseName = trimmed.split('.', 1)[0];
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.endsWith('.') ||
    /^(?:CON|PRN|AUX|NUL|CLOCK\$|COM[1-9]|LPT[1-9])$/i.test(windowsBaseName) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(trimmed)
  ) {
    throw new Error('Remote project returned an invalid local workspace id.');
  }
  return trimmed;
}

export function validateRestoreLockId(value: string): string {
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(trimmed)) {
    throw new Error('Workspace restore lock id is invalid.');
  }
  return trimmed;
}

export function chooseWorkspaceUuid(
  db: Database.Database,
  remote: DesktopSyncWorkspaceSummaryResponse,
  createWorkspaceUuid: (() => string) | undefined
): string {
  const preferred = parseLocalWorkspaceId(remote.clientWorkspaceId);
  if (!selectWorkspaceByUuid(db, preferred)) return preferred;

  const generated = createWorkspaceUuid?.() ?? randomUUID();
  const parsed = parseLocalWorkspaceId(generated);
  if (selectWorkspaceByUuid(db, parsed)) {
    throw new Error('Generated local workspace id already exists.');
  }
  return parsed;
}

export function reconcileInterruptedWorkspaceRestores(
  db: Database.Database,
  now: number = Date.now()
): number {
  const rows = db
    .prepare(
      `SELECT rl.workspace_id, rl.lock_id, rl.started_at, rl.status, w.archived_at
       FROM workspace_sync_restore_locks rl
       JOIN workspaces w ON w.id = rl.workspace_id
       LEFT JOIN workspace_sync_bindings b ON b.workspace_id = rl.workspace_id
       WHERE b.workspace_id IS NULL
         AND rl.status <> 'completed'`
    )
    .all() as Array<{
    workspace_id: number;
    lock_id: string;
    started_at: number;
    status: 'restoring' | 'failed' | 'canceled';
    archived_at: number | null;
  }>;
  return db.transaction(() => {
    const failInterrupted = db.prepare(
      `UPDATE workspace_sync_restore_locks
       SET status = 'failed',
           completed_at = @completedAt,
           error_message = 'Interrupted restore was quarantined for an idempotent retry.'
       WHERE workspace_id = @workspaceId
         AND status = 'restoring'`
    );
    const archiveShell = db.prepare(
      `UPDATE workspaces
       SET archived_at = COALESCE(archived_at, @archivedAt)
       WHERE id = @workspaceId`
    );
    let reconciled = 0;
    for (const row of rows) {
      const completedAt = Math.max(now, row.started_at);
      if (row.status === 'restoring') {
        failInterrupted.run({ workspaceId: row.workspace_id, completedAt });
        settleWorkspaceSyncRestoreTelemetry(db, row.lock_id);
      }
      if (row.archived_at === null) {
        archiveShell.run({ workspaceId: row.workspace_id, archivedAt: completedAt });
      }
      if (row.status === 'restoring' || row.archived_at === null) reconciled += 1;
    }
    return reconciled;
  })();
}

export function selectReusableRestoreIntent(
  db: Database.Database,
  remote: DesktopSyncWorkspaceSummaryResponse,
  ownerAccountId: string
): ReusableRestoreIntentRow | null {
  const row = db
    .prepare(
      `SELECT rl.workspace_id,
              w.repo_uuid AS workspace_uuid,
              w.path AS workspace_path,
              rl.lock_id,
              rl.source_remote_version_id,
              rl.remote_workspace_id,
              rl.owner_account_id,
              rl.owner_org_id,
              rl.status
       FROM workspace_sync_restore_locks rl
       JOIN workspaces w ON w.id = rl.workspace_id
       LEFT JOIN workspace_sync_bindings b ON b.workspace_id = rl.workspace_id
       WHERE b.workspace_id IS NULL
         AND rl.status = 'failed'
         AND rl.remote_workspace_id = @remoteWorkspaceId
         AND (
           (@ownerOrgId IS NULL AND rl.owner_org_id IS NULL AND rl.owner_account_id = @ownerAccountId)
           OR (@ownerOrgId IS NOT NULL AND rl.owner_org_id = @ownerOrgId)
         )
       ORDER BY rl.started_at DESC
       LIMIT 1`
    )
    .get({
      remoteWorkspaceId: remote.workspaceId,
      ownerAccountId,
      ownerOrgId: ownerOrgId(remote),
    }) as ReusableRestoreIntentRow | undefined;
  return row ?? null;
}

export function selectActiveRestoreIntent(
  db: Database.Database,
  remote: DesktopSyncWorkspaceSummaryResponse,
  ownerAccountId: string
): boolean {
  const row = db
    .prepare(
      `SELECT 1
       FROM workspace_sync_restore_locks rl
       JOIN workspaces w ON w.id = rl.workspace_id
       LEFT JOIN workspace_sync_bindings b ON b.workspace_id = rl.workspace_id
       WHERE b.workspace_id IS NULL
         AND rl.status = 'restoring'
         AND rl.remote_workspace_id = @remoteWorkspaceId
         AND (
           (@ownerOrgId IS NULL AND rl.owner_org_id IS NULL AND rl.owner_account_id = @ownerAccountId)
           OR (@ownerOrgId IS NOT NULL AND rl.owner_org_id = @ownerOrgId)
         )
       LIMIT 1`
    )
    .get({
      remoteWorkspaceId: remote.workspaceId,
      ownerAccountId,
      ownerOrgId: ownerOrgId(remote),
    });
  return row !== undefined;
}

export function restartWorkspaceRestoreIntent(
  db: Database.Database,
  input: ReusableRestoreIntentRow & {
    actorAccountId: string;
    sourceRemoteVersionId: string;
    displayName: string;
    nowMs: number;
    restoreLockTtlMs: number;
  }
): void {
  db.transaction(() => {
    const restarted = db
      .prepare(
        `UPDATE workspace_sync_restore_locks
       SET source_remote_version_id = ?,
           owner_account_id = ?,
           status = 'restoring',
           started_at = ?,
           expires_at = ?,
           completed_at = NULL,
           error_message = NULL
       WHERE workspace_id = ?
         AND lock_id = ?
         AND status = 'failed'
         AND remote_workspace_id = ?
         AND owner_account_id = ?
         AND owner_org_id IS ?`
      )
      .run(
        input.sourceRemoteVersionId,
        input.actorAccountId,
        input.nowMs,
        input.nowMs + input.restoreLockTtlMs,
        input.workspace_id,
        input.lock_id,
        input.remote_workspace_id,
        input.owner_account_id,
        input.owner_org_id
      ).changes;
    if (restarted !== 1) {
      throw new Error('Workspace restore intent changed before it could restart.');
    }
    db.prepare(
      `UPDATE workspaces
       SET name = ?, last_opened_at = ?
       WHERE id = ?`
    ).run(input.displayName, input.nowMs, input.workspace_id);
    acceptWorkspaceSyncRestoreTelemetry(db, input.lock_id);
  })();
}

export function createFreshRestoreIntent(
  db: Database.Database,
  input: RestoreIntentCreationInput
): FreshRestoreIntent {
  const workspaceUuid = chooseWorkspaceUuid(db, input.remote, input.createWorkspaceUuid);
  const workspacePath = join(input.managedRootDir, workspaceUuid);
  const lockId = validateRestoreLockId(input.createRestoreLockId?.() ?? randomUUID());
  const workspaceId = createWorkspaceRestoreShell(db, {
    workspaceUuid,
    displayName: input.remote.displayName,
    repoPath: join(workspacePath, 'repo'),
    lockId,
    sourceRemoteVersionId: input.latest.version.id,
    remoteWorkspaceId: input.remote.workspaceId,
    ownerAccountId: input.ownerAccountId,
    ownerOrgId: ownerOrgId(input.remote),
    nowMs: input.nowMs,
    restoreLockTtlMs: input.restoreLockTtlMs ?? DEFAULT_RESTORE_LOCK_TTL_MS,
  });
  return { reusable: false, workspaceUuid, workspaceId, workspacePath, lockId };
}

export function replaceUnusableRestoreIntent(
  db: Database.Database,
  input: RestoreIntentCreationInput & {
    priorIntent: RestartedRestoreIntent;
    failureMessage: string;
  }
): FreshRestoreIntent {
  return db.transaction(() => {
    const canceled = db
      .prepare(
        `UPDATE workspace_sync_restore_locks
         SET status = 'canceled',
             completed_at = ?,
             error_message = ?
         WHERE workspace_id = ?
           AND lock_id = ?
           AND status = 'restoring'`
      )
      .run(
        input.nowMs,
        `Unusable restore path was retired: ${input.failureMessage}`,
        input.priorIntent.workspaceId,
        input.priorIntent.lockId
      ).changes;
    if (canceled !== 1) {
      throw new Error('Workspace restore intent changed before its unusable path was retired.');
    }
    settleWorkspaceSyncRestoreTelemetry(db, input.priorIntent.lockId);
    const archived = db
      .prepare(
        `UPDATE workspaces
         SET archived_at = COALESCE(archived_at, ?),
             last_opened_at = ?
         WHERE id = ?`
      )
      .run(input.nowMs, input.nowMs, input.priorIntent.workspaceId).changes;
    if (archived !== 1) {
      throw new Error('Unusable workspace restore shell could not be archived.');
    }
    return createFreshRestoreIntent(db, input);
  })();
}

export async function reusableRestorePathIsOwned(input: {
  workspacePath: string;
  workspaceUuid: string;
  remoteWorkspaceId: string;
}): Promise<boolean> {
  const entries = await readdir(input.workspacePath, { withFileTypes: true });
  if (entries.length === 0) return true;
  if (entries.length === 1 && entries[0]?.name === 'repo' && entries[0].isDirectory()) {
    const repoEntries = await readdir(join(input.workspacePath, 'repo'));
    if (repoEntries.length === 0) return true;
  }
  try {
    const marker = JSON.parse(
      await readFile(join(input.workspacePath, 'repo', MANAGED_WORKSPACE_MARKER), 'utf8')
    ) as unknown;
    return (
      isRecord(marker) &&
      marker.workspaceUuid === input.workspaceUuid &&
      marker.restoredFromRemoteWorkspaceId === input.remoteWorkspaceId
    );
  } catch {
    return false;
  }
}

export async function quarantineReusableRestorePath(input: {
  workspacePath: string;
  managedRootRealPath: string;
  workspaceUuid: string;
  remoteWorkspaceId: string;
  lockId: string;
}): Promise<string | null> {
  const workspaceParentRealPath = await realpath(dirname(input.workspacePath));
  if (
    workspaceParentRealPath !== input.managedRootRealPath ||
    basename(input.workspacePath) !== input.workspaceUuid
  ) {
    throw new UnusableReusableRestorePathError(
      'Interrupted restore path does not match its managed workspace identity.'
    );
  }
  const recoveryPath = `${input.workspacePath}.restore-recovery-${input.lockId}`;
  const recoveryStat = await lstat(recoveryPath).catch((error: unknown) => {
    if (isNodeError(error) && error.code === 'ENOENT') return null;
    throw error;
  });
  if (recoveryStat) {
    if (recoveryStat.isSymbolicLink() || !recoveryStat.isDirectory()) {
      throw new UnusableReusableRestorePathError(
        'Interrupted restore recovery path is not a managed directory.'
      );
    }
    if (
      !(await reusableRestorePathIsOwned({
        ...input,
        workspacePath: recoveryPath,
      }))
    ) {
      throw new UnusableReusableRestorePathError(
        'Interrupted restore recovery lacks matching managed ownership evidence.'
      );
    }
  }

  let stat;
  try {
    stat = await lstat(input.workspacePath);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return recoveryStat ? recoveryPath : null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new UnusableReusableRestorePathError(
      'Interrupted restore path is not a managed directory.'
    );
  }
  if (!(await reusableRestorePathIsOwned(input))) {
    throw new UnusableReusableRestorePathError(
      'Interrupted restore path lacks matching managed ownership evidence.'
    );
  }
  if (recoveryStat) {
    await rm(input.workspacePath, { recursive: true, force: false });
  } else {
    await rename(input.workspacePath, recoveryPath);
  }
  return recoveryPath;
}

export async function cleanupCompletedRestoreRecovery(
  db: Database.Database,
  input: {
    binding: ExistingBindingRow;
    managedRootDir: string;
    remoteWorkspaceId: string;
    durability: ReplicaDurabilityBarrier;
  }
): Promise<void> {
  const completedLock = db
    .prepare(
      `SELECT lock_id
       FROM workspace_sync_restore_locks
       WHERE workspace_id = ? AND status = 'completed'`
    )
    .get(input.binding.workspace_id) as CompletedRestoreLockRow | undefined;
  if (!completedLock) return;

  const lockId = validateRestoreLockId(completedLock.lock_id);
  const managedRootRealPath = await realpath(input.managedRootDir);
  const workspacePath = dirname(input.binding.path);
  const workspaceParentRealPath = await realpath(dirname(workspacePath));
  if (
    workspaceParentRealPath !== managedRootRealPath ||
    basename(workspacePath) !== input.binding.workspace_uuid
  ) {
    throw new Error('Completed restore path does not match its managed workspace identity.');
  }

  const recoveryPath = `${workspacePath}.restore-recovery-${lockId}`;
  const recoveryStat = await lstat(recoveryPath).catch((error: unknown) => {
    if (isNodeError(error) && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!recoveryStat) return;
  if (recoveryStat.isSymbolicLink() || !recoveryStat.isDirectory()) {
    throw new Error('Completed restore recovery path is not a managed directory.');
  }
  if (
    !(await reusableRestorePathIsOwned({
      workspacePath: recoveryPath,
      workspaceUuid: input.binding.workspace_uuid,
      remoteWorkspaceId: input.remoteWorkspaceId,
    }))
  ) {
    throw new Error('Completed restore recovery lacks matching managed ownership evidence.');
  }
  await rm(recoveryPath, { recursive: true, force: false });
  await input.durability.flushDirectory(managedRootRealPath);
}

export async function cleanupCompletedRestoreRecoveryBestEffort(
  db: Database.Database,
  input: {
    binding: ExistingBindingRow;
    managedRootDir: string;
    remoteWorkspaceId: string;
    durability: ReplicaDurabilityBarrier;
  }
): Promise<void> {
  try {
    await cleanupCompletedRestoreRecovery(db, input);
  } catch (error) {
    console.warn(
      '[workspace-sync] Could not remove a completed restore recovery copy:',
      error instanceof Error ? error.message : String(error)
    );
  }
}

export function markRestoreLockFailed(
  db: Database.Database,
  input: { workspaceId: number; lockId: string; nowMs: number; errorMessage: string }
): void {
  db.transaction(() => {
    db.prepare(
      `UPDATE workspace_sync_restore_locks
     SET status = 'failed',
         completed_at = ?,
         error_message = ?
     WHERE workspace_id = ?
       AND lock_id = ?
       AND status = 'restoring'`
    ).run(input.nowMs, input.errorMessage, input.workspaceId, input.lockId);
    settleWorkspaceSyncRestoreTelemetry(db, input.lockId);
  })();
}

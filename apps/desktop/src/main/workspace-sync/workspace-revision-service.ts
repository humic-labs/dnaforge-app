import type Database from 'better-sqlite3';
import type {
  WorkspaceSyncCopyShareLinkResult,
  WorkspaceSyncHistoryOptions,
  WorkspaceSyncOpenProjectResult,
  WorkspaceSyncProjectSummary,
  WorkspaceSyncVersionHistory,
} from '../../shared/workspace-sync-ipc';
import type { DesktopSyncClient } from '../desktop-sync-client';
import { hasScientificCloudHistoryBinding } from '../scientific-cloud-admission';
import { resolveHeadCommit } from '../workspace-git';
import { acquireWorkspaceSyncDatabaseFence } from '../workspace-sync-database-fence';
import { listWorkspaceSyncHistory } from '../workspace-sync-history';
import {
  acquireWorkspaceSyncMutationLease,
  acquireWorkspaceSyncReplicaApplyLease,
} from '../workspace-sync-mutation-lease';
import {
  applyLatestToExistingManagedRepo,
  listWorkspaceSyncProjects,
  openWorkspaceSyncProject,
  type OpenWorkspaceSyncProjectInput,
  type WorkspaceSyncProjectsClient,
} from '../workspace-sync-projects';
import {
  rehydrateWorkspaceSyncState,
  type RehydrateWorkspaceSyncStateResult,
} from '../workspace-sync-restore';
import {
  copyWorkspaceSyncShareLink,
  type CopyWorkspaceSyncShareLinkInput,
} from '../workspace-sync-share';

export type WorkspaceRevisionAuthorityKind =
  | 'workspace-git'
  | 'scientific-objects'
  | 'share-bundle';

export interface WorkspaceRevisionBindingSnapshot {
  remoteWorkspaceId: string;
  remoteLatestVersionId: string | null;
  remoteLatestVersionNumber: number | null;
  remoteLatestContentSha256: string | null;
  lastAckedLocalHeadSha: string | null;
}

export interface WorkspaceRevisionAuthoritySummary {
  workspaceId: number;
  workspaceRoot: string | null;
  authorities: readonly WorkspaceRevisionAuthorityKind[];
  activeBinding: WorkspaceRevisionBindingSnapshot | null;
  hasScientificHistory: boolean;
  localHeadSha: string | null;
}

export interface WorkspaceRevisionLockScope {
  db: Database.Database;
  workspaceRoot: string;
  mode: 'mutation' | 'replica-apply';
}

export type ApplyLatestWorkspaceRevisionInput = Parameters<
  typeof applyLatestToExistingManagedRepo
>[1];

export type RehydrateWorkspaceProjectionInput = Parameters<typeof rehydrateWorkspaceSyncState>[1];

export interface WorkspaceRevisionService {
  listRemoteProjects(
    client?: WorkspaceSyncProjectsClient
  ): Promise<WorkspaceSyncProjectSummary[]>;
  openRemoteProject(
    db: Database.Database,
    input: OpenWorkspaceSyncProjectInput
  ): Promise<WorkspaceSyncOpenProjectResult>;
  applyLatestRevision(
    db: Database.Database,
    input: ApplyLatestWorkspaceRevisionInput
  ): Promise<void>;
  listVersionHistory(
    remoteWorkspaceId: string,
    options?: WorkspaceSyncHistoryOptions,
    client?: Pick<DesktopSyncClient, 'requestJson'>
  ): Promise<WorkspaceSyncVersionHistory>;
  createPinnedShare(
    db: Database.Database,
    input: CopyWorkspaceSyncShareLinkInput
  ): Promise<WorkspaceSyncCopyShareLinkResult>;
  rehydrateProjectionState(
    db: Database.Database,
    input: RehydrateWorkspaceProjectionInput
  ): RehydrateWorkspaceSyncStateResult;
  inspectWorkspaceRevisionAuthority(
    db: Database.Database,
    workspaceId: number
  ): Promise<WorkspaceRevisionAuthoritySummary>;
  withDatabaseFence<T>(db: Database.Database, operation: () => T | Promise<T>): Promise<T>;
  withSerializedRevisionOperation<T>(
    scope: WorkspaceRevisionLockScope,
    operation: () => T | Promise<T>
  ): Promise<T>;
}

export async function withWorkspaceRevisionDatabaseFence<T>(
  db: Database.Database,
  operation: () => T | Promise<T>
): Promise<T> {
  const releaseFence = await acquireWorkspaceSyncDatabaseFence(db);
  try {
    return await operation();
  } finally {
    releaseFence();
  }
}

export async function withSerializedWorkspaceRevisionOperation<T>(
  scope: WorkspaceRevisionLockScope,
  operation: () => T | Promise<T>
): Promise<T> {
  const releaseLease =
    scope.mode === 'replica-apply'
      ? await acquireWorkspaceSyncReplicaApplyLease(scope.workspaceRoot)
      : await acquireWorkspaceSyncMutationLease(scope.workspaceRoot);
  try {
    return await withWorkspaceRevisionDatabaseFence(scope.db, operation);
  } finally {
    releaseLease();
  }
}

export async function inspectWorkspaceRevisionAuthority(
  db: Database.Database,
  workspaceId: number,
  resolveGitHead: (repoPath: string) => Promise<string | null> = resolveHeadCommit
): Promise<WorkspaceRevisionAuthoritySummary> {
  const workspace = db
    .prepare('SELECT id, path FROM workspaces WHERE id = ?')
    .get(workspaceId) as { id: number; path: string } | undefined;
  const binding = db
    .prepare(
      `SELECT remote_workspace_id,
              remote_latest_version_id,
              remote_latest_version_number,
              remote_latest_content_sha256,
              last_acked_local_head_sha
       FROM workspace_sync_bindings
       WHERE workspace_id = ?
       LIMIT 1`
    )
    .get(workspaceId) as
    | {
        remote_workspace_id: string;
        remote_latest_version_id: string | null;
        remote_latest_version_number: number | null;
        remote_latest_content_sha256: string | null;
        last_acked_local_head_sha: string | null;
      }
    | undefined;

  const hasScientificHistory = hasScientificCloudHistoryBinding(db, workspaceId);
  let localHeadSha: string | null = null;
  if (workspace?.path) {
    try {
      localHeadSha = await resolveGitHead(workspace.path);
    } catch {
      localHeadSha = null;
    }
  }

  const authorities: WorkspaceRevisionAuthorityKind[] = [];
  if (localHeadSha) authorities.push('workspace-git');
  if (hasScientificHistory) authorities.push('scientific-objects');
  if (binding) authorities.push('share-bundle');

  return {
    workspaceId,
    workspaceRoot: workspace?.path ?? null,
    authorities,
    activeBinding: binding
      ? {
          remoteWorkspaceId: binding.remote_workspace_id,
          remoteLatestVersionId: binding.remote_latest_version_id,
          remoteLatestVersionNumber: binding.remote_latest_version_number,
          remoteLatestContentSha256: binding.remote_latest_content_sha256,
          lastAckedLocalHeadSha: binding.last_acked_local_head_sha,
        }
      : null,
    hasScientificHistory,
    localHeadSha,
  };
}

export function createWorkspaceRevisionService(
  overrides: {
    resolveGitHead?: (repoPath: string) => Promise<string | null>;
  } = {}
): WorkspaceRevisionService {
  return {
    listRemoteProjects: (client) => listWorkspaceSyncProjects(client),
    openRemoteProject: (db, input) => openWorkspaceSyncProject(db, input),
    applyLatestRevision: (db, input) => applyLatestToExistingManagedRepo(db, input),
    listVersionHistory: (remoteWorkspaceId, options, client) =>
      listWorkspaceSyncHistory(remoteWorkspaceId, options, client),
    createPinnedShare: (db, input) => copyWorkspaceSyncShareLink(db, input),
    rehydrateProjectionState: (db, input) => rehydrateWorkspaceSyncState(db, input),
    inspectWorkspaceRevisionAuthority: (db, workspaceId) =>
      inspectWorkspaceRevisionAuthority(db, workspaceId, overrides.resolveGitHead),
    withDatabaseFence: withWorkspaceRevisionDatabaseFence,
    withSerializedRevisionOperation: withSerializedWorkspaceRevisionOperation,
  };
}

export const workspaceRevisionService: WorkspaceRevisionService = createWorkspaceRevisionService();

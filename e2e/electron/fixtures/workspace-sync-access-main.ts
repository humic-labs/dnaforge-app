import type Database from 'better-sqlite3';
import type { StoredSession } from '../../../apps/desktop/src/main/auth/session-store';
import {
  DesktopSyncClientError,
  createDesktopSyncClient,
} from '../../../apps/desktop/src/main/desktop-sync-client';
import { ensureSchema } from '../../../apps/desktop/src/main/schema';
import {
  createWorkspaceSyncAccessClient,
  inviteWorkspaceSyncCollaborator,
  listWorkspaceSyncAccess,
  resendWorkspaceSyncInvite,
  revokeWorkspaceSyncInvite,
  setWorkspaceSyncAccess,
  type WorkspaceSyncAccessActionDeps,
} from '../../../apps/desktop/src/main/workspace-sync-access';
import { readWorkspaceSyncAccessBinding } from '../../../apps/desktop/src/main/workspace-sync-access-record';
import {
  enqueueWorkspaceSyncJob,
  claimNextWorkspaceSyncJob,
  markWorkspaceSyncJobFailed,
} from '../../../apps/desktop/src/main/workspace-sync-queue';
import { forceWorkspaceSync } from '../../../apps/desktop/src/main/workspace-sync-actions';
import { readWorkspaceSyncStatus } from '../../../apps/desktop/src/main/workspace-sync-status';
import { describeWorkspaceSyncDisplay } from '../../../apps/desktop/src/features/auth/workspace-sync-display';

export type AccessAction = 'grant' | 'invite' | 'resend' | 'revoke' | 'read';

export async function runAccessAction(
  input: {
    databasePath: string;
    baseUrl: string;
    action: AccessAction;
    replaceBinding?: boolean;
  },
  DatabaseConstructor: typeof Database
) {
  const db = new DatabaseConstructor(input.databasePath);
  try {
    ensureSchema(db, input.databasePath);
    db.prepare(
      `INSERT INTO workspaces (id, name, path, repo_uuid, created_at, last_opened_at)
      VALUES (1, 'Shared fixture', '/synthetic/project/repo', 'workspace-a', 1, 1)`
    ).run();
    db.prepare(
      `INSERT INTO workspace_sync_bindings (
      workspace_id, workspace_uuid, owner_account_id, remote_owner_account_id, remote_workspace_id,
      enabled, access_role, access_source, shared_with_others, created_at, updated_at
    ) VALUES (1, 'workspace-a', 'account-me', 'account-owner', 'remote-a',
      1, 'manager', 'direct', 1, 1, 1)`
    ).run();
    enqueueWorkspaceSyncJob(db, {
      id: 'pending-upload',
      workspaceId: 1,
      operation: 'upload',
      localHeadSha: 'local-head',
      nowMs: 10,
    });
    const session: StoredSession = {
      accountId: 'account-me',
      desktopSessionId: 'synthetic-session',
      accessToken: 'synthetic-access-token',
      refreshToken: 'synthetic-refresh-token',
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      channel: 'dev',
      updatedAt: Date.now(),
    };
    const deps: WorkspaceSyncAccessActionDeps = {
      client: createWorkspaceSyncAccessClient(
        createDesktopSyncClient({
          baseUrl: input.baseUrl,
          fetch: async (...args) => {
            const response = await fetch(...args);
            if (input.replaceBinding) {
              db.prepare(
                "UPDATE workspaces SET repo_uuid = 'replacement-project' WHERE id = 1"
              ).run();
              db.prepare(
                `UPDATE workspace_sync_bindings SET workspace_uuid = 'replacement-project',
                access_role = 'viewer' WHERE workspace_id = 1`
              ).run();
            }
            return response;
          },
          getActiveStoredSession: async () => session,
        })
      ),
      getActiveSession: async () => session,
    };
    const result = await (() => {
      switch (input.action) {
        case 'grant':
          return setWorkspaceSyncAccess(
            db,
            'workspace-a',
            {
              subject: { kind: 'account', accountId: 'account-me' },
              role: 'manager',
            },
            deps
          );
        case 'invite':
          return inviteWorkspaceSyncCollaborator(
            db,
            'workspace-a',
            {
              email: 'synthetic@example.test',
              role: 'editor',
            },
            deps
          );
        case 'resend':
          return resendWorkspaceSyncInvite(db, 'workspace-a', 'missing-invite', deps);
        case 'revoke':
          return revokeWorkspaceSyncInvite(db, 'workspace-a', 'missing-invite', deps);
        case 'read':
          return listWorkspaceSyncAccess(db, 'workspace-a', deps);
      }
    })();
    return {
      result,
      binding: readWorkspaceSyncAccessBinding(
        db,
        input.replaceBinding ? 'replacement-project' : 'workspace-a'
      ),
      queue: db
        .prepare('SELECT status, error_code FROM workspace_sync_queue WHERE id = ?')
        .get('pending-upload'),
    };
  } finally {
    db.close();
  }
}

export async function runAdmissionProgress(
  input: { databasePath: string; baseUrl: string },
  DatabaseConstructor: typeof Database
) {
  const db = new DatabaseConstructor(input.databasePath);
  try {
    ensureSchema(db, input.databasePath);
    db.prepare(
      `INSERT INTO workspace_sync_device (id, device_id, created_at, updated_at) VALUES (1, 'device-a', 1, 1)`
    ).run();
    db.prepare(
      `INSERT INTO workspaces (id, name, path, repo_uuid, created_at, last_opened_at) VALUES (1, 'Shared fixture', '/synthetic/project/repo', 'workspace-a', 1, 1)`
    ).run();
    db.prepare(
      `INSERT INTO workspace_sync_bindings (
      workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
      access_role, access_source, shared_with_others, last_acked_local_head_sha, created_at, updated_at
    ) VALUES (1, 'workspace-a', 'account-me', 'remote-a', 1, 'editor', 'direct', 1, 'head-a', 1, 1)`
    ).run();
    enqueueWorkspaceSyncJob(db, {
      id: 'pending-upload',
      workspaceId: 1,
      operation: 'upload',
      localHeadSha: 'head-b',
      idempotencyKey: 'immutable-upload',
      nowMs: 100,
    });
    const session: StoredSession = {
      accountId: 'account-me',
      desktopSessionId: 'synthetic-session',
      accessToken: 'synthetic-access-token',
      refreshToken: 'synthetic-refresh-token',
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      channel: 'dev',
      updatedAt: Date.now(),
    };
    const client = createDesktopSyncClient({
      baseUrl: input.baseUrl,
      getActiveStoredSession: async () => session,
    });
    const result = await forceWorkspaceSync(db, 'workspace-a', {
      getActiveSession: async () => session,
      runtime: {
        ensureWatchingWorkspace: async () => undefined,
        stopWatchingWorkspace: () => undefined,
        pauseWorkspace: () => undefined,
        resumeWorkspace: () => undefined,
        waitForIdle: async () => undefined,
        flushWorkspace: async () => {
          const job = claimNextWorkspaceSyncJob(db, {
            activeAccountId: session.accountId,
            deviceId: 'device-a',
            nowMs: 100,
          });
          if (!job) throw new Error('Expected an admitted durable upload.');
          try {
            await client.requestJson('/api/desktop-sync/workspaces/remote-a/versions/manifest', {
              method: 'POST',
              idempotencyKey: 'immutable-upload',
              body: { manifest: { files: [] } },
            });
            throw new Error('This fixture requires an unaccepted response.');
          } catch (error) {
            if (!(error instanceof DesktopSyncClientError)) throw error;
            const failed = markWorkspaceSyncJobFailed(db, {
              id: job.id,
              expectedStatus: 'running',
              nowMs: 100,
              retryable: error.retryable,
              retryDelayMs: 2000,
              maxAttempts: 3,
              errorCode: error.code,
              errorMessage: error.message,
            });
            return { status: failed.status, errorCode: error.code };
          }
        },
      },
    });
    const status = readWorkspaceSyncStatus(db, {
      workspaceUuid: 'workspace-a',
      getActiveAccountId: () => session.accountId,
      getCurrentLocalHeadSha: () => 'head-b',
      getDirtyByWorkspace: () => ({}),
      getExcludedSummary: () => null,
      isOffline: () => false,
      nowMs: () => 100,
    });
    return {
      result,
      status,
      display: describeWorkspaceSyncDisplay({ signedIn: true, status }),
      queue: db
        .prepare(
          'SELECT status, error_code, idempotency_key, attempt_count, next_attempt_at FROM workspace_sync_queue WHERE id = ?'
        )
        .get('pending-upload'),
      acceptedVersions: db.prepare('SELECT COUNT(*) AS count FROM workspace_sync_versions').get(),
    };
  } finally {
    db.close();
  }
}

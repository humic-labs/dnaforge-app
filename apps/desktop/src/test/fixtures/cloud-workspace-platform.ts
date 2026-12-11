import { afterAll, beforeAll, vi } from 'vitest';
import { createSchemaTestDb } from '../../main/__tests__/schema-test-db';
import { insertWorkspaceRow } from '../../main/__tests__/test-db';

export function createCloudWorkspaceTestPlatform() {
  let database: ReturnType<typeof createSchemaTestDb>;
  beforeAll(() => {
    database = createSchemaTestDb();
  });
  afterAll(() => database.close());

  const db = {
    select: vi.fn(async (sql: string, args: unknown[] = []) => database.prepare(sql).all(...args)),
  };
  const clipboard = { writeText: vi.fn() };
  const cloudSync = {
    getStatus: vi.fn(),
    subscribeStatus: vi.fn(),
    previewUpload: vi.fn(),
    listSyncedProjects: vi.fn(),
    setEnabled: vi.fn(),
    forceSync: vi.fn(),
    copyShareLink: vi.fn(),
    openSyncedProject: vi.fn(),
    recoverScientificDrafts: vi.fn(),
    resolveConflict: vi.fn(),
    deleteCloudCopy: vi.fn(),
    listOrganizations: vi.fn(),
    listAccess: vi.fn(),
    setAccess: vi.fn(),
    inviteCollaborator: vi.fn(),
    revokeInvite: vi.fn(),
    resendInvite: vi.fn(),
    reconcile: vi.fn(),
    getMergeConflict: vi.fn(),
    resolveMergeConflict: vi.fn(),
  };

  function removeWorkspace(uuid: string) {
    database.prepare('DELETE FROM workspaces WHERE repo_uuid = ?').run(uuid);
  }

  function saveWorkspace(uuid: string, path: string, name: string) {
    removeWorkspace(uuid);
    insertWorkspaceRow(database, name, path, 1, { repo_uuid: uuid });
  }

  function reset() {
    database.exec('DELETE FROM workspaces');
    saveWorkspace('repo-uuid-a', '/workspace/project', 'Project');
    saveWorkspace('workspace-a', '/managed/workspace-a/repo', 'Project A');
    cloudSync.getStatus.mockResolvedValue({
      workspaceUuid: 'repo-uuid-a',
      syncAxis: 'idle_synced',
      bufferAxis: 'clean',
      canDisplayPlainSynced: true,
      blockers: [],
      excludedAuthoritativeState: [],
      excludedSummary: null,
      terminalErrorCode: null,
      terminalErrorMessage: null,
    });
    cloudSync.subscribeStatus.mockReturnValue(() => {});
    cloudSync.listSyncedProjects.mockResolvedValue([]);
    cloudSync.listOrganizations.mockResolvedValue({ ok: true, organizations: [] });
    cloudSync.listAccess.mockResolvedValue({ ok: false, code: 'NOT_IMPLEMENTED', message: 'n/a' });
    cloudSync.getMergeConflict.mockResolvedValue({ ok: true, conflict: null });
    cloudSync.resolveConflict.mockResolvedValue({ ok: true, resolution: 'keep_local' });
    cloudSync.openSyncedProject.mockResolvedValue({ ok: true, workspaceUuid: 'workspace-a' });
    clipboard.writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  }

  return { db, cloudSync, clipboard, saveWorkspace, removeWorkspace, reset };
}

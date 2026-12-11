import type Database from 'better-sqlite3';
import type { WorkspaceSyncExcludedSummary } from '../../shared/cloud-sync-status';
import { serializeWorkspaceSyncExcludedSummary } from '../workspace-sync-exclusions';
import type { DesktopSyncLatestVersionResponse } from '../workspace-sync-project-types';

type Version = Pick<
  DesktopSyncLatestVersionResponse['version'],
  'id' | 'versionNumber' | 'contentSha256' | 'fileCount' | 'sizeBytes'
>;

export function versionAuthorDisplay(
  author: { accountId: string; email: string | null; displayName: string | null } | null | undefined
): string | null {
  if (!author) return null;
  return author.displayName ?? author.email ?? author.accountId;
}

export function storeWorkspaceSyncVersion(
  db: Database.Database,
  mode: 'insert' | 'replace-latest',
  input: {
    workspaceId: number;
    version: Version;
    localHeadSha: string | null;
    nowMs: number;
    excludedSummary?: WorkspaceSyncExcludedSummary;
    author?: DesktopSyncLatestVersionResponse['version']['createdBy'];
  }
): void {
  const { version, workspaceId, nowMs } = input;
  const details = {
    version_number: version.versionNumber,
    content_sha256: version.contentSha256,
    local_head_sha: input.localHeadSha,
    file_count: version.fileCount,
    size_bytes: version.sizeBytes,
    status: 'ready',
    is_latest: 1,
    updated_at: nowMs,
    ...('excludedSummary' in input && {
      excluded_summary_json: serializeWorkspaceSyncExcludedSummary(input.excludedSummary!),
    }),
  };
  const author =
    input.author === undefined
      ? {}
      : {
          created_by_account_id: input.author?.accountId ?? null,
          created_by_display: versionAuthorDisplay(input.author),
        };
  const row = {
    id: version.id,
    workspace_id: workspaceId,
    remote_version_id: version.id,
    created_at: nowMs,
    ...details,
    ...author,
  };
  const columns = Object.keys(row);
  const parameters = columns.map((column) => '@' + column);
  let sql = `INSERT INTO workspace_sync_versions (${columns.join(', ')}) VALUES (${parameters.join(', ')})`;
  if (mode === 'replace-latest') {
    db.prepare('UPDATE workspace_sync_versions SET is_latest = 0 WHERE workspace_id = ?').run(
      workspaceId
    );
    const assignments = Object.keys(details).map((column) => `${column} = excluded.${column}`);
    for (const column of Object.keys(author)) {
      assignments.push(`${column} = COALESCE(excluded.${column}, ${column})`);
    }
    sql += ` ON CONFLICT(remote_version_id) DO UPDATE SET ${assignments.join(', ')}, deleted_at = NULL`;
  }
  db.prepare(sql).run(row);
}

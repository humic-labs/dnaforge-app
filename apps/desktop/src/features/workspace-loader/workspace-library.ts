import { normalizeWorkspaceTimestamp } from '../../shared/workspace-access';
export { normalizeWorkspaceTimestamp } from '../../shared/workspace-access';
import { platform } from '../../platform';
import { TRASH_RETENTION_MS } from '../../shared/workspace-git-types';
import type { WorkspaceAccess } from '../../shared/workspace-access';
import {
  readWorkspaceDirectory,
  readWorkspaceRows,
  type WorkspaceRow,
} from '../../db/workspace-directory-read';
import { listProjectEditFolders } from './project-edit-folders';
import { waitForNativeFileDocumentReadiness } from '../workspace/public/file-document-readiness';
import type { ManagedWorkspaceLifecycleRequest } from '../../shared/workspace-git-types';

export { TRASH_RETENTION_MS };

export interface WorkspaceLibraryEntry {
  repoUuid: string | null;
  name: string;
  repoPath: string;
  originPath: string | null;
  lastOpenedAt: number | null;
  archivedAt: number | null;
  trashedAt: number | null;
  access?: WorkspaceAccess;
  rootState?: 'missing' | 'unavailable';
}

function toEntry(row: WorkspaceRow): WorkspaceLibraryEntry {
  return {
    repoUuid: row.repo_uuid ?? null,
    name: row.name,
    repoPath: row.path,
    originPath: row.origin_path,
    lastOpenedAt: normalizeWorkspaceTimestamp(row.last_opened_at),
    archivedAt: normalizeWorkspaceTimestamp(row.archived_at),
    trashedAt: normalizeWorkspaceTimestamp(row.trashed_at),
    ...(row.access_mode === 'reference' ? { access: 'reference' as const } : {}),
  };
}

async function repairWorkspaceLifecycleTimestamps(rows: WorkspaceRow[]): Promise<WorkspaceRow[]> {
  let changed = false;
  for (const row of rows) {
    if (
      [row.created_at, row.last_opened_at, row.archived_at, row.trashed_at].some(
        (value) => normalizeWorkspaceTimestamp(value) !== value && value != null
      )
    ) {
      await platform().db.ensureWorkspaceOwner(row.path);
      changed = true;
    }
  }
  return changed ? readWorkspaceRows() : rows;
}

export function trashDaysRemaining(trashedAt: number | null, now = Date.now()): number {
  if (trashedAt == null) return Infinity;
  return Math.max(0, Math.ceil((trashedAt + TRASH_RETENTION_MS - now) / (24 * 60 * 60 * 1000)));
}

export async function listWorkspaceLibrary(read = readWorkspaceDirectory()): Promise<{
  active: WorkspaceLibraryEntry[];
  archived: WorkspaceLibraryEntry[];
  trashed: WorkspaceLibraryEntry[];
}> {
  const [rawRows, incompleteWorkspaceIds, rootStatus] = await Promise.all([
    read.rows,
    read.restoring,
    read.rootStatus(platform().runtime.getProfile().isElectron),
  ]);
  const rootStates = new Map(rootStatus.map((root) => [root.repoPath, root.state]));
  const rows = await repairWorkspaceLifecycleTimestamps(rawRows);
  const managed = rows
    .filter(
      (row) =>
        (row.repo_uuid != null || row.access_mode !== 'reference') &&
        !incompleteWorkspaceIds.has(row.id)
    )
    .sort(
      (a, b) =>
        (normalizeWorkspaceTimestamp(b.last_opened_at) ?? 0) -
          (normalizeWorkspaceTimestamp(a.last_opened_at) ?? 0) || a.name.localeCompare(b.name)
    );
  const active: WorkspaceLibraryEntry[] = [];
  const archived: WorkspaceLibraryEntry[] = [];
  const trashed: WorkspaceLibraryEntry[] = [];
  for (const row of managed) {
    const state = rootStates.get(row.path);
    const entry = toEntry(row);
    if (state === 'missing' || state === 'unavailable') entry.rootState = state;
    if (row.trashed_at != null) trashed.push(entry);
    else if (row.archived_at != null) archived.push(entry);
    else active.push(entry);
  }
  return { active, archived, trashed };
}

export function listWorkspaceLibraryAndEditFolders() {
  const read = readWorkspaceDirectory();
  return Promise.all([listWorkspaceLibrary(read), listProjectEditFolders({}, read)]);
}

// Main refuses lifecycle changes until the projects just enrolled have transferred their earlier
// drafts, so wait for that enrollment to settle first.
async function transitionLifecycle(request: ManagedWorkspaceLifecycleRequest): Promise<number> {
  await waitForNativeFileDocumentReadiness().catch(() => {});
  return (await platform().workspace.transitionLifecycle(request)).changed;
}

export function archiveWorkspace(repoUuid: string): Promise<number> {
  return transitionLifecycle({ action: 'archive-by-uuid', repoUuid });
}

export function archiveWorkspaceByPath(repoPath: string): Promise<number> {
  return transitionLifecycle({ action: 'archive-by-path', repoPath });
}

export async function renameWorkspaceByPath(repoPath: string, name: string): Promise<number> {
  return (await platform().workspace.rename({ repoPath, name })).changed;
}

export function trashWorkspaceByPath(repoPath: string): Promise<number> {
  return transitionLifecycle({ action: 'trash-by-path', repoPath });
}

export function restoreFromTrash(project: string | WorkspaceLibraryEntry): Promise<number> {
  return transitionLifecycle(
    typeof project === 'string'
      ? { action: 'restore-trash-by-uuid', repoUuid: project }
      : { action: 'restore-trash-by-path', repoPath: project.repoPath }
  );
}

export function restoreWorkspace(project: string | WorkspaceLibraryEntry): Promise<number> {
  return transitionLifecycle(
    typeof project === 'string'
      ? { action: 'restore-archive-by-uuid', repoUuid: project }
      : { action: 'restore-archive-by-path', repoPath: project.repoPath }
  );
}

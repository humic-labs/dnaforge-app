import type { GitFileStatus } from '../features/workspace/git';
import type { FileEntry } from '../hooks/useFileBrowser';
import type { WorkspaceBrowserCatalogEntry } from '../shared/workspace-browser-types';
import type { WorkspaceFolder } from '../stores/workspaceStore';
import { findWorkspaceRootForPath } from '../db/workspace-catalog';
import { pathRelativeToBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import type { FileBrowserTreeEntry, PendingArtifactCreate } from './fileBrowserTypes';

type GitStatusMap = ReadonlyMap<string, GitFileStatus>;
const folderStatuses = new WeakMap<GitStatusMap, GitStatusMap>();
const priority = { renamed: 0, untracked: 1, added: 1, modified: 2, deleted: 3 };

export function folderGitStatus(files: GitStatusMap | undefined, path: string) {
  if (!files || !path) return undefined;
  let folders = folderStatuses.get(files);
  if (!folders) {
    const index = new Map<string, GitFileStatus>();
    for (const [file, status] of files) {
      for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
        const parent = file.slice(0, end);
        const current = index.get(parent);
        if (!current || priority[status] > priority[current]) index.set(parent, status);
      }
    }
    folders = index;
    folderStatuses.set(files, folders);
  }
  return folders.get(path);
}

export function sortBrowserEntries(entries: FileBrowserTreeEntry[]): FileBrowserTreeEntry[] {
  return [...entries].sort((left, right) => {
    const leftDirectory = left.kind === 'filesystem' && left.isDirectory;
    const rightDirectory = right.kind === 'filesystem' && right.isDirectory;
    if (leftDirectory !== rightDirectory) return leftDirectory ? -1 : 1;
    const byName = left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    return byName !== 0 ? byName : left.entryId.localeCompare(right.entryId);
  });
}

export function indexVisibleBrowserEntries(
  entries: FileEntry[],
  expandedPaths: ReadonlySet<string>,
  catalogEntriesByParent: ReadonlyMap<string, readonly WorkspaceBrowserCatalogEntry[]> = new Map(),
  rootPath = ''
) {
  const byId = new Map<
    string,
    { entry: FileBrowserTreeEntry; parentId: string | null; index: number }
  >();
  const ids: string[] = [];
  const childrenByDirectory = new WeakMap<FileEntry, FileBrowserTreeEntry[]>();

  function visit(children: FileEntry[], path: string, parentId: string | null) {
    const siblings = sortBrowserEntries([...children, ...(catalogEntriesByParent.get(path) ?? [])]);
    for (const entry of siblings) {
      byId.set(entry.entryId, { entry, parentId, index: ids.length });
      ids.push(entry.entryId);
      if (
        entry.kind === 'filesystem' &&
        entry.isDirectory &&
        entry.children &&
        expandedPaths.has(entry.path)
      ) {
        childrenByDirectory.set(entry, visit(entry.children, entry.path, entry.entryId));
      }
    }
    return siblings;
  }

  const roots = visit(entries, rootPath, null);
  function range(anchorId: string, activeId: string) {
    const anchor = byId.get(anchorId)?.index;
    const active = byId.get(activeId)?.index;
    if (anchor === undefined || active === undefined) return [activeId];
    return ids.slice(Math.min(anchor, active), Math.max(anchor, active) + 1);
  }
  return { roots, ids, byId, range, childrenByDirectory };
}

export function workspaceRelativePathForPath(
  folders: WorkspaceFolder[],
  path: string
): string | null {
  const workspaceRoot = findWorkspaceRootForPath(folders, path);
  if (!workspaceRoot) return null;
  const relative = pathRelativeToBoundary(path, workspaceRoot);
  if (relative === null) return null;
  return relative === '' ? '.' : relative;
}

function extensionForName(name: string): string | null {
  const lastDot = name.lastIndexOf('.');
  if (lastDot === -1 || lastDot === name.length - 1) return null;
  return name.slice(lastDot + 1).toLowerCase();
}

function pendingArtifactToFileEntry(pending: PendingArtifactCreate): FileEntry {
  const isDirectory = pending.kind === 'folder';
  return {
    kind: 'filesystem',
    entryId: `pending:${pending.id}`,
    name: pending.fileName,
    path: pending.path,
    isDirectory,
    isBiologyFile: false,
    extension: isDirectory ? null : extensionForName(pending.fileName),
    children: isDirectory ? [] : undefined,
    isPending: true,
  };
}

export function withPendingArtifacts(
  entries: FileEntry[],
  parentPath: string,
  pendingArtifacts: PendingArtifactCreate[]
): FileEntry[] {
  if (!pendingArtifacts.length) return entries;
  const childEntries = entries.map((entry) => {
    if (!entry.isDirectory) return entry;
    if (!entry.children) return entry;
    return {
      ...entry,
      children: withPendingArtifacts(entry.children, entry.path, pendingArtifacts),
    };
  });
  const pendingHere = pendingArtifacts
    .filter((pending) => pending.parentPath === parentPath)
    .map(pendingArtifactToFileEntry);
  return pendingHere.length > 0 ? [...childEntries, ...pendingHere] : childEntries;
}

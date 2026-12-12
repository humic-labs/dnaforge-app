import { mapAtFixedConcurrency } from '../shared/bounded-concurrency';
import { toUserMessage } from '@waypoint/user-messages';
import {
  captureProjectLifecycle,
  type ProjectLifecycle,
} from '../features/workspace-loader/workspace-telemetry';
import { useMemo, useCallback, useEffect, useRef } from 'react';
import { createStore, useStore } from 'zustand';
import { platform } from '../platform';

import {
  pathIsAtOrUnder,
  stripTrailingSep,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { registerWorkspaceDisplayParticipant } from '../services/workspace-display-participants';
import { useFileChange } from './useFileChange';
import { parseHostedFsPath } from '../hosted/paths';
import { readExpandedPaths, writeExpandedPaths } from '../shared/ui-persistence';
import { retainExpandedBranch } from '../shared/tree-expansion';

import { isBiologyFile as isBiologySequenceFile } from '../utils/fileTypes';
import { parseSequencePackageDocument } from '../db/sequence-package';
import type { ManagedSequenceDocumentRef } from '@waypoint/scientific-artifacts/shared/managed-sequence-document';
import { sequenceDisplayName } from '../shared/sequence-presentation';
import { detectDocumentPackage, type DocumentPackageKind } from '../shared/document-package';
import { getCatalogEntityForFilePath } from '../db/workspace-catalog';
import type { EntityColorContext } from '../shared/entity-color-family';
import { catalogIconContext } from '../shared/catalog-icon-context';
import type { DocumentAvailability } from '../shared/document-availability';
import {
  benchlingImportDisplayName,
  isManagedBenchlingProvenanceSidecar,
} from '../shared/benchling-import-display-name';
import type {
  WorkspaceBrowserCatalogEntry,
  WorkspaceBrowserFilesystemEntry,
  WorkspaceBrowserPartialError,
  WorkspaceListChildrenResult,
} from '../shared/workspace-browser-types';

const EXCLUDED_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '__pycache__', '.DS_Store']);
const NOTEBOOK_TITLE_MAX_LENGTH = 4_096;
const DIRECTORY_ENTRY_ENRICHMENT_CONCURRENCY = 8;
const EXPANDED_DIRECTORY_READ_CONCURRENCY = 4;

export interface FileEntry {
  kind: 'filesystem';

  entryId: string;

  name: string;

  displayName?: string;

  path: string;

  isDirectory: boolean;

  packageKind?: DocumentPackageKind;

  sequenceDocument?: ManagedSequenceDocumentRef;

  iconContext?: EntityColorContext;

  documentAvailability?: DocumentAvailability | { state: 'checking' };

  isNotebookPackage?: boolean;

  isBiologyFile: boolean;

  extension: string | null;

  children?: FileEntry[];

  isLoading?: boolean;

  isPending?: boolean;
}

export interface ProjectTreeReceipt {
  lifecycle: ProjectLifecycle | undefined;
  phase: 'tree_ready' | 'tree_partial' | 'tree_failed';
}

interface FileBrowserState {
  projectTreeReceipt?: ProjectTreeReceipt;
  entries: FileEntry[];
  expandedPaths: Set<string>;
  loading: boolean;
  error: string | null;
  catalogEntriesByParent: ReadonlyMap<string, readonly WorkspaceBrowserCatalogEntry[]>;
  partialError: WorkspaceBrowserPartialError | null;
}

export interface UseFileBrowserReturn extends FileBrowserState {
  refresh: () => Promise<void>;
  expandDirectory: (path: string) => Promise<void>;
  expandPathChain: (paths: string[]) => Promise<void>;
  collapseDirectory: (path: string) => void;
  collapseOtherDirectories: (path: string) => void;
}

function getExtension(filename: string): string | null {
  const lastDot = filename.lastIndexOf('.');
  if (lastDot === -1 || lastDot === filename.length - 1) return null;
  return filename.slice(lastDot + 1).toLowerCase();
}

function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;

    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

export function joinChildPath(dirPath: string, name: string): string {
  const sep = dirPath.includes('\\') && !dirPath.includes('/') ? '\\' : '/';

  const base = dirPath.endsWith(sep) ? dirPath.slice(0, -1) : dirPath;
  return `${base}${sep}${name}`;
}

async function readImportedNotebookTitle(packageRoot: string): Promise<string | undefined> {
  try {
    const entity = await getCatalogEntityForFilePath(packageRoot);
    if (entity?.type !== 'notebook') return undefined;
    const title = entity.name.trim();
    return title && title.length <= NOTEBOOK_TITLE_MAX_LENGTH ? title : undefined;
  } catch {
    return undefined;
  }
}

type DirectoryEntries = Readonly<{
  files: FileEntry[];
  catalog: WorkspaceBrowserCatalogEntry[];
  partialError: WorkspaceBrowserPartialError | null;
}>;

type BrowserListingMode = 'workspace' | 'filesystem';

async function readDirectoryEntries(
  workspaceRoot: string,
  dirPath: string,
  listingMode: BrowserListingMode
): Promise<DirectoryEntries> {
  const listing: Pick<WorkspaceListChildrenResult, 'entries' | 'partialError'> =
    listingMode === 'workspace'
      ? await platform().workspace.listChildren({
          workspaceRoot,
          parentRelativePath: workspaceParentRelativePath(workspaceRoot, dirPath),
        })
      : {
          entries: (await platform().fs.readDir(dirPath)).map((entry) => ({
            kind: 'filesystem' as const,
            entryId: `filesystem:${joinChildPath(dirPath, entry.name)}`,
            name: entry.name,
            path: joinChildPath(dirPath, entry.name),
            isDirectory: entry.isDirectory,
            isFile: entry.isFile,
          })),
          partialError: null,
        };
  const rawEntries = listing.entries.filter(
    (entry): entry is WorkspaceBrowserFilesystemEntry => entry.kind === 'filesystem'
  );

  const visibleEntries = rawEntries.filter(
    (entry) =>
      !EXCLUDED_DIRS.has(entry.name) &&
      !entry.name.startsWith('.') &&
      !entry.name.toLowerCase().endsWith('.waypoint.json') &&
      !isManagedBenchlingProvenanceSidecar({ parentPath: dirPath, entryName: entry.name })
  );

  const entries = await mapAtFixedConcurrency(
    visibleEntries,
    DIRECTORY_ENTRY_ENRICHMENT_CONCURRENCY,
    async (entry): Promise<FileEntry> => {
      const fullPath = joinChildPath(dirPath, entry.name);
      const isDir = entry.isDirectory;
      const detectedPackage = isDir
        ? await detectDocumentPackage(fullPath, platform().fs).catch(() => undefined)
        : undefined;
      const packageKind = detectedPackage?.kind;
      let sequenceDocument: ManagedSequenceDocumentRef | undefined;
      let iconContext: EntityColorContext | undefined = entry.iconContext;
      let packageName: string | undefined;
      if (packageKind === 'sequence') {
        try {
          const metadataPath = detectedPackage?.metadataPath;
          if (!metadataPath) throw new Error('Sequence package metadata is unavailable.');
          const document = parseSequencePackageDocument(
            await platform().fs.readTextFile(metadataPath)
          );
          packageName = sequenceDisplayName(document.name);
          iconContext = { kind: document.entity.schema.name, ...iconContext };
          sequenceDocument = {
            kind: 'managed-sequence',
            packageId: document.id,
            packageRoot: fullPath,
          };
        } catch {
          packageName = entry.name;
        }
      }
      if (!iconContext && !isDir && entry.name.toLowerCase().endsWith('.primer.json')) {
        try {
          const entity = await getCatalogEntityForFilePath(fullPath);
          iconContext = catalogIconContext({ path: fullPath, metadata: entity?.metadata });
        } catch {
          iconContext = undefined;
        }
      }
      const importedDisplayName = benchlingImportDisplayName({
        parentPath: dirPath,
        entryName: entry.name,
        isDirectory: isDir,
      });
      const importedName =
        packageKind === 'notebook' && importedDisplayName
          ? ((await readImportedNotebookTitle(fullPath)) ?? importedDisplayName)
          : importedDisplayName;
      const isBiologyFile =
        packageKind === 'sequence' || (!isDir && isBiologySequenceFile(entry.name));
      const name =
        packageName ??
        (isBiologyFile ? sequenceDisplayName(importedName ?? entry.name) : entry.name);

      return {
        kind: 'filesystem',
        entryId: entry.entryId,
        name,
        displayName: isBiologyFile ? undefined : importedName,
        path: fullPath,

        isDirectory: isDir && !packageKind,
        packageKind,
        sequenceDocument,
        iconContext,
        isNotebookPackage: packageKind === 'notebook',
        isBiologyFile,
        extension: !isDir && !packageKind ? getExtension(entry.name) : null,
        children: undefined,
      };
    }
  );

  return {
    files: sortEntries(entries),
    catalog: listing.entries.filter(
      (entry): entry is WorkspaceBrowserCatalogEntry => entry.kind === 'catalog'
    ),
    partialError: listing.partialError,
  };
}

function workspaceParentRelativePath(workspaceRoot: string, dirPath: string): string {
  if (!pathIsAtOrUnder(dirPath, workspaceRoot)) {
    throw new Error('Workspace browser directory is outside its mounted root.');
  }
  const root = workspaceRoot.replace(/\\/g, '/').replace(/\/$/u, '');
  const directory = dirPath.replace(/\\/g, '/').replace(/\/$/u, '');
  return directory === root ? '' : directory.slice(root.length + 1);
}

function updateEntriesWithChildren(
  entries: FileEntry[],
  targetPath: string,
  children: FileEntry[] | undefined,
  isLoading: boolean
): FileEntry[] {
  return entries.map((entry) => {
    if (entry.path === targetPath) {
      return { ...entry, children, isLoading };
    }
    if (entry.children) {
      return {
        ...entry,
        children: updateEntriesWithChildren(entry.children, targetPath, children, isLoading),
      };
    }
    return entry;
  });
}

function isClosedProjectError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return message.includes('WORKSPACE_BROWSER_NOT_MOUNTED');
}

function isMissingDirectoryError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return code === 'ENOENT' || code === 'ENOTDIR';
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(ENOENT|ENOTDIR)\b|no such file or directory|not a directory/i.test(message);
}

export function findFileEntryByPath(entries: FileEntry[], targetPath: string): FileEntry | null {
  for (const entry of entries) {
    if (entry.path === targetPath) return entry;
    if (entry.children) {
      const child = findFileEntryByPath(entry.children, targetPath);
      if (child) return child;
    }
  }
  return null;
}

function preserveExpandedChildren(
  loaded: FileEntry[],
  current: FileEntry[],
  expanded: ReadonlySet<string>,
  refreshed: ReadonlyMap<string, FileEntry[]>
): FileEntry[] {
  const currentByPath = new Map(current.map((entry) => [entry.path, entry]));
  return loaded.map((entry) => {
    const previous = currentByPath.get(entry.path);
    const children = refreshed.get(entry.path);
    if (children) {
      return {
        ...entry,
        children: preserveExpandedChildren(
          children,
          entry.isDirectory && previous?.isDirectory ? (previous.children ?? []) : [],
          expanded,
          refreshed
        ),
        isLoading: false,
      };
    }
    return entry.isDirectory &&
      previous?.isDirectory &&
      expanded.has(entry.path) &&
      previous.children !== undefined
      ? { ...entry, children: previous.children }
      : entry;
  });
}

export function useFileBrowser(
  workspacePath: string | null,
  persistExpansion = false,
  listingMode: BrowserListingMode = 'workspace'
): UseFileBrowserReturn {
  const { tree, listDirectory } = useMemo(
    () => ({
      tree: createStore<FileBrowserState>(() => ({
        entries: [],
        expandedPaths: new Set(
          persistExpansion && workspacePath ? readExpandedPaths(workspacePath) : []
        ),
        loading: false,
        error: null,
        partialError: null,
        catalogEntriesByParent: new Map(),
      })),
      listDirectory: workspacePath
        ? (path: string) => readDirectoryEntries(workspacePath, path, listingMode)
        : null,
    }),
    [listingMode, persistExpansion, workspacePath]
  );
  const state = useStore(tree);
  const loadGenerationRef = useRef(0);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadRoot = useCallback(
    async (options?: {
      preserveExpanded?: boolean;
      rejectOnFailure?: boolean;
      beforePublish?: () => void;
    }) => {
      if (!workspacePath || !listDirectory) {
        options?.beforePublish?.();
        return false;
      }

      const generation = ++loadGenerationRef.current;
      const lifecycle =
        persistExpansion && listingMode === 'workspace'
          ? captureProjectLifecycle(workspacePath)
          : undefined;
      options?.beforePublish?.();
      const isCurrent = () => mountedRef.current && loadGenerationRef.current === generation;
      tree.setState({
        projectTreeReceipt: undefined,
        loading: true,
        error: null,
        partialError: null,
      });

      try {
        const replayExpanded = options?.preserveExpanded;
        const pathsToRestore = replayExpanded
          ? Array.from(tree.getState().expandedPaths).sort((a, b) => a.length - b.length)
          : [];
        const rootListing = await listDirectory(workspacePath);
        const refreshed = new Map<string, FileEntry[]>();
        const nextCatalogEntries = new Map<string, readonly WorkspaceBrowserCatalogEntry[]>([
          [workspacePath, rootListing.catalog],
        ]);
        let nextPartialError = rootListing.partialError;

        const missing = new Set<string>();
        const restoredDirectories = await mapAtFixedConcurrency(
          pathsToRestore,
          EXPANDED_DIRECTORY_READ_CONCURRENCY,
          (path) =>
            listDirectory(path).then(
              (listing) => ({ listing }) as const,
              (error: unknown) => ({ error }) as const
            )
        );

        for (const [index, expandedPath] of pathsToRestore.entries()) {
          const restored = restoredDirectories[index];
          if ('listing' in restored) {
            const children = restored.listing;
            refreshed.set(expandedPath, children.files);
            nextCatalogEntries.set(expandedPath, children.catalog);
            nextPartialError ??= children.partialError;
          } else {
            const err = restored.error;
            console.error(`Failed to refresh expanded directory ${expandedPath}:`, err);
            if (options?.rejectOnFailure && !isMissingDirectoryError(err)) throw err;
            refreshed.set(expandedPath, []);
            if (isMissingDirectoryError(err)) missing.add(expandedPath);
          }
        }

        if (isCurrent()) {
          options?.beforePublish?.();
          tree.setState((current) => {
            const expandedPaths = replayExpanded ? current.expandedPaths : new Set<string>();
            const survivingPaths = missing.size
              ? new Set([...expandedPaths].filter((path) => !missing.has(path)))
              : expandedPaths;
            for (const path of survivingPaths) {
              const catalog = current.catalogEntriesByParent.get(path);
              if (!nextCatalogEntries.has(path) && catalog) nextCatalogEntries.set(path, catalog);
            }
            return {
              entries: preserveExpandedChildren(
                rootListing.files,
                current.entries,
                current.expandedPaths,
                refreshed
              ),
              catalogEntriesByParent: nextCatalogEntries,
              expandedPaths: survivingPaths,
              partialError: nextPartialError,
              projectTreeReceipt: {
                lifecycle,
                phase: nextPartialError ? 'tree_partial' : 'tree_ready',
              },
            };
          });
        }
        return isCurrent();
      } catch (err) {
        if (!isCurrent()) return false;
        options?.beforePublish?.();
        const cleared = { entries: [], catalogEntriesByParent: new Map(), partialError: null };
        if (isClosedProjectError(err)) {
          tree.setState(cleared);
          return true;
        }
        console.error('Failed to read workspace directory:', err);
        tree.setState({
          ...cleared,
          projectTreeReceipt: { lifecycle, phase: 'tree_failed' },
          error: toUserMessage(err, 'failure.failed-to-read-directory'),
        });
        if (options?.rejectOnFailure) throw err;
        return false;
      } finally {
        if (isCurrent()) {
          tree.setState({ loading: false });
        }
      }
    },
    [listDirectory, listingMode, persistExpansion, workspacePath, tree]
  );

  useEffect(() => {
    if (!workspacePath || !persistExpansion || listingMode !== 'workspace') return;
    let active = true;
    const unregister = registerWorkspaceDisplayParticipant(async (context) => {
      if (stripTrailingSep(context.workspaceRoot) !== stripTrailingSep(workspacePath)) return;
      try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (!active) return;
          context.assertCurrent();
          const published = await loadRoot({
            preserveExpanded: true,
            rejectOnFailure: true,
            beforePublish() {
              if (!active) throw new Error('Workspace file list was retired.');
              context.assertCurrent();
            },
          });
          if (!active) return;
          context.assertCurrent();
          if (published) return;
        }
        throw new Error('File list reload was superseded before it could publish rebuilt files.');
      } catch (err) {
        if (active) throw err;
      }
    });
    return () => {
      active = false;
      unregister();
    };
  }, [loadRoot, listingMode, persistExpansion, workspacePath]);

  useEffect(() => {
    void loadRoot({ preserveExpanded: persistExpansion });
  }, [loadRoot, persistExpansion]);

  // An outside rename, move or delete at the project's top level changes the project folder.
  useFileChange(
    persistExpansion &&
      listingMode === 'workspace' &&
      workspacePath &&
      !parseHostedFsPath(workspacePath)
      ? workspacePath
      : '',
    () => void loadRoot({ preserveExpanded: true })
  );

  useEffect(() => {
    if (persistExpansion && workspacePath)
      writeExpandedPaths(workspacePath, [...state.expandedPaths]);
  }, [state.expandedPaths, workspacePath, persistExpansion]);

  const loadDirectory = useCallback(
    async (path: string, reveal: boolean) => {
      if (!listDirectory) return;
      if (!reveal)
        tree.setState(({ entries }) => ({
          entries: updateEntriesWithChildren(entries, path, undefined, true),
        }));
      try {
        const children = await listDirectory(path);
        if (!mountedRef.current) return;
        tree.setState((current) => {
          const directory = findFileEntryByPath(current.entries, path);
          if (!directory?.isDirectory) return current;
          const cached = new Map((directory.children ?? []).map((child) => [child.path, child]));
          const files = children.files.map((child) => {
            const previous = cached.get(child.path);
            return child.isDirectory && previous?.isDirectory
              ? { ...child, children: previous.children, isLoading: previous.isLoading }
              : child;
          });
          return {
            entries: updateEntriesWithChildren(current.entries, path, files, false),
            catalogEntriesByParent: new Map(current.catalogEntriesByParent).set(
              path,
              children.catalog
            ),
            partialError: children.partialError ?? current.partialError,
            expandedPaths: new Set(current.expandedPaths).add(path),
          };
        });
      } catch (err) {
        console.error(`Failed to read directory ${path}:`, err);
        if (mountedRef.current)
          tree.setState((current) => {
            const expandedPaths = new Set(current.expandedPaths);
            if (reveal) expandedPaths.delete(path);
            return {
              entries: updateEntriesWithChildren(current.entries, path, [], false),
              expandedPaths,
            };
          });
      }
    },
    [listDirectory, tree]
  );

  const expandDirectory = useCallback(
    (path: string) => loadDirectory(path, false),
    [loadDirectory]
  );

  const expandPathChain = useCallback(
    async (paths: string[]) => {
      const uniquePaths = [...new Set(paths.filter(Boolean))];
      for (const [index, path] of uniquePaths.entries()) {
        const { entries, expandedPaths } = tree.getState();
        const entry = findFileEntryByPath(entries, path);
        if (!entry?.isDirectory) continue;
        const nextPath = uniquePaths[index + 1];
        if (
          entry.children === undefined ||
          (nextPath && pathIsAtOrUnder(nextPath, path) && !findFileEntryByPath(entries, nextPath))
        ) {
          await loadDirectory(path, true);
        } else if (!expandedPaths.has(path)) {
          tree.setState({ expandedPaths: new Set(expandedPaths).add(path) });
        }
      }
    },
    [tree, loadDirectory]
  );

  const collapseDirectory = useCallback(
    (path: string) => {
      tree.setState(({ expandedPaths }) => ({
        expandedPaths: new Set(
          [...expandedPaths].filter((candidate) => !pathIsAtOrUnder(candidate, path))
        ),
      }));
    },
    [tree]
  );

  const collapseOtherDirectories = useCallback(
    (path: string) => {
      tree.setState(({ expandedPaths }) => ({
        expandedPaths: retainExpandedBranch(expandedPaths, path),
      }));
    },
    [tree]
  );

  const refresh = useCallback(async () => {
    await loadRoot({ preserveExpanded: true });
  }, [loadRoot]);

  return {
    ...state,
    refresh,
    expandDirectory,
    expandPathChain,
    collapseDirectory,
    collapseOtherDirectories,
  };
}

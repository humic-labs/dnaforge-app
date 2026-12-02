import type Database from 'better-sqlite3';
import { lstat } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import {
  MANAGED_WORKSPACE_MARKER,
  BENCHLING_MIGRATION_WORKSPACE_MARKER,
} from '../shared/workspace-git-types';
import { NATIVE_WORKSPACE_MANIFEST_PATH } from '../shared/native-workspace-manifest';
import { HOSTED_RESOURCE_BINDINGS_PATH } from '../shared/hosted-resource-bindings';
import { isTextSequenceFileKind } from '../shared/catalog-file-kind';
import { createRegisteredProjectAuthority } from './registered-project-authority';
import { prepareLooseFileCapture } from './saved-file-sources';
import { discoverWorkspaceArtifacts } from './workspace-artifact-discovery';
import { captureSequenceMigrationAdmission } from './workspace-git/sequence-migration-admission';
import { assertWorkspaceProjectionPathSafe } from './workspace-projection-boundary';
import {
  findKnownWorkspaceRoots,
  workspaceMutationRootIdentity,
} from './workspace-sync-mutation-lease';
import type { PreparedWorkspaceSyncBlob } from './workspace-sync-blob-cache';

type Batch = Awaited<ReturnType<typeof prepareLooseCatalogFiles>>;
const sessions = new Map<string, Batch>();

export async function prepareLooseCatalogFiles(
  db: Database.Database,
  root: string,
  signal: AbortSignal,
  assertRendererCurrent: () => void
) {
  const project = createRegisteredProjectAuthority({ db: () => db });
  const assertProject = project.capture(root);
  const admission = captureSequenceMigrationAdmission(db, root);
  const markers = [
    '.git',
    MANAGED_WORKSPACE_MARKER,
    BENCHLING_MIGRATION_WORKSPACE_MARKER,
    NATIVE_WORKSPACE_MANIFEST_PATH,
    HOSTED_RESOURCE_BINDINGS_PATH,
  ].map((marker) => join(root, marker));
  const assertCurrent = () => {
    signal.throwIfAborted();
    assertRendererCurrent();
    assertProject();
    admission.assertCurrent();
    for (const marker of markers) {
      if (lstatSync(marker, { throwIfNoEntry: false }))
        throw new Error('Project metadata owns this discovery.');
    }
  };
  const canonicalRoot = workspaceMutationRootIdentity(root);
  const ownsFile = (path: string) => {
    const owner = findKnownWorkspaceRoots(db, [path])[0];
    return !!owner && workspaceMutationRootIdentity(owner) === canonicalRoot;
  };
  const files = new Map<string, PreparedWorkspaceSyncBlob>();
  const claimed = new Set<string>();
  const discard = () => {
    for (const file of files.values()) file.discard();
    files.clear();
  };
  try {
    assertCurrent();
    const discovery = await discoverWorkspaceArtifacts(
      { rootPath: root, knownFiles: [], deferNewSequenceHashes: true },
      { activeAcceptedPaths: admission.activeAcceptedPaths }
    );
    const existing = db.prepare('SELECT 1 FROM catalog_entity_files WHERE path = ? LIMIT 1');
    for (const candidate of discovery.catalogProjection?.candidates ?? []) {
      if (
        !isTextSequenceFileKind(candidate.fileKind) ||
        existing.get(candidate.path) ||
        !ownsFile(candidate.path)
      )
        continue;
      assertCurrent();
      assertWorkspaceProjectionPathSafe(root, candidate.path);
      const stat = await lstat(candidate.path);
      if (!stat.isFile()) continue;
      const file = await prepareLooseFileCapture(db, candidate.path, candidate.sizeBytes, signal);
      files.set(candidate.path, file);
    }
    assertCurrent();
    return { db, root, files, claimed, discard, assertCurrent, ownsFile };
  } catch (error) {
    discard();
    throw error;
  }
}

export function bindPreparedCatalogFiles(token: string, batch: Batch) {
  sessions.set(token, batch);
}

export function releasePreparedCatalogFiles(token: string | undefined) {
  if (!token) return;
  const batch = sessions.get(token);
  sessions.delete(token);
  batch?.discard();
}

export function takePreparedCatalogFile(
  db: Database.Database,
  token: string | undefined,
  root: string | null | undefined,
  path: string,
  kind: string | null | undefined
) {
  const batch = token && sessions.get(token);
  if (!batch || batch.db !== db || batch.root !== root || !kind || !isTextSequenceFileKind(kind))
    return;
  const source = batch.files.get(path);
  if (!source || batch.claimed.has(path)) return;
  batch.assertCurrent();
  batch.claimed.add(path);
  return {
    source,
    assertCurrent() {
      batch.assertCurrent();
      if (!batch.ownsFile(path)) throw new Error('The prepared file changed owning project.');
    },
  };
}

import { assertPublishedCatalogFilePath } from '../shared/catalog-binding';
import { retainTablePackage } from './retain-table-package';
import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { discoveredFileRevision } from './discovered-file-revision';
import { parseNotebookPackageDocument } from '../db/notebook-package';
import {
  scopedProjectionId,
  workspaceScopeKey,
  stripWorkspaceScope,
} from '../shared/workspace-scoped-identity';
import { retainNotebookPackage } from './retain-notebook-package';
import { retainSequencePackage } from './retain-sequence-package';
import { savedFileWorkspace } from './saved-file-publication';
import { basename, dirname, isAbsolute } from 'node:path';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { isForgePackageMetaPath } from '../shared/forge-package-path';
import { inferCatalogFileKind } from '../shared/catalog-file-kind';
import { assertWorkspaceProjectionPathSafe } from './workspace-projection-boundary';
import { parsePrimerArtifact, serializePrimerArtifact } from '../shared/primers/primer-artifact';
import {
  stageExistingFileSource,
  stageRetainedSourceBinding,
  stagePreparedLooseFile,
} from './saved-file-sources';

import type { PreparedWorkspaceSyncBlob } from './workspace-sync-blob-cache';

type Binding = {
  path: string;
  fileKind?: string | null;
  workspaceRoot?: string | null;
  status?: string | null;
  contentHash?: string | null;
  expectedPackageEntityId?: string;
  discoveryRevision?: string;
};
function assertDiscoveredSourceCurrent(input: Binding): void {
  if (
    input.discoveryRevision !== undefined &&
    discoveredFileRevision(lstatSync(input.path, { bigint: true })) !== input.discoveryRevision
  )
    throw new Error('Source changed after workspace discovery. Retry discovery.');
}

// A primer checksum covers its canonical serialization. A schemaVersion 1 file parses to the
// same primer but serializes differently, so its bytes are retained under their own digest.
async function primerArtifactSourceDigest(path: string, checksum: string): Promise<string> {
  const bytes = await readFile(path);
  const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
  const raw = sha256(bytes);
  if (raw === checksum) return checksum;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return sha256(serializePrimerArtifact(parsePrimerArtifact(text))) === checksum ? raw : checksum;
  } catch {
    return checksum;
  }
}

export async function stageCatalogFileSource(
  db: Database.Database,
  input: Binding,
  assertCurrent?: () => void,
  onFileDigest?: (digest: string) => void
) {
  assertPublishedCatalogFilePath(input.path);
  if ((input.status && input.status !== 'current') || input.fileKind === 'folder') return;
  if (!isAbsolute(input.path))
    throw new Error('Catalog file retention requires an absolute file location.');
  if (input.workspaceRoot) assertWorkspaceProjectionPathSafe(input.workspaceRoot, input.path);
  assertDiscoveredSourceCurrent(input);
  const leaf = await lstat(input.path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!leaf) return;
  if (leaf.isSymbolicLink()) throw new Error('A saved file binding cannot follow a symbolic link.');
  const kind = input.fileKind ?? inferCatalogFileKind(input.path);
  if (leaf.isDirectory()) {
    if (kind === 'directory' || kind === 'file') return;
    return stageExistingFileSource(db, input.path);
  }
  const verified = input.contentHash?.match(/^(?:sha256:)?([a-f0-9]{64})$/)?.[1];
  const marker = isForgePackageMetaPath(input.path, basename(input.path));
  if (
    marker &&
    [
      'dnaforge-table',
      'waypoint-sequence',
      'waypoint-notebook',
      'waypoint-protocol',
      'waypoint-protocol-run',
    ].includes(kind)
  ) {
    const root = dirname(dirname(input.path));
    if (
      input.workspaceRoot &&
      (!isPathInsideBoundary(root, input.workspaceRoot) || root === input.workspaceRoot)
    )
      return;
    if (verified) {
      const { hashWorkspaceSyncFileOnDisk } = await import('./workspace-sync-blob-cache');
      if ((await hashWorkspaceSyncFileOnDisk(input.path)).sha256 !== verified)
        throw new Error('The bound package marker changed before its source could be retained.');
    }
    if (
      input.workspaceRoot &&
      (kind === 'waypoint-notebook' || kind === 'waypoint-sequence' || kind === 'dnaforge-table')
    ) {
      const workspace = savedFileWorkspace(db, input.workspaceRoot);
      if (!workspace) throw new Error('The saved package is missing its owning project.');
      const source = { workspaceRoot: input.workspaceRoot, packageRoot: root };
      let entityId: string;
      const expectedId =
        input.expectedPackageEntityId === undefined
          ? undefined
          : stripWorkspaceScope(input.expectedPackageEntityId);
      if (kind === 'waypoint-notebook') {
        const document = parseNotebookPackageDocument(await readFile(input.path, 'utf8'));
        if (expectedId !== undefined && document.id !== expectedId)
          throw new Error('The notebook has a different saved identity.');
        await retainNotebookPackage(db, source, document.id, 'published', assertCurrent);
        entityId = scopedProjectionId(
          workspaceScopeKey(workspace.repo_uuid, workspace.id),
          document.id
        );
      } else if (kind === 'dnaforge-table')
        entityId = await retainTablePackage(db, source, expectedId, assertCurrent);
      else entityId = await retainSequencePackage(db, source, expectedId, assertCurrent);
      return stageRetainedSourceBinding(db, { entityId, workspaceId: workspace.id }, root);
    }
    return stageExistingFileSource(db, root);
  }
  const expected =
    verified && kind === 'primer-artifact'
      ? await primerArtifactSourceDigest(input.path, verified)
      : verified;
  return stageExistingFileSource(db, input.path, expected, undefined, onFileDigest);
}

export async function withCatalogFileSource<T extends { workspace_id: number | null }>(
  db: Database.Database,
  input: Binding,
  run: (contentHash?: string | null) => T,
  entityId: (row: T) => string,
  assertCurrent: () => void,
  prepared?: { source: PreparedWorkspaceSyncBlob; assertCurrent: () => void }
): Promise<T> {
  let discoveredHash: string | undefined;
  let stage;
  if (prepared && input.workspaceRoot) {
    assertPublishedCatalogFilePath(input.path);
    assertWorkspaceProjectionPathSafe(input.workspaceRoot, input.path);
    assertDiscoveredSourceCurrent(input);
    if (
      input.contentHash &&
      input.contentHash.replace(/^sha256:/, '') !== prepared.source.identity.sha256
    )
      throw new Error('The prepared loose source does not match the discovered checksum.');
    const identity = await prepared.source.publish(() => {
      assertCurrent();
      prepared.assertCurrent();
    });
    discoveredHash = 'sha256:' + identity.sha256;
    stage = stagePreparedLooseFile(db, input.path, identity);
  } else {
    stage = await stageCatalogFileSource(db, input, assertCurrent, (digest) => {
      discoveredHash = 'sha256:' + digest;
    });
  }
  assertCurrent();
  prepared?.assertCurrent();
  return db.transaction(() => {
    if (input.discoveryRevision !== undefined && !discoveredHash)
      throw new Error('The discovered file has no retained digest.');
    assertDiscoveredSourceCurrent(input);
    if (prepared) {
      assertDiscoveredSourceCurrent({
        ...input,
        discoveryRevision: prepared.source.sourceRevision,
      });
    }
    const row = run(input.discoveryRevision === undefined ? input.contentHash : discoveredHash);
    stage?.({ workspaceId: row.workspace_id, entityId: entityId(row) });
    return row;
  })();
}

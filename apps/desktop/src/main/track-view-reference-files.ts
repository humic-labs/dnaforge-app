import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  parseSequencePackageDocument,
  sequencePackageMetaPaths,
  sequencePackageRootForMetaPath,
} from '../db/sequence-package';
import { sequenceDocumentKey, type SequenceDocumentRef } from '../shared/managed-sequence-document';
import {
  type FileTrackViewReference,
  type TrackViewFileProof,
  trackViewReferenceBindingSchema,
  fastaCompanionSuffixes,
  isGffReference,
} from '../shared/track-view-reference';
import {
  canonicalWorkspacePath,
  writeWorkspaceTextFileAtomicInMain,
} from './primer-artifact-files';
import {
  captureSavedFileSource,
  verifiedRetainedFilePath,
  restoreSavedFileSource,
  stageExistingFileSource,
} from './saved-file-sources';
import { hashWorkspaceSyncFileOnDisk } from './workspace-sync-blob-cache';
import { parseVerifiedSequenceBytes } from '../shared/parse-sequence-file';
import { HARD_CAP_BYTES } from '../shared/oversized-guard';
import { isDeveloperImportSourcePath } from '../shared/developer-import-sources';
import { developerImportSourceRootsInDb } from './registry-source-eligibility';
import { convertedDirectory } from './track-view-file';
import { syncDirectory } from './fs-durability';
import { assertWorkspaceWriteAllowed } from './workspace-write-admission';

type Workspace = { id: number | null; scope: string };
const missing = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
};

function referenceBinding(
  workspace: Workspace,
  ref: SequenceDocumentRef,
  path: string,
  sha256: string | undefined,
  companion?: FileTrackViewReference['companion']
) {
  const extension = basename(path)
    .toLowerCase()
    .match(/(\.[a-z0-9]{1,12}(?:\.gz)?)$/u)?.[1];
  const binding = trackViewReferenceBindingSchema.parse({
    kind: 'project-file',
    scope: workspace.scope,
    sourceId: sequenceDocumentKey(ref),
    sha256,
    extension,
    ...(companion && { companion }),
  });
  if (binding.kind !== 'project-file') throw Error('Invalid project reference.');
  return binding;
}

function revisionOwner(binding: FileTrackViewReference) {
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        binding.scope,
        binding.sourceId,
        binding.sha256,
        binding.extension,
        ...(binding.companion ? [binding.companion.sha256, binding.companion.extension] : []),
      ])
    )
    .digest('hex');
  return 'view-reference-' + key;
}

function companionMember(binding: FileTrackViewReference): FileTrackViewReference | undefined {
  const { companion, ...owner } = binding;
  return companion && { ...owner, ...companion };
}

const sequenceLengths = new Map<string, number>();

export async function assertSequenceReferenceLength(
  source: { sourcePath: string; binding: FileTrackViewReference },
  chromosomes: readonly { length: number }[]
) {
  const key = source.binding.sha256 + source.binding.extension;
  let length = sequenceLengths.get(key);
  if (length === undefined) {
    if ((await lstat(source.sourcePath)).size > HARD_CAP_BYTES)
      throw Error('This reference requires the indexed viewer.');
    const parsed = await parseVerifiedSequenceBytes(
      await readFile(source.sourcePath),
      'reference' + source.binding.extension,
      source.binding.sha256
    );
    length = parsed.sequence.sequence.length;
    if (sequenceLengths.size >= 256) sequenceLengths.delete(sequenceLengths.keys().next().value!);
    sequenceLengths.set(key, length);
  }
  if (chromosomes.length !== 1 || chromosomes[0].length !== length)
    throw Error('The saved coordinate range does not match the reference sequence length.');
}

export class TrackViewReferenceFiles {
  constructor(
    private readonly db: Database.Database,
    private readonly root: string,
    private readonly blobRoot?: string,
    private readonly personalLibrary = join(dirname(root), 'Track views')
  ) {}

  private async workspace(root: string | undefined, publish = false): Promise<Workspace> {
    if (!root) return { id: null, scope: 'personal' };
    const row = this.db
      .prepare(
        'SELECT id,repo_uuid FROM workspaces WHERE path=? AND archived_at IS NULL AND trashed_at IS NULL'
      )
      .get(resolve(root)) as { id: number; repo_uuid: string | null } | undefined;
    if (!row) throw Error('The reference project is unavailable.');
    if (row.repo_uuid) return { id: row.id, scope: row.repo_uuid };
    const path = join(root, convertedDirectory, 'project-id');
    await canonicalWorkspacePath({ workspaceRoot: root, path, allowMissing: true });
    const stat = await lstat(path).catch(missing);
    if (stat && (!stat.isFile() || stat.size !== 64))
      throw Error('Invalid reference project identity.');
    const saved = stat && (await readFile(path, 'utf8'));
    if (saved !== undefined && !/^[a-f0-9]{64}$/.test(saved))
      throw Error('Invalid reference project identity.');
    const scope =
      saved ??
      createHash('sha256')
        .update(JSON.stringify([this.db.name, row.id, resolve(root)]))
        .digest('hex');
    if (publish && !saved) {
      assertWorkspaceWriteAllowed(this.db, [path]);
      try {
        await writeWorkspaceTextFileAtomicInMain(
          {
            workspaceRoot: root,
            path,
            content: scope,
            artifactNoun: 'reference project identity',
            mode: 'create',
          },
          { durable: true }
        );
      } catch (error) {
        if ((await readFile(path, 'utf8').catch(missing)) !== scope) throw error;
      }
    }
    return { id: row.id, scope };
  }

  private async location(
    root: string | undefined,
    workspaceId: number | null,
    ref: SequenceDocumentRef
  ) {
    if (ref.kind === 'indexed-sequence') throw Error('Expected a file reference.');
    const rows = this.db
      .prepare(
        "SELECT relative_path,path FROM catalog_entity_files WHERE workspace_id IS ? AND entity_id=? AND status='current'"
      )
      .all(workspaceId, sequenceDocumentKey(ref)) as {
      relative_path: string | null;
      path: string;
    }[];
    if (rows.length > 1) throw Error('The reference file has ambiguous catalog locations.');
    const catalog = rows[0];
    if (
      !catalog &&
      ref.kind === 'import-source-sequence' &&
      !isDeveloperImportSourcePath(ref.sourcePath, developerImportSourceRootsInDb(this.db))
    )
      throw Error('The import preview does not own an admitted reference file.');
    const path = catalog
      ? catalog.relative_path && root
        ? join(root, catalog.relative_path)
        : catalog.path
      : root && ref.kind === 'managed-sequence'
        ? ref.packageRoot
        : root && ref.kind === 'import-source-sequence'
          ? ref.sourcePath
          : undefined;
    if (!path) throw Error('The reference has no current file in its project.');
    if (ref.kind === 'import-source-sequence' && resolve(ref.sourcePath) !== resolve(path))
      throw Error('The source path does not match the catalog reference.');
    await canonicalWorkspacePath({ workspaceRoot: root ?? dirname(path), path });
    return sequencePackageRootForMetaPath(path) ?? path;
  }

  private async packageDocument(root: string, path: string, ref: SequenceDocumentRef) {
    for (const marker of sequencePackageMetaPaths(path)) {
      await canonicalWorkspacePath({ workspaceRoot: root, path: marker, allowMissing: true });
      const text = await readFile(marker, 'utf8').catch(missing);
      if (text === undefined) continue;
      const document = parseSequencePackageDocument(text);
      if (document.id !== sequenceDocumentKey(ref))
        throw Error('The package belongs to a different reference.');
      return document;
    }
    throw Error('The reference package metadata is unavailable.');
  }

  async capture(
    root: string | undefined,
    ref: SequenceDocumentRef,
    proof?: Extract<TrackViewFileProof, { sourcePath: string }>
  ): Promise<FileTrackViewReference> {
    const ws = await this.workspace(root);
    let path = await this.location(root, ws.id, ref);
    const isDirectory = (await lstat(path)).isDirectory();
    if (ref.kind === 'managed-sequence' && !isDirectory)
      throw Error('A managed reference requires its sequence package.');
    if (isDirectory) {
      const document = await this.packageDocument(root ?? path, path, ref);
      path = join(path, document.product.file);
    }
    await canonicalWorkspacePath({ workspaceRoot: root ?? dirname(path), path });
    if (!(await lstat(path)).isFile()) throw Error('The reference source must be a regular file.');
    if (proof && resolve(path) !== resolve(proof.sourcePath))
      throw Error('The displayed reference no longer occupies this location.');
    let digest: string | undefined;
    const stage = await stageExistingFileSource(
      this.db,
      path,
      proof?.sha256,
      this.blobRoot,
      (sha) => {
        digest = sha;
      }
    );
    let companion: FileTrackViewReference['companion'];
    let retainCompanion: Awaited<ReturnType<typeof stageExistingFileSource>> | undefined;
    if (isGffReference(path)) {
      const stem = path.replace(/\.gff3?(?:\.gz)?$/iu, '');
      for (const extension of fastaCompanionSuffixes) {
        const candidate = stem + extension;
        if (!(await lstat(candidate).catch(missing))) continue;
        await canonicalWorkspacePath({ workspaceRoot: root ?? dirname(path), path: candidate });
        if (!(await lstat(candidate)).isFile())
          throw Error('Expected a regular companion FASTA file.');
        retainCompanion = await stageExistingFileSource(
          this.db,
          candidate,
          undefined,
          this.blobRoot,
          (sha256) => {
            companion = { sha256, extension };
          }
        );
        break;
      }
      if (!companion) throw Error('The GFF reference requires its companion FASTA.');
    }
    const binding = referenceBinding(ws, ref, path, digest, companion);
    this.db.transaction(() => {
      stage({ workspaceId: ws.id, entityId: revisionOwner(binding) });
      const member = companionMember(binding);
      if (member && retainCompanion)
        retainCompanion({ workspaceId: ws.id, entityId: revisionOwner(member) });
    })();
    return binding;
  }

  private async historicalSource(
    root: string | undefined,
    ref: SequenceDocumentRef,
    sessionId?: string
  ) {
    if (ref.kind !== 'managed-sequence' || !sessionId)
      throw Error(
        'This older view has no recorded reference revision. Its original file is preserved.'
      );
    const ws = await this.workspace(root);
    const packageRoot = await this.location(root, ws.id, ref);
    const document = await this.packageDocument(root ?? packageRoot, packageRoot, ref);
    const runs = (document.evidenceRuns ?? []).filter(
      (r) => r.sessionId === sessionId && r.status === 'completed'
    );
    if (new Set(runs.map((r) => r.reference.artifact.sha256)).size !== 1)
      throw Error('The recorded alignment does not establish a unique reference revision.');
    const revision = runs[0].reference.artifact;
    const path = join(packageRoot, revision.path);
    await canonicalWorkspacePath({ workspaceRoot: packageRoot, path });
    const binding = referenceBinding(ws, ref, path, revision.sha256.replace(/^sha256:/, ''));
    return { binding, path, workspaceId: ws.id };
  }

  async historical(root: string | undefined, ref: SequenceDocumentRef, sessionId?: string) {
    const { binding, path, workspaceId } = await this.historicalSource(root, ref, sessionId);
    await captureSavedFileSource(this.db, {
      workspaceId,
      entityId: revisionOwner(binding),
      path,
      expectedSha256: binding.sha256,
      blobRoot: this.blobRoot,
    });
    return binding;
  }

  private async materialize(
    boundary: string,
    path: string,
    binding: FileTrackViewReference,
    workspaceId: number | null,
    revisionId: string
  ) {
    await canonicalWorkspacePath({ workspaceRoot: boundary, path, allowMissing: true });
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const present = await lstat(path).catch(missing);
    if (!present) {
      const temp = path + '.' + randomUUID();
      try {
        await restoreSavedFileSource(this.db, {
          workspaceId,
          entityId: revisionOwner(binding),
          revisionId,
          destination: temp,
          blobRoot: this.blobRoot,
        });
        await chmod(temp, 0o400);
        await link(temp, path).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      } finally {
        await rm(temp, { force: true });
      }
      for (let parent = dirname(path); ; parent = dirname(parent)) {
        await syncDirectory(parent);
        if (parent === boundary) break;
      }
    }
    await this.verify(path, binding);
  }

  private retainedRevision(workspaceId: number | null, binding: FileTrackViewReference) {
    return this.db
      .prepare(
        `SELECT id FROM retained_file_source_revisions
      WHERE workspace_id IS ? AND entity_id=? AND status='committed' AND json_array_length(manifest_json,'$.members')=1
      AND json_extract(manifest_json,'$.members[0].kind')='file' AND json_extract(manifest_json,'$.members[0].sha256')=?
      ORDER BY rowid DESC LIMIT 1`
      )
      .get(workspaceId, revisionOwner(binding), binding.sha256) as { id: string } | undefined;
  }

  async inspect(
    root: string | undefined,
    ref: SequenceDocumentRef,
    binding?: FileTrackViewReference,
    sessionId?: string
  ) {
    if (!binding) {
      const historical = await this.historicalSource(root, ref, sessionId);
      await this.verify(historical.path, historical.binding);
      return { binding: historical.binding, sourcePath: historical.path };
    }
    const cacheDirectory = this.cacheDirectory(binding);
    const member = companionMember(binding);
    if (member) await this.inspectMember(root, member, cacheDirectory);
    return this.inspectMember(root, binding, cacheDirectory);
  }

  private cacheDirectory(binding: FileTrackViewReference) {
    return binding.companion
      ? join(this.root, binding.companion.sha256, binding.sha256)
      : join(this.root, binding.sha256);
  }

  private async inspectMember(
    root: string | undefined,
    binding: FileTrackViewReference,
    cacheDirectory: string
  ) {
    const workspace = await this.workspace(root);
    if (workspace.scope !== binding.scope)
      throw Error('This reference belongs to another project.');
    const entityId = revisionOwner(binding);
    const filename = 'reference' + binding.extension;
    const directory = root ?? this.personalLibrary;
    const portable = join(directory, convertedDirectory, 'references', entityId, filename);
    const path = join(cacheDirectory, filename);
    const revision = this.retainedRevision(workspace.id, binding);
    if (!revision) {
      await canonicalWorkspacePath({
        workspaceRoot: directory,
        path: portable,
        allowMissing: true,
      });
      await this.verify(portable, binding);
    }
    const cached = await lstat(path).catch(missing);
    if (cached) {
      await canonicalWorkspacePath({ workspaceRoot: this.root, path });
      await this.verify(path, binding);
      return { binding, sourcePath: path };
    }
    const sourcePath = revision
      ? await verifiedRetainedFilePath(this.db, {
          workspaceId: workspace.id,
          entityId,
          revisionId: revision.id,
          expectedSha256: binding.sha256,
          blobRoot: this.blobRoot,
        })
      : portable;
    return { binding, sourcePath };
  }

  private async verify(path: string, binding: FileTrackViewReference) {
    if (
      !(await lstat(path)).isFile() ||
      (await hashWorkspaceSyncFileOnDisk(path)).sha256 !== binding.sha256
    )
      throw Error('The retained reference failed content verification.');
  }

  async resolve(root: string | undefined, binding: FileTrackViewReference, publish = false) {
    const cacheDirectory = this.cacheDirectory(binding);
    const member = companionMember(binding);
    if (member) await this.resolveMember(root, member, publish, cacheDirectory);
    return this.resolveMember(root, binding, publish, cacheDirectory);
  }

  private async resolveMember(
    root: string | undefined,
    binding: FileTrackViewReference,
    publish: boolean,
    cacheDirectory: string
  ) {
    const workspace = await this.workspace(root, publish);
    if (workspace.scope !== binding.scope)
      throw Error('This reference belongs to another project.');
    const entityId = revisionOwner(binding);
    const filename = 'reference' + binding.extension;
    const portableRoot = root ?? this.personalLibrary;
    if (!root) await mkdir(portableRoot, { recursive: true });
    const portable = join(portableRoot, convertedDirectory, 'references', entityId, filename);
    let revision = this.retainedRevision(workspace.id, binding);
    if (!revision) {
      await canonicalWorkspacePath({
        workspaceRoot: portableRoot,
        path: portable,
        allowMissing: true,
      });
      if (!(await lstat(portable).catch(missing))?.isFile())
        throw Error(
          'The original reference revision is unavailable. Restore the project reference files before opening this view.'
        );
      revision = await captureSavedFileSource(this.db, {
        workspaceId: workspace.id,
        entityId,
        path: portable,
        expectedSha256: binding.sha256,
        blobRoot: this.blobRoot,
      });
    }
    if (publish) {
      assertWorkspaceWriteAllowed(this.db, [portable]);
      await this.materialize(resolve(portableRoot), portable, binding, workspace.id, revision.id);
    }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const path = join(cacheDirectory, filename);
    await this.materialize(resolve(this.root), path, binding, workspace.id, revision.id);
    return { kind: 'project-file' as const, sourcePath: path, binding };
  }
}

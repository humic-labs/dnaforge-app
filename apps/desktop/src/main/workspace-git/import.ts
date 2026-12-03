import {
  prepareSourceDocumentPackage,
  sourceDocumentFamily,
} from '../source-document-package-store';
import { importSourceDocumentPackage } from './source-document-promotion';
import { tmpdir } from 'node:os';
import { MOLECULAR_DOCUMENT_SUFFIX, parseMolecularDocument } from '../../shared/molecular-document';
import { MolecularDocumentLibrary } from '../molecular-document-library';
import { randomUUID } from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { isBundledSampleWorkspaceOriginPath } from '../../shared/sample-workspace-ipc';
import {
  LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES,
  MANAGED_WORKSPACE_MARKER,
  type ImportContentRequest,
  type ImportFileRequest,
  type ImportFileAsWorkspaceRequest,
  type ImportFileResult,
  type ImportManagedWorkspaceResult,
  type ManagedWorkspaceLargeFile,
  type ManagedWorkspaceLargeFilePolicy,
} from '../../shared/workspace-git-types';
import {
  commitAllIfDirty,
  commitPathsIfDirty,
  initManagedRepo,
  withManagedWorkspaceMutationLock,
} from './index';
import {
  existingPlasmidPackageRootForProduct,
  isConstructSequenceFile,
  materializeImportedSequencePackages,
} from './sequence-package-import';
import {
  collectPlasmidPackageGitFiles,
  convertTreeToPlasmidPackages,
  type ConvertTreeResult,
} from './convert-tree-to-packages';
import {
  isSequencePackageMetaPath,
  parseSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../db/sequence-package';
import { writeTextFileAtomicInMain } from '../text-file-atomic';
import { assertPhysicalWriteDestination } from './package-member-boundary';
import { DEFAULT_PROJECT_DISPLAY_NAME } from '../../shared/first-project';
import {
  rememberOriginalDefaultProject,
  resolveOriginalDefaultProject,
} from '../original-default-project';
import { findKnownWorkspaceRoot } from './known-workspace-scope';
import { benchlingProjectionLayoutPolicy } from './benchling-projection-layout';
import { assertIndependentWorkImport, isWorkImportCandidate } from '../work-task-import';
import { admitProjectRootInMain } from '../project-filesystem-authority';
import { isPathInsideBoundary } from '../../shared/path-boundary';
import { workspaceMutationRootIdentity } from '../workspace-sync-mutation-lease';

export {
  MANAGED_WORKSPACE_MARKER,
  type ImportManagedWorkspaceResult,
} from '../../shared/workspace-git-types';

import {
  assertExpectedSourceDigest,
  assertKnownImportDestination,
  findManagedRepoRoot,
  initializeEmptyManagedWorkspaceRepo,
  physicalFileIdentity,
  requiredGitFilesForProducts,
  retainImportedPackages,
  sequenceRootsFromPackageFiles,
  unlinkIfIdentityMatches,
  validatedExpectedRelPath,
  type ImportFileIntoWorkspaceDeps,
  type ImportManagedWorkspaceDeps,
  type ImportProgressUpdate,
  type PhysicalFileIdentity,
  type QuickLookPackageImportDeps,
  type QuickLookWorkspacePreparationDeps,
} from './import-modules/fs-primitives';
import {
  importSequenceContentIntoWorkspaceRoot,
  runNativeSequenceContentImport,
} from './import-modules/native-sequence-import-transaction';
import {
  activatePreparedQuickLookDestinationWorkspace,
  discardPreparedQuickLookDestinationWorkspace,
  importQuickLookGenerationIntoWorkspaceRoot,
  importQuickLookPackageIntoWorkspaceRoot,
  prepareQuickLookDestinationWorkspace,
  recoverQuickLookDestinationWorkspaces,
  recoverQuickLookPackagePromotions,
} from './import-modules/quick-look-journals';
import { copyTree, findLargeWorkspaceFiles, scanImportTree } from './import-modules/tree-ops';

export type {
  ImportFileIntoWorkspaceDeps,
  ImportManagedWorkspaceDeps,
  ImportProgressUpdate,
  QuickLookPackageImportDeps,
  QuickLookWorkspacePreparationDeps,
};
export {
  activatePreparedQuickLookDestinationWorkspace,
  discardPreparedQuickLookDestinationWorkspace,
  findLargeWorkspaceFiles,
  importQuickLookGenerationIntoWorkspaceRoot,
  importQuickLookPackageIntoWorkspaceRoot,
  importSequenceContentIntoWorkspaceRoot,
  prepareQuickLookDestinationWorkspace,
  recoverQuickLookDestinationWorkspaces,
  recoverQuickLookPackagePromotions,
};

interface WorkspaceRow {
  id: number;
  name: string;
  path: string;
  repo_uuid: string | null;
  origin_path: string | null;
  created_at: number;
}

export async function importIntoManagedWorkspaceRepo(
  sourcePath: string,
  deps: ImportManagedWorkspaceDeps
): Promise<ImportManagedWorkspaceResult> {
  const { db, managedRootDir } = deps;
  const commitManagedChanges = deps.commitAllIfDirty ?? commitAllIfDirty;
  const largeFileThresholdBytes =
    deps.largeFileThresholdBytes ?? LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES;
  const originPath = await realpath(sourcePath);
  const sourceStat = await stat(originPath);
  if (!sourceStat.isDirectory()) {
    throw new Error(`Cannot mount a non-directory as a workspace: ${sourcePath}`);
  }
  if (isPathInsideBoundary(originPath, workspaceMutationRootIdentity(managedRootDir)))
    await admitProjectRootInMain(originPath, { db, managedRootDir });

  const existing = db
    .prepare(
      `SELECT id, name, path, repo_uuid, origin_path, created_at
       FROM workspaces WHERE (origin_path = ? OR path = ?) AND repo_uuid IS NOT NULL`
    )
    .get(originPath, originPath) as WorkspaceRow | undefined;
  if (existing?.repo_uuid && existsSync(join(existing.path, '.git'))) {
    const projectionLayoutPolicy = await benchlingProjectionLayoutPolicy(
      existing.path,
      existing.repo_uuid
    );
    if (projectionLayoutPolicy === 'locked') {
      throw new Error(
        'Benchling migration project is locked and cannot be opened as a normal project.'
      );
    }
    let unconverted: Array<{ relPath: string; reason: string }> = [];
    if (projectionLayoutPolicy === 'ordinary') {
      await withManagedWorkspaceMutationLock(existing.path, async () => {
        let convertedCount = 0;
        let requiredGitFiles: string[] = [];
        let conversionCompleted = false;
        try {
          const conversion = await convertTreeToPlasmidPackages(existing.path);
          unconverted = unconvertedSequenceFiles(existing.path, conversion);
          convertedCount = conversion.converted;
          requiredGitFiles = conversion.requiredGitFiles;
          conversionCompleted = true;
        } catch (err) {
          console.warn(
            '[importWorkspace] reused a managed workspace but could not package it:',
            err
          );
        }
        await retainImportedPackages(
          deps,
          existing.path,
          sequenceRootsFromPackageFiles(requiredGitFiles)
        );
        if (conversionCompleted) {
          const commitOid = await commitManagedChanges(
            existing.path,
            'Convert sequences to plasmid packages',
            { forceInclude: requiredGitFiles }
          );
          if (convertedCount > 0 && !commitOid) {
            throw new Error(
              'Converted sequences to plasmid packages, but Git created no commit for the managed workspace.'
            );
          }
        }
      });
    }
    db.prepare(
      `UPDATE workspaces SET last_opened_at = ?, archived_at = NULL, trashed_at = NULL WHERE id = ?`
    ).run(Date.now(), existing.id);
    return {
      workspaceUuid: existing.repo_uuid,
      repoPath: existing.path,
      displayName: existing.name,
      originPath,
      createdAt: existing.created_at,
      reused: true,
      largeFilePolicy: deps.largeFilePolicy ?? 'copy',
      largeFiles: [],
      symlinkedLargeFiles: [],
      ...(unconverted.length > 0 ? { unconvertedSequenceFiles: unconverted } : {}),
    };
  }

  const scan = await scanImportTree(originPath, largeFileThresholdBytes, true);
  const largeFiles = scan.largeFiles;
  const largeFilePolicy = await selectLargeFilePolicy(largeFiles, deps, largeFileThresholdBytes);
  if (largeFilePolicy === 'cancel') {
    throw new Error('Project import canceled.');
  }

  const workspaceUuid = randomUUID();
  const repoPath = join(managedRootDir, workspaceUuid, 'repo');
  const displayName = deps.displayName || basename(originPath) || DEFAULT_PROJECT_DISPLAY_NAME;
  const createdAt = Date.now();

  const progress = { filesCopied: 0, bytesCopied: 0 };
  deps.onProgress?.({
    status: 'copying',
    filesCopied: 0,
    totalFiles: scan.totalFiles,
    bytesCopied: 0,
    totalBytes: scan.totalBytes,
  });

  await mkdir(repoPath, { recursive: true });
  const copyResult = await copyTree(originPath, repoPath, {
    rootPath: originPath,
    largeFileThresholdBytes,
    largeFilePolicy,
    onProgress: deps.onProgress,
    progress,
    totalFiles: scan.totalFiles,
    totalBytes: scan.totalBytes,
  });
  await assignIndependentSequencePackageIdentities(db, repoPath);

  let requiredGitFiles: string[] = [];
  let unconvertedFiles: ReturnType<typeof unconvertedSequenceFiles> = [];
  try {
    const conversion = await convertTreeToPlasmidPackages(repoPath);
    requiredGitFiles = conversion.requiredGitFiles;
    unconvertedFiles = unconvertedSequenceFiles(repoPath, conversion);
    if (conversion.failures.length > 0) {
      console.warn(
        `[importWorkspace] ${conversion.failures.length} file(s) could not be packaged:`,
        conversion.failures
      );
    }
  } catch (err) {
    console.warn('[importWorkspace] copied the tree but could not package its sequences:', err);
  }

  deps.onProgress?.({
    status: 'finalizing',
    filesCopied: scan.totalFiles,
    totalFiles: scan.totalFiles,
    bytesCopied: scan.totalBytes,
    totalBytes: scan.totalBytes,
  });
  await writeFile(
    join(repoPath, MANAGED_WORKSPACE_MARKER),
    `${JSON.stringify({ schema: 1, workspaceUuid, originPath, importedAt: createdAt }, null, 2)}\n`,
    'utf8'
  );
  await initManagedRepo(repoPath);
  await commitManagedChanges(repoPath, 'Initial import', {
    forceInclude: requiredGitFiles,
  });

  db.prepare(
    `INSERT INTO workspaces (name, path, repo_uuid, origin_path, created_at, last_opened_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       repo_uuid = excluded.repo_uuid,
       origin_path = excluded.origin_path,
       last_opened_at = excluded.last_opened_at`
  ).run(displayName, repoPath, workspaceUuid, originPath, createdAt, createdAt);

  await retainImportedPackages(deps, repoPath, sequenceRootsFromPackageFiles(requiredGitFiles));
  return {
    workspaceUuid,
    repoPath,
    displayName,
    originPath,
    createdAt,
    reused: false,
    largeFilePolicy,
    largeFiles,
    symlinkedLargeFiles: copyResult.symlinkedLargeFiles,
    ...(unconvertedFiles.length > 0 ? { unconvertedSequenceFiles: unconvertedFiles } : {}),
  };
}

async function assignIndependentSequencePackageIdentities(
  db: Database.Database,
  repoPath: string
): Promise<void> {
  const known = db.prepare(
    'SELECT 1 FROM catalog_entities WHERE id = ? UNION ALL SELECT 1 FROM lims_entity WHERE id = ?'
  );
  const metaPaths = (await collectPlasmidPackageGitFiles(repoPath)).filter(
    isSequencePackageMetaPath
  );
  for (const path of metaPaths) {
    const document = parseSequencePackageDocument(await readFile(path, 'utf8'));
    if (!known.get(document.id, document.id)) continue;
    await writeTextFileAtomicInMain({
      path,
      content: serializeSequencePackageDocument({ ...document, id: randomUUID() }),
    });
  }
}

function unconvertedSequenceFiles(
  repoPath: string,
  conversion: Pick<ConvertTreeResult, 'skippedDetails' | 'failures'>
): Array<{ relPath: string; reason: string }> {
  const relPath = (path: string) => relative(repoPath, path).split(sep).join('/');
  return [
    ...conversion.skippedDetails.map(({ path, reason }) => ({ relPath: relPath(path), reason })),
    ...conversion.failures.map(({ path, message }) => ({
      relPath: relPath(path),
      reason: message,
    })),
  ];
}

async function selectLargeFilePolicy(
  largeFiles: ManagedWorkspaceLargeFile[],
  deps: ImportManagedWorkspaceDeps,
  thresholdBytes: number
): Promise<ManagedWorkspaceLargeFilePolicy | 'cancel'> {
  if (largeFiles.length === 0) return 'copy';
  if (deps.largeFilePolicy) return deps.largeFilePolicy;
  if (deps.resolveLargeFilePolicy) return deps.resolveLargeFilePolicy(largeFiles, thresholdBytes);
  return 'copy';
}

function validateExactFileImport(request: ImportFileAsWorkspaceRequest): void {
  if (request.preserveOriginal && !/^[a-f0-9]{64}$/.test(request.expectedSourceSha256 ?? '')) {
    throw new Error('Reopen the file to import the same bytes shown in its preview.');
  }
}

export function isSourceDocumentImport(
  request: ImportFileRequest,
  sourcePath = request.sourcePath
) {
  const family = sourceDocumentFamily(sourcePath);
  const explicitDnaRegistration =
    family === 'fasta' &&
    !request.preserveOriginal &&
    Boolean(request.expectedSourceSha256 || request.confirmedDnaSourceSha256);
  return Boolean(family && !explicitDnaRegistration);
}

async function importTypedProjectFile(
  request: ImportFileAsWorkspaceRequest,
  targetRoot: string | null,
  deps: ImportFileIntoWorkspaceDeps,
  replacePath?: string
) {
  const sourcePath = await realpath(request.sourcePath);
  const familyId = sourceDocumentFamily(sourcePath);
  if (!familyId) throw new Error('This format has no source document package.');
  const staging = await mkdtemp(join(tmpdir(), 'dnaforge-doc-import-'));
  try {
    const captured = await prepareSourceDocumentPackage(staging, { familyId, sourcePath });
    if (request.expectedSourceSha256 && request.expectedSourceSha256 !== captured.sha256)
      throw new Error('The selected file changed after preview. Reopen the original file.');
    if (
      replacePath &&
      targetRoot &&
      familyId === 'structure' &&
      replacePath.endsWith(MOLECULAR_DOCUMENT_SUFFIX)
    ) {
      if (captured.presentation !== 'molecular-document')
        throw new Error(
          'These coordinates exceed the editable molecular document limit. Keep both to save the coordinate asset.'
        );
      const owner = await findKnownWorkspaceRoot(targetRoot, deps);
      if (!owner) throw new Error('Choose a known project destination.');
      const library = new MolecularDocumentLibrary({
        db: () => deps.db,
        mutationLease: deps.mutationLease,
      });
      const destination = { workspaceRoot: owner, path: replacePath };
      const previous = await library.read(destination);
      const next = parseMolecularDocument(await readFile(captured.entryPath, 'utf8'));
      const entry = next.history[0];
      await library.save({
        destination,
        expectedRevision: previous.revision,
        document: {
          ...previous.document,
          currentReferenceId: entry.referenceId,
          history: [
            ...previous.document.history,
            {
              ...entry,
              snapshot: {
                ...entry.snapshot,
                presentation: { ...entry.snapshot.presentation, id: previous.document.id },
                source: { source: 'file', sourceId: 'sha256:' + captured.sha256 },
              },
            },
          ],
        },
      });
      const repoRoot = findManagedRepoRoot(owner);
      const committed = repoRoot
        ? (await commitPathsIfDirty(repoRoot, 'Update molecular coordinates', {
            paths: [relative(repoRoot, replacePath).split(sep).join('/')],
          })) !== null
        : false;
      return {
        destPath: replacePath,
        relPath: relative(targetRoot, replacePath),
        committed,
        replaced: true,
        packageProductPaths: [replacePath],
        workspaceRoot: owner,
        createdWorkspaceName: null,
        workspaceUuid: undefined,
      };
    }
    if (replacePath)
      throw new Error(
        'This destination cannot be replaced by this document type. Keep both documents or choose a compatible project location.'
      );
    return await importSourceDocumentPackage(
      staging,
      captured.packageId,
      targetRoot,
      deps,
      undefined,
      true
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function importFileIntoWorkspaceRoot(
  request: ImportFileRequest,
  deps: ImportFileIntoWorkspaceDeps
): Promise<ImportFileResult> {
  const { db, managedRootDir } = deps;

  validateExactFileImport(request);
  if (request.preserveOriginal && request.dedup && request.dedup.mode !== 'keep-both')
    throw new Error('An original file import requires its own destination.');

  const realSource = await realpath(request.sourcePath);
  const sourceStat = await stat(realSource);
  if (!sourceStat.isFile()) {
    throw new Error(`Cannot import a non-file as a workspace file: ${request.sourcePath}`);
  }

  const realTarget = await realpath(request.targetRoot);
  const targetStat = await stat(realTarget);
  if (!targetStat.isDirectory()) {
    throw new Error(`Import target is not a directory: ${request.targetRoot}`);
  }

  await assertKnownImportDestination(request.targetRoot, { db, managedRootDir });

  const base = basename(realSource);
  const ext = extname(base);
  const stem = ext ? base.slice(0, base.length - ext.length) : base;
  const dedupMode = request.dedup?.mode;
  const expectedRelPath = validatedExpectedRelPath(
    request.targetRoot,
    request.dedup?.expectedRelPath
  );

  if (dedupMode === 'skip') {
    await assertExpectedSourceDigest(realSource, request.expectedSourceSha256);
    const rel = expectedRelPath ?? base;
    return {
      destPath: join(request.targetRoot, rel),
      relPath: rel,
      committed: false,
      skipped: true,
    };
  }

  const family = sourceDocumentFamily(realSource);
  if (isSourceDocumentImport(request, realSource)) {
    const replacement =
      dedupMode === 'replace' ? join(request.targetRoot, expectedRelPath ?? base) : undefined;
    if (
      !(
        family === 'fasta' &&
        replacement &&
        (await existingPlasmidPackageRootForProduct(replacement))
      )
    ) {
      const imported = await importTypedProjectFile(request, request.targetRoot, deps, replacement);
      return { ...imported, relPath: relative(request.targetRoot, imported.destPath) };
    }
  }

  if (isWorkImportCandidate(realSource))
    assertIndependentWorkImport(realSource, await readFile(realSource, 'utf8'));

  let relPath: string;
  let destPath: string;
  let replaced = false;
  let packageProductPaths: string[] | undefined;
  let materializedDuringReplace = false;

  if (dedupMode === 'replace') {
    relPath = expectedRelPath ?? base;
    destPath = join(request.targetRoot, relPath);
    await assertPhysicalWriteDestination(request.targetRoot, destPath);
    const overwritePackageRoot = await existingPlasmidPackageRootForProduct(destPath);
    if (overwritePackageRoot) {
      await retainImportedPackages(deps, request.targetRoot, [overwritePackageRoot]);
      const looseImport = join(request.targetRoot, `.${stem}.import-${randomUUID()}${ext}`);
      let looseImportIdentity: PhysicalFileIdentity | undefined;
      try {
        await copyFile(realSource, looseImport, fsConstants.COPYFILE_EXCL);
        looseImportIdentity = await physicalFileIdentity(looseImport);
        await assertExpectedSourceDigest(looseImport, request.expectedSourceSha256);
        const materialized = await materializeImportedSequencePackages(looseImport, undefined, {
          overwritePackageRoot,
          expectedSourceSha256: request.expectedSourceSha256,
          confirmedDnaSourceSha256: request.confirmedDnaSourceSha256,
          confirmedNucleicAcid: request.confirmedNucleicAcid,
        });
        const [first] = materialized.packages;
        if (!materialized.converted || !first) {
          throw new Error(
            materialized.skippedReason ??
              'The replacement could not be represented as one plasmid package product.'
          );
        }
        destPath = first.productPath;
        relPath = relative(request.targetRoot, first.productPath);
        packageProductPaths = materialized.packages.map((pkg) => pkg.productPath);
        materializedDuringReplace = true;
      } catch (err) {
        if (looseImportIdentity) {
          await unlinkIfIdentityMatches(looseImport, looseImportIdentity).catch(() => {});
        }
        throw err;
      }
    } else {
      const tmpDest = join(request.targetRoot, `.${stem}.import-${randomUUID()}${ext}.tmp`);
      let tmpDestIdentity: PhysicalFileIdentity | undefined;
      try {
        await copyFile(realSource, tmpDest, fsConstants.COPYFILE_EXCL);
        tmpDestIdentity = await physicalFileIdentity(tmpDest);
        await assertExpectedSourceDigest(tmpDest, request.expectedSourceSha256);
        await rename(tmpDest, destPath);
      } catch (err) {
        if (tmpDestIdentity) {
          await unlinkIfIdentityMatches(tmpDest, tmpDestIdentity).catch(() => {});
        }
        throw err;
      }
    }
    replaced = true;
  } else {
    relPath = base;
    destPath = join(request.targetRoot, relPath);
    for (let n = 1; ; n += 1) {
      let copiedIdentity: PhysicalFileIdentity | undefined;
      try {
        await copyFile(realSource, destPath, fsConstants.COPYFILE_EXCL);
        copiedIdentity = await physicalFileIdentity(destPath);
        await assertExpectedSourceDigest(destPath, request.expectedSourceSha256);
        break;
      } catch (err) {
        if (copiedIdentity) {
          try {
            await unlinkIfIdentityMatches(destPath, copiedIdentity);
          } catch (cleanupError) {
            throw new AggregateError(
              [err, cleanupError],
              `The changed sequence copy was rejected but could not be removed from "${destPath}".`
            );
          }
          throw err;
        }
        if ((err as NodeJS.ErrnoException)?.code === 'EEXIST' && n <= 1000) {
          relPath = `${stem} (${n})${ext}`;
          destPath = join(request.targetRoot, relPath);
          continue;
        }
        throw err;
      }
    }
  }

  if (!materializedDuringReplace && !request.preserveOriginal) {
    const copiedIdentity = await physicalFileIdentity(destPath);
    try {
      const materialized = await materializeImportedSequencePackages(destPath, undefined, {
        expectedSourceSha256: request.expectedSourceSha256,
        confirmedDnaSourceSha256: request.confirmedDnaSourceSha256,
        confirmedNucleicAcid: request.confirmedNucleicAcid,
      });
      const [first] = materialized.packages;
      if (materialized.converted && first) {
        destPath = first.productPath;
        relPath = relative(request.targetRoot, first.productPath);
        packageProductPaths = materialized.packages.map((pkg) => pkg.productPath);
      } else if (request.expectedSourceSha256) {
        throw new Error(
          materialized.skippedReason ??
            'The confirmed DNA sequence could not be materialized as an authoritative package.'
        );
      }
    } catch (err) {
      if (request.expectedSourceSha256) {
        await unlinkIfIdentityMatches(destPath, copiedIdentity).catch(() => {});
        throw err;
      }
      console.warn(`[importFile] imported ${relPath} but could not package it:`, err);
    }
  }

  let committed = false;
  const repoRoot = findManagedRepoRoot(request.targetRoot);
  if (repoRoot) {
    try {
      const oid = await commitAllIfDirty(repoRoot, `Import ${relPath}`, {
        forceInclude: requiredGitFilesForProducts(packageProductPaths),
      });
      committed = oid !== null;
    } catch (err) {
      console.warn(`[importFile] copied ${relPath} but commit failed (will reconcile later):`, err);
    }
  }

  await retainImportedPackages(
    deps,
    request.targetRoot,
    (packageProductPaths ?? []).map((path) => dirname(path))
  );
  return {
    destPath,
    relPath,
    committed,
    ...(replaced ? { replaced: true } : {}),
    ...(packageProductPaths ? { packageProductPaths } : {}),
  };
}

export async function importContentIntoWorkspaceRoot(
  request: ImportContentRequest,
  deps: ImportFileIntoWorkspaceDeps
): Promise<ImportFileResult> {
  const { db, managedRootDir } = deps;
  if (request.contentBytes == null && request.content == null) {
    throw new Error(
      'importContentIntoWorkspaceRoot: neither content nor contentBytes was provided.'
    );
  }

  const realTarget = await realpath(request.targetRoot);
  const targetStat = await stat(realTarget);
  if (!targetStat.isDirectory()) {
    throw new Error(`Import target is not a directory: ${request.targetRoot}`);
  }

  await assertKnownImportDestination(request.targetRoot, { db, managedRootDir });

  const base = basename(request.fileName.replace(/\\/g, '/')).trim() || 'sequence.gb';
  const ext = extname(base);
  const stem = ext ? base.slice(0, base.length - ext.length) : base;
  const dedupMode = request.dedup?.mode;
  const expectedRelPath = validatedExpectedRelPath(
    request.targetRoot,
    request.dedup?.expectedRelPath
  );

  if (dedupMode === 'skip') {
    const rel = expectedRelPath ?? base;
    return {
      destPath: join(request.targetRoot, rel),
      relPath: rel,
      committed: false,
      skipped: true,
    };
  }

  if (isWorkImportCandidate(base)) {
    const text = request.contentBytes
      ? Buffer.from(request.contentBytes).toString('utf8')
      : request.content!;
    assertIndependentWorkImport(base, text);
  }

  if (request.content !== undefined && isConstructSequenceFile(base)) {
    const nativeResult = await runNativeSequenceContentImport(
      {
        targetRoot: request.targetRoot,
        relativePath: base,
        content: request.content,
      },
      deps,
      {
        collisionPolicy: dedupMode === 'replace' ? 'replace' : 'keep-both',
        requireConverted: false,
        reportCommitFailure: false,
        ...(dedupMode === 'replace' && expectedRelPath
          ? { replacementRelPath: expectedRelPath }
          : {}),
      }
    );
    if (nativeResult.kind !== 'imported') {
      throw new Error(`${nativeResult.code}: ${nativeResult.error}`);
    }
    return {
      destPath: nativeResult.destPath,
      relPath: nativeResult.relPath,
      committed: nativeResult.committed,
      ...(nativeResult.replaced ? { replaced: true } : {}),
      ...(nativeResult.packageProductPaths.length > 0
        ? { packageProductPaths: nativeResult.packageProductPaths }
        : {}),
    };
  }

  let relPath: string;
  let destPath: string;
  let replaced = false;
  let packageProductPaths: string[] | undefined;
  let materializedDuringReplace = false;

  if (dedupMode === 'replace') {
    relPath = expectedRelPath ?? base;
    destPath = join(request.targetRoot, relPath);
    await assertPhysicalWriteDestination(request.targetRoot, destPath);
    const overwritePackageRoot = await existingPlasmidPackageRootForProduct(destPath);
    if (overwritePackageRoot) {
      await retainImportedPackages(deps, request.targetRoot, [overwritePackageRoot]);
      const looseImport = join(request.targetRoot, `.${stem}.import-${randomUUID()}${ext}`);
      try {
        if (request.contentBytes) {
          await writeFile(looseImport, Buffer.from(request.contentBytes), { flag: 'wx' });
        } else {
          await writeFile(looseImport, request.content ?? '', { encoding: 'utf8', flag: 'wx' });
        }
        const materialized = await materializeImportedSequencePackages(looseImport, undefined, {
          overwritePackageRoot,
        });
        const [first] = materialized.packages;
        if (!materialized.converted || !first) {
          throw new Error(
            materialized.skippedReason ??
              'The replacement could not be represented as one plasmid package product.'
          );
        }
        destPath = first.productPath;
        relPath = relative(request.targetRoot, first.productPath);
        packageProductPaths = materialized.packages.map((pkg) => pkg.productPath);
        materializedDuringReplace = true;
      } catch (err) {
        await unlink(looseImport).catch(() => {});
        throw err;
      }
    } else {
      const tmpDest = join(request.targetRoot, `.${stem}.import-${randomUUID()}${ext}.tmp`);
      try {
        if (request.contentBytes) await writeFile(tmpDest, Buffer.from(request.contentBytes));
        else await writeFile(tmpDest, request.content ?? '', 'utf8');
        await rename(tmpDest, destPath);
      } catch (err) {
        await unlink(tmpDest).catch(() => {});
        throw err;
      }
    }
    replaced = true;
  } else {
    relPath = base;
    destPath = join(request.targetRoot, relPath);
    for (let n = 1; ; n += 1) {
      try {
        if (request.contentBytes)
          await writeFile(destPath, Buffer.from(request.contentBytes), { flag: 'wx' });
        else await writeFile(destPath, request.content ?? '', { encoding: 'utf8', flag: 'wx' });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'EEXIST' && n <= 1000) {
          relPath = `${stem} (${n})${ext}`;
          destPath = join(request.targetRoot, relPath);
          continue;
        }
        throw err;
      }
    }
  }

  if (!materializedDuringReplace) {
    try {
      const materialized = await materializeImportedSequencePackages(destPath);
      const [first] = materialized.packages;
      if (materialized.converted && first) {
        destPath = first.productPath;
        relPath = relative(request.targetRoot, first.productPath);
        packageProductPaths = materialized.packages.map((pkg) => pkg.productPath);
      }
    } catch (err) {
      console.warn(`[importFile] imported ${relPath} but could not package it:`, err);
    }
  }

  let committed = false;
  const repoRoot = findManagedRepoRoot(request.targetRoot);
  if (repoRoot) {
    try {
      const oid = await commitAllIfDirty(repoRoot, `Import ${relPath}`, {
        forceInclude: requiredGitFilesForProducts(packageProductPaths),
      });
      committed = oid !== null;
    } catch (err) {
      console.warn(
        `[importContent] wrote ${relPath} but commit failed (will reconcile later):`,
        err
      );
    }
  }

  await retainImportedPackages(
    deps,
    request.targetRoot,
    (packageProductPaths ?? []).map((path) => dirname(path))
  );
  return {
    destPath,
    relPath,
    committed,
    ...(replaced ? { replaced: true } : {}),
    ...(packageProductPaths ? { packageProductPaths } : {}),
  };
}

export async function importFolderIntoWorkspaceRoot(
  request: { targetRoot: string; sourcePath: string },
  deps: ImportFileIntoWorkspaceDeps
): Promise<ImportFileResult> {
  const { db, managedRootDir } = deps;

  const realSource = await realpath(request.sourcePath);
  const sourceStat = await stat(realSource);
  if (!sourceStat.isDirectory()) {
    throw new Error(`Cannot import a non-directory as a folder: ${request.sourcePath}`);
  }

  const realTarget = await realpath(request.targetRoot);
  const targetStat = await stat(realTarget);
  if (!targetStat.isDirectory()) {
    throw new Error(`Import target is not a directory: ${request.targetRoot}`);
  }

  await assertKnownImportDestination(request.targetRoot, { db, managedRootDir });

  await scanImportTree(realSource, LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES, true);

  const folderName = basename(realSource) || 'imported';
  let relPath = folderName;
  let destDir = join(request.targetRoot, relPath);
  for (let n = 1; existsSync(destDir); n += 1) {
    if (n > 1000) throw new Error('Too many folder-name collisions on import.');
    relPath = `${folderName} (${n})`;
    destDir = join(request.targetRoot, relPath);
  }

  await mkdir(destDir, { recursive: true });
  await copyTree(realSource, destDir, {
    rootPath: realSource,
    largeFileThresholdBytes: LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES,
    largeFilePolicy: 'copy',
  });

  let requiredGitFiles: string[] = [];
  try {
    const conversion = await convertTreeToPlasmidPackages(destDir);
    requiredGitFiles = conversion.requiredGitFiles;
    if (conversion.failures.length > 0) {
      console.warn(
        `[importFolder] ${conversion.failures.length} file(s) could not be packaged:`,
        conversion.failures
      );
    }
  } catch (err) {
    console.warn('[importFolder] copied the folder but could not package its sequences:', err);
  }

  let committed = false;
  const repoRoot = findManagedRepoRoot(request.targetRoot);
  if (repoRoot) {
    try {
      const oid = await commitAllIfDirty(repoRoot, `Import folder ${relPath}`, {
        forceInclude: requiredGitFiles,
      });
      committed = oid !== null;
    } catch (err) {
      console.warn(
        `[importFolder] copied ${relPath} but commit failed (will reconcile later):`,
        err
      );
    }
  }

  await retainImportedPackages(
    deps,
    request.targetRoot,
    sequenceRootsFromPackageFiles(requiredGitFiles)
  );
  return { destPath: destDir, relPath, committed };
}

export async function importFileAsNewManagedWorkspace(
  input: string | ImportFileAsWorkspaceRequest,
  deps: ImportFileIntoWorkspaceDeps
): Promise<ImportManagedWorkspaceResult> {
  const { db, managedRootDir } = deps;
  const request = typeof input === 'string' ? { sourcePath: input } : input;
  validateExactFileImport(request);
  const sourceFile = request.sourcePath;
  const realSource = await realpath(sourceFile);
  const sourceStat = await stat(realSource);
  if (!sourceStat.isFile()) {
    throw new Error(`Cannot create a workspace from a non-file: ${sourceFile}`);
  }

  if (sourceDocumentFamily(realSource)) {
    const promoted = await importTypedProjectFile(request, null, deps);
    if (!promoted.workspaceUuid || !promoted.createdWorkspaceName)
      throw new Error('The new source document project has no saved identity.');
    const project = db
      .prepare('SELECT created_at FROM workspaces WHERE path=?')
      .get(promoted.workspaceRoot) as { created_at: number };
    return {
      workspaceUuid: promoted.workspaceUuid,
      repoPath: promoted.workspaceRoot,
      entryPath: promoted.destPath,
      displayName: promoted.createdWorkspaceName,
      originPath: realSource,
      createdAt: project.created_at,
      reused: false,
      largeFilePolicy: 'copy',
      largeFiles: [],
      symlinkedLargeFiles: [],
    };
  }

  if (isWorkImportCandidate(realSource))
    assertIndependentWorkImport(realSource, await readFile(realSource, 'utf8'));

  const workspaceUuid = randomUUID();
  const repoPath = join(managedRootDir, workspaceUuid, 'repo');
  const base = basename(realSource);
  const ext = extname(base);
  const displayName = (ext ? base.slice(0, base.length - ext.length) : base) || 'workspace';
  const createdAt = Date.now();
  const destName = base === MANAGED_WORKSPACE_MARKER ? `imported-${base}` : base;

  await mkdir(managedRootDir, { recursive: true });
  const containerPath = dirname(repoPath);
  await mkdir(containerPath);
  let packageProductPaths: string[] | undefined;
  let entryPath = join(repoPath, destName);
  try {
    await mkdir(repoPath);
    await copyFile(realSource, join(repoPath, destName));
    await assertExpectedSourceDigest(join(repoPath, destName), request.expectedSourceSha256);
    if (!request.preserveOriginal) {
      try {
        const materialized = await materializeImportedSequencePackages(join(repoPath, destName));
        packageProductPaths = materialized.packages.map((pkg) => pkg.productPath);
      } catch (err) {
        console.warn(
          `[importFileAsNewWorkspace] copied ${destName} but could not package it:`,
          err
        );
      }
    }
    entryPath = packageProductPaths?.[0] ?? entryPath;
    await writeFile(
      join(repoPath, MANAGED_WORKSPACE_MARKER),
      `${JSON.stringify({ schema: 1, workspaceUuid, originPath: realSource, importedAt: createdAt }, null, 2)}\n`,
      'utf8'
    );
    await initManagedRepo(repoPath);
    await commitAllIfDirty(repoPath, 'Initial import', {
      forceInclude: requiredGitFilesForProducts(packageProductPaths),
    });

    db.prepare(
      `INSERT INTO workspaces (name, path, repo_uuid, origin_path, created_at, last_opened_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       repo_uuid = excluded.repo_uuid,
       origin_path = excluded.origin_path,
       last_opened_at = excluded.last_opened_at`
    ).run(displayName, repoPath, workspaceUuid, realSource, createdAt, createdAt);
  } catch (error) {
    await rm(containerPath, { recursive: true, force: true });
    throw error;
  }

  await retainImportedPackages(
    deps,
    repoPath,
    (packageProductPaths ?? []).map((path) => dirname(path))
  );
  return {
    workspaceUuid,
    repoPath,
    entryPath,
    displayName,
    originPath: realSource,
    createdAt,
    reused: false,
    largeFilePolicy: 'copy',
    largeFiles: [],
    symlinkedLargeFiles: [],
  };
}

interface EmptyWorkspaceCreationOptions {
  originalDefaultProject?: true;
}

const originalProjectCreations = new WeakMap<
  Database.Database,
  Promise<ImportManagedWorkspaceResult>
>();

export async function createEmptyManagedWorkspace(
  displayName: string,
  deps: ImportFileIntoWorkspaceDeps & {
    recordCreatedInsideTx?: (identity: { workspaceUuid: string; repoPath: string }) => void;
  },
  options: EmptyWorkspaceCreationOptions = {}
): Promise<ImportManagedWorkspaceResult> {
  if (!options.originalDefaultProject)
    return createEmptyManagedWorkspaceOnce(displayName, deps, options);
  const pending = originalProjectCreations.get(deps.db);
  if (pending) return pending;
  const creation = createEmptyManagedWorkspaceOnce(displayName, deps, options);
  originalProjectCreations.set(deps.db, creation);
  try {
    return await creation;
  } finally {
    if (originalProjectCreations.get(deps.db) === creation)
      originalProjectCreations.delete(deps.db);
  }
}

async function createEmptyManagedWorkspaceOnce(
  displayName: string,
  deps: ImportFileIntoWorkspaceDeps & {
    recordCreatedInsideTx?: (identity: { workspaceUuid: string; repoPath: string }) => void;
  },
  options: EmptyWorkspaceCreationOptions
): Promise<ImportManagedWorkspaceResult> {
  const { db, managedRootDir } = deps;
  if (options.originalDefaultProject) {
    const original = resolveOriginalDefaultProject(db);
    if (original.status === 'ready') {
      rememberOriginalDefaultProject(db, original.project.workspaceId);
      return {
        workspaceUuid: original.project.repoUuid,
        repoPath: original.project.rootPath,
        displayName: original.project.displayName,
        originPath: original.project.rootPath,
        createdAt: original.project.createdAt,
        reused: true,
        largeFilePolicy: 'copy',
        largeFiles: [],
        symlinkedLargeFiles: [],
      };
    }
    if (original.reason !== 'identity-not-recorded') throw new Error(original.message);
    const existingManaged = db
      .prepare('SELECT origin_path FROM workspaces WHERE repo_uuid IS NOT NULL')
      .all() as Array<{ origin_path: string | null }>;
    const hasHistoricalUnassignedRecords = Boolean(
      db.prepare('SELECT 1 FROM lims_entity WHERE workspace_id IS NULL LIMIT 1').get() ||
      db.prepare('SELECT 1 FROM primers WHERE workspace_id IS NULL LIMIT 1').get()
    );
    if (
      hasHistoricalUnassignedRecords ||
      existingManaged.some((project) => !isBundledSampleWorkspaceOriginPath(project.origin_path))
    ) {
      throw new Error(
        'The original My Project has not been identified; a replacement will not be created.'
      );
    }
  }
  const name = options.originalDefaultProject
    ? DEFAULT_PROJECT_DISPLAY_NAME
    : displayName.trim() || DEFAULT_PROJECT_DISPLAY_NAME;
  const workspaceUuid = randomUUID();
  await mkdir(managedRootDir, { recursive: true });
  const realManagedRoot = await realpath(managedRootDir);
  const workspaceContainerPath = join(realManagedRoot, workspaceUuid);
  const repoPath = join(workspaceContainerPath, 'repo');
  const createdAt = Date.now();

  await mkdir(workspaceContainerPath, { recursive: false, mode: 0o700 });
  try {
    await initializeEmptyManagedWorkspaceRepo(repoPath, workspaceUuid, createdAt);

    db.transaction(() => {
      const inserted = db
        .prepare(
          `INSERT INTO workspaces (name, path, repo_uuid, origin_path, created_at, last_opened_at)
         VALUES (?, ?, ?, NULL, ?, ?)`
        )
        .run(name, repoPath, workspaceUuid, createdAt, createdAt);
      if (options.originalDefaultProject) {
        rememberOriginalDefaultProject(db, Number(inserted.lastInsertRowid));
      }
      deps.recordCreatedInsideTx?.({ workspaceUuid, repoPath });
    }).immediate();
  } catch (error) {
    try {
      await rm(workspaceContainerPath, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Workspace creation failed and its private partial directory could not be cleaned up.'
      );
    }
    throw error;
  }

  return {
    workspaceUuid,
    repoPath,
    displayName: name,
    originPath: repoPath,
    createdAt,
    reused: false,
    largeFilePolicy: 'copy',
    largeFiles: [],
    symlinkedLargeFiles: [],
  };
}

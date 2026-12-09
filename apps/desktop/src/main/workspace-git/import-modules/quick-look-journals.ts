import { sha256File } from '../../content-hash';
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import type { ImportFileResult } from '../../../shared/workspace-git-types';
import { SOURCE_DOCUMENT_MARKER_PATH } from '../../../shared/source-document-package';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../../db/sequence-package';
import type { PreparedQuickLookWorkspace } from '../../file-associations/quick-look-destination-promotion';
import type {
  VerifiedQuickLookGenerationSnapshot,
  VerifiedQuickLookPackageSnapshot,
} from '../../file-associations/quick-look-package-store';
import { stageNewProjectSequenceRevisions } from '../../retain-sequence-package';
import { readSourcePackageAtRoot } from '../../source-document-package-store';
import {
  beginQuickLookPromotionWrite,
  beginQuickLookRendererMutationBlock,
  commitAllIfDirty,
  QUICK_LOOK_PROMOTION_OWNER_FILE,
  type QuickLookPromotionWriteLease,
} from '../index';
import {
  findManagedRepoRoot,
  initializeEmptyManagedWorkspaceRepo,
  isAdmittedWorkspaceDestination,
  isMissingPathError,
  isSameOrDescendant,
  retainImportedPackages,
  sequenceRootsFromPackageFiles,
  withQuickLookWorkspacePublicationLock,
  type ImportFileIntoWorkspaceDeps,
  type QuickLookPackageImportDeps,
  type QuickLookWorkspacePreparationDeps,
} from './fs-primitives';

const QUICK_LOOK_PROMOTION_RECORD_SCHEMA = 'dnaforge.quick-look-promotion.v2';
const QUICK_LOOK_WORKSPACE_PREPARATION_SCHEMA = 'dnaforge.quick-look-workspace-preparation.v1';
const QUICK_LOOK_WORKSPACE_OWNER_FILE = '.dnaforge-quick-look-workspace.json';

interface QuickLookPromotionRecord {
  readonly schema: typeof QUICK_LOOK_PROMOTION_RECORD_SCHEMA;
  readonly state: 'active' | 'completed';
  readonly recordKey: string;
  readonly token: string;
  readonly realTarget: string;
  readonly candidateRoot: string;
  readonly candidateName: string;
  readonly candidateDevice: string;
  readonly candidateInode: string;
  readonly productRelativePath: string;
  readonly files: readonly VerifiedQuickLookPackageSnapshot['files'][number][];
  readonly committed: boolean;
}

interface QuickLookWorkspacePreparationRecord {
  readonly schema: typeof QUICK_LOOK_WORKSPACE_PREPARATION_SCHEMA;
  readonly state: 'reserved' | 'prepared';
  readonly recordKey: string;
  readonly workspaceUuid: string;
  readonly displayName: string;
  readonly ownerToken: string;
  readonly workspaceContainerPath: string;
  readonly repoPath: string;
  readonly containerDevice: string | null;
  readonly containerInode: string | null;
  readonly createdAt: number;
}

function promotionRecordFromUnknown(value: unknown): QuickLookPromotionRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.schema !== QUICK_LOOK_PROMOTION_RECORD_SCHEMA ||
    (record.state !== 'active' && record.state !== 'completed') ||
    typeof record.recordKey !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(record.recordKey) ||
    typeof record.token !== 'string' ||
    typeof record.realTarget !== 'string' ||
    typeof record.candidateRoot !== 'string' ||
    typeof record.candidateName !== 'string' ||
    typeof record.candidateDevice !== 'string' ||
    !/^\d+$/u.test(record.candidateDevice) ||
    typeof record.candidateInode !== 'string' ||
    !/^\d+$/u.test(record.candidateInode) ||
    typeof record.productRelativePath !== 'string' ||
    typeof record.committed !== 'boolean' ||
    !Array.isArray(record.files)
  ) {
    return null;
  }
  const files = record.files.flatMap((file) => {
    if (!file || typeof file !== 'object' || Array.isArray(file)) return [];
    const entry = file as Record<string, unknown>;
    return typeof entry.relativePath === 'string' && /^[0-9a-f]{64}$/u.test(String(entry.sha256))
      ? [{ relativePath: entry.relativePath, sha256: String(entry.sha256) }]
      : [];
  });
  if (files.length !== record.files.length || files.length === 0) return null;
  return {
    schema: QUICK_LOOK_PROMOTION_RECORD_SCHEMA,
    state: record.state,
    recordKey: record.recordKey,
    token: record.token,
    realTarget: record.realTarget,
    candidateRoot: record.candidateRoot,
    candidateName: record.candidateName,
    candidateDevice: record.candidateDevice,
    candidateInode: record.candidateInode,
    productRelativePath: record.productRelativePath,
    files,
    committed: record.committed,
  };
}

function workspacePreparationRecordFromUnknown(
  value: unknown
): QuickLookWorkspacePreparationRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.schema !== QUICK_LOOK_WORKSPACE_PREPARATION_SCHEMA ||
    (record.state !== 'reserved' && record.state !== 'prepared') ||
    typeof record.recordKey !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(record.recordKey) ||
    typeof record.workspaceUuid !== 'string' ||
    !/^[0-9a-f-]{36}$/u.test(record.workspaceUuid) ||
    typeof record.displayName !== 'string' ||
    typeof record.ownerToken !== 'string' ||
    typeof record.workspaceContainerPath !== 'string' ||
    !isAbsolute(record.workspaceContainerPath) ||
    typeof record.repoPath !== 'string' ||
    record.repoPath !== join(record.workspaceContainerPath, 'repo') ||
    typeof record.createdAt !== 'number' ||
    !Number.isFinite(record.createdAt)
  ) {
    return null;
  }
  const hasIdentity =
    typeof record.containerDevice === 'string' && typeof record.containerInode === 'string';
  const hasNoIdentity = record.containerDevice === null && record.containerInode === null;
  if (
    (record.state === 'prepared' && !hasIdentity) ||
    (record.state === 'reserved' && !hasNoIdentity)
  ) {
    return null;
  }
  return {
    schema: QUICK_LOOK_WORKSPACE_PREPARATION_SCHEMA,
    state: record.state,
    recordKey: record.recordKey,
    workspaceUuid: record.workspaceUuid,
    displayName: record.displayName,
    ownerToken: record.ownerToken,
    workspaceContainerPath: record.workspaceContainerPath,
    repoPath: record.repoPath,
    containerDevice: hasIdentity ? String(record.containerDevice) : null,
    containerInode: hasIdentity ? String(record.containerInode) : null,
    createdAt: record.createdAt,
  };
}

async function readPromotionRecord(path: string): Promise<QuickLookPromotionRecord | null> {
  try {
    return promotionRecordFromUnknown(JSON.parse(await readFile(path, 'utf8')) as unknown);
  } catch (error) {
    if (!isMissingPathError(error)) {
      console.warn(
        `[workspace-git] Failed to read Quick Look promotion record at ${path}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
    return null;
  }
}

async function writePromotionRecord(path: string, record: QuickLookPromotionRecord): Promise<void> {
  const temporary = `${path}.tmp-${randomUUID()}`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeWorkspacePreparationRecord(
  path: string,
  record: QuickLookWorkspacePreparationRecord
): Promise<void> {
  const temporary = `${path}.tmp-${randomUUID()}`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function promotionRecordKey(
  snapshot: VerifiedQuickLookPackageSnapshot,
  realTarget: string
): string {
  const files = [...snapshot.files].sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath)
  );
  return createHash('sha256')
    .update(
      JSON.stringify({
        realTarget,
        packageRoot: snapshot.packageRoot,
        productRelativePath: snapshot.productRelativePath,
        files,
      })
    )
    .digest('hex');
}

function promotionRecordMatchesSnapshot(
  record: QuickLookPromotionRecord,
  snapshot: VerifiedQuickLookPackageSnapshot,
  realTarget: string
): boolean {
  const recordFiles = [...record.files].sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath)
  );
  const snapshotFiles = [...snapshot.files].sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath)
  );
  return (
    record.realTarget === realTarget &&
    record.productRelativePath === snapshot.productRelativePath &&
    JSON.stringify(recordFiles) === JSON.stringify(snapshotFiles)
  );
}

async function ownerToken(candidateRoot: string): Promise<string | null> {
  const tokenPath = join(candidateRoot, QUICK_LOOK_PROMOTION_OWNER_FILE);
  try {
    const value = JSON.parse(await readFile(tokenPath, 'utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const token = (value as Record<string, unknown>).token;
    return typeof token === 'string' ? token : null;
  } catch (error) {
    if (!isMissingPathError(error)) {
      console.warn(
        `[workspace-git] Failed to read Quick Look owner token at ${tokenPath}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
    return null;
  }
}

async function physicalDirectoryIdentity(
  path: string
): Promise<{ device: string; inode: string } | null> {
  const metadata = await lstat(path, { bigint: true });
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) return null;
  return { device: metadata.dev.toString(), inode: metadata.ino.toString() };
}

function identityMatches(
  record: QuickLookPromotionRecord,
  identity: { device: string; inode: string } | null
): boolean {
  return (
    identity !== null &&
    identity.device === record.candidateDevice &&
    identity.inode === record.candidateInode
  );
}

async function collectPhysicalPackageFiles(
  root: string,
  relativeRoot = ''
): Promise<Array<{ relativePath: string; sha256: string }>> {
  const entries = await readdir(join(root, relativeRoot), { withFileTypes: true });
  const files: Array<{ relativePath: string; sha256: string }> = [];
  for (const entry of entries) {
    const relativePath = relativeRoot ? `${relativeRoot}/${entry.name}` : entry.name;
    if (relativePath === QUICK_LOOK_PROMOTION_OWNER_FILE) continue;
    const absolutePath = join(root, relativePath);
    const metadata = await lstat(absolutePath);
    if (metadata.isSymbolicLink()) {
      throw new Error(`Quick Look promotion contains a symbolic link: ${relativePath}`);
    }
    if (metadata.isDirectory()) {
      files.push(...(await collectPhysicalPackageFiles(root, relativePath)));
      continue;
    }
    if (!metadata.isFile()) {
      throw new Error(`Quick Look promotion contains a non-file entry: ${relativePath}`);
    }
    files.push({ relativePath, sha256: await sha256File(absolutePath) });
  }
  return files;
}

async function verifyPromotedPackage(
  candidateRoot: string,
  productRelativePath: string,
  expectedFiles: readonly VerifiedQuickLookPackageSnapshot['files'][number][]
): Promise<boolean> {
  try {
    const rootMetadata = await lstat(candidateRoot);
    if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) return false;
    const actualFiles = await collectPhysicalPackageFiles(candidateRoot);
    const expected = [...expectedFiles].sort((left, right) =>
      left.relativePath.localeCompare(right.relativePath)
    );
    actualFiles.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    if (JSON.stringify(actualFiles) !== JSON.stringify(expected)) return false;
    if (expected.some((file) => file.relativePath === SOURCE_DOCUMENT_MARKER_PATH)) {
      const { descriptor } = await readSourcePackageAtRoot(candidateRoot, true);
      return (
        relative(descriptor.packageRoot, descriptor.entryPath).split(sep).join('/') ===
        productRelativePath
      );
    }
    const document = parseSequencePackageDocument(
      await readFile(fromPackageRelative('.forge/plasmid.json', candidateRoot), 'utf8')
    );
    return (
      document.product.file === productRelativePath &&
      document.members.every((member) => expected.some((file) => file.relativePath === member.path))
    );
  } catch {
    return false;
  }
}

async function completedPublishedPackageMatches(
  record: QuickLookPromotionRecord,
  installedId?: string
) {
  if (!installedId)
    return verifyPromotedPackage(record.candidateRoot, record.productRelativePath, record.files);
  if (!identityMatches(record, await physicalDirectoryIdentity(record.candidateRoot))) return false;
  const { descriptor } = await readSourcePackageAtRoot(record.candidateRoot, false);
  return (
    descriptor.packageId === installedId &&
    relative(descriptor.packageRoot, descriptor.entryPath).split(sep).join('/') ===
      record.productRelativePath
  );
}

function isCanonicalPromotionCandidate(record: QuickLookPromotionRecord): boolean {
  return (
    isAbsolute(record.realTarget) &&
    isAbsolute(record.candidateRoot) &&
    dirname(record.candidateRoot) === record.realTarget &&
    basename(record.candidateRoot) === record.candidateName
  );
}

async function targetIsCurrentlyAdmitted(
  record: QuickLookPromotionRecord,
  deps: ImportFileIntoWorkspaceDeps
): Promise<boolean> {
  try {
    const currentTarget = await realpath(record.realTarget);
    return (
      currentTarget === record.realTarget &&
      (await isAdmittedWorkspaceDestination(deps.db, deps.managedRootDir, currentTarget))
    );
  } catch {
    return false;
  }
}

async function removeExactOwnedPromotionCandidate(
  record: QuickLookPromotionRecord,
  deps: ImportFileIntoWorkspaceDeps
): Promise<boolean> {
  if (!(await targetIsCurrentlyAdmitted(record, deps))) return false;
  const mutationLease = await beginQuickLookPromotionWrite(record.candidateRoot);
  try {
    let firstIdentity: { device: string; inode: string } | null;
    try {
      firstIdentity = await physicalDirectoryIdentity(record.candidateRoot);
    } catch {
      return false;
    }
    if (!identityMatches(record, firstIdentity)) return false;
    const token = await ownerToken(record.candidateRoot);
    if (token !== null && token !== record.token) return false;

    if (!(await targetIsCurrentlyAdmitted(record, deps))) return false;
    let finalIdentity: { device: string; inode: string } | null;
    try {
      finalIdentity = await physicalDirectoryIdentity(record.candidateRoot);
    } catch {
      return false;
    }
    if (!identityMatches(record, finalIdentity)) return false;

    if (token === null) {
      try {
        await rmdir(record.candidateRoot);
      } catch {
        return false;
      }
      return true;
    }

    await rm(record.candidateRoot, { recursive: true, force: true });
    return true;
  } finally {
    mutationLease.release();
  }
}

async function recoverPromotionRecord(
  path: string,
  deps: ImportFileIntoWorkspaceDeps
): Promise<void> {
  const record = await readPromotionRecord(path);
  if (
    !record ||
    !isCanonicalPromotionCandidate(record) ||
    basename(path) !== `${record.recordKey}.json`
  ) {
    console.warn(`[quick-look-promotion] Leaving unreadable recovery record untouched: ${path}`);
    return;
  }

  if (!(await targetIsCurrentlyAdmitted(record, deps))) {
    console.warn(
      `[quick-look-promotion] Retaining recovery state while its target is unavailable or untrusted: ${record.realTarget}`
    );
    return;
  }

  let candidate: Awaited<ReturnType<typeof lstat>>;
  try {
    candidate = await lstat(record.candidateRoot);
  } catch (error) {
    if (!isMissingPathError(error)) {
      console.warn(
        `[quick-look-promotion] Retaining recovery state after a destination inspection failure: ${record.candidateRoot}`,
        error
      );
      return;
    }
    await rm(path, { force: true });
    return;
  }
  if (!candidate.isDirectory() || candidate.isSymbolicLink()) {
    console.warn(
      `[quick-look-promotion] Refusing to recover a non-directory destination: ${record.candidateRoot}`
    );
    return;
  }
  const candidateIdentity = await physicalDirectoryIdentity(record.candidateRoot);
  if (!identityMatches(record, candidateIdentity)) {
    console.warn(
      `[quick-look-promotion] Refusing to recover a replaced destination: ${record.candidateRoot}`
    );
    return;
  }
  const owned = (await ownerToken(record.candidateRoot)) === record.token;
  const complete = await verifyPromotedPackage(
    record.candidateRoot,
    record.productRelativePath,
    record.files
  );
  if (record.state === 'completed' && complete) {
    if (owned) {
      if (!(await targetIsCurrentlyAdmitted(record, deps))) return;
      const currentIdentity = await physicalDirectoryIdentity(record.candidateRoot);
      if (!identityMatches(record, currentIdentity)) return;
      await rm(join(record.candidateRoot, QUICK_LOOK_PROMOTION_OWNER_FILE), { force: true });
    }
    return;
  }
  if (record.state === 'completed') {
    console.warn(
      `[quick-look-promotion] Retaining a completed destination whose contents changed after publication: ${record.candidateRoot}`
    );
    return;
  }
  if (await removeExactOwnedPromotionCandidate(record, deps)) {
    await rm(path, { force: true });
    return;
  }
  console.warn(
    `[quick-look-promotion] Refusing to remove an unowned incomplete destination: ${record.candidateRoot}`
  );
}

export async function recoverQuickLookPackagePromotions(
  journalRoot: string,
  deps: ImportFileIntoWorkspaceDeps
): Promise<void> {
  await mkdir(journalRoot, { recursive: true });
  const entries = await readdir(journalRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.includes('.json.tmp-')) {
      await rm(join(journalRoot, entry.name), { force: true });
      continue;
    }
    if (/^set-[0-9a-f]{64}\.json$/u.test(entry.name)) {
      const path = join(journalRoot, entry.name);
      const record = await readQuickLookSetRecord(path);
      if (!record) {
        await recoverQuickLookSetPromotionRecord(path, deps);
        continue;
      }
      const mutationRoot = findManagedRepoRoot(record.realTarget) ?? record.realTarget;
      await withQuickLookWorkspacePublicationLock(deps.db, mutationRoot, () =>
        recoverQuickLookSetPromotionRecord(path, deps)
      );
      continue;
    }
    if (!/^[0-9a-f]{64}\.json$/u.test(entry.name)) continue;
    const path = join(journalRoot, entry.name);
    const record = await readPromotionRecord(path);
    if (!record) {
      await recoverPromotionRecord(path, deps);
      continue;
    }
    const mutationRoot = findManagedRepoRoot(record.realTarget) ?? record.realTarget;
    await withQuickLookWorkspacePublicationLock(deps.db, mutationRoot, () =>
      recoverPromotionRecord(path, deps)
    );
  }
}


async function importQuickLookPackageIntoWorkspaceRootInternal(
  snapshot: VerifiedQuickLookPackageSnapshot,
  targetRoot: string,
  deps: QuickLookPackageImportDeps,
  options: {
    readonly commit?: boolean;
    readonly recover?: boolean;
    readonly packageName?: string;
    readonly publicationKey?: string;
  },
  lockManagedWorkspace: boolean
): Promise<ImportFileResult> {
  const realTarget = await realpath(targetRoot);
  if (!(await stat(realTarget)).isDirectory()) {
    throw new Error(`Import target is not a directory: ${targetRoot}`);
  }
  if (!(await isAdmittedWorkspaceDestination(deps.db, deps.managedRootDir, realTarget))) {
    throw new Error('Refusing to import into an unknown workspace root.');
  }

  const sourceRootMetadata = await lstat(snapshot.packageRoot);
  if (!sourceRootMetadata.isDirectory() || sourceRootMetadata.isSymbolicLink()) {
    throw new Error('Quick Look package root is not a physical directory.');
  }
  const sourceRoot = await realpath(snapshot.packageRoot);
  const expectedFiles = new Map(
    snapshot.files.map((file) => [file.relativePath, file.sha256] as const)
  );
  const markerRelativePath = expectedFiles.has(SOURCE_DOCUMENT_MARKER_PATH)
    ? SOURCE_DOCUMENT_MARKER_PATH
    : '.forge/plasmid.json';
  if (!expectedFiles.has(markerRelativePath) || !expectedFiles.has(snapshot.productRelativePath)) {
    throw new Error('Quick Look package manifest is incomplete.');
  }

  const retainPublishedSequences = (packageRoot: string) =>
    retainImportedPackages(
      deps,
      targetRoot,
      sequenceRootsFromPackageFiles(
        snapshot.files.map((file) => fromPackageRelative(file.relativePath, packageRoot))
      )
    );

  const productName = basename(snapshot.productRelativePath);
  const productExtension = extname(productName);
  const rawStem = productExtension
    ? productName.slice(0, productName.length - productExtension.length)
    : productName;
  const packageStem =
    (options.packageName ?? rawStem)
      .trim()
      .replace(/[/\\:*?"<>|]+/gu, '-')
      .replace(/^[.\s]+|[.\s]+$/gu, '') || 'Imported sequence';

  const mutationRoot = findManagedRepoRoot(realTarget) ?? realTarget;
  const operation = async (): Promise<ImportFileResult> => {
    const sourceKey = options.publicationKey ?? promotionRecordKey(snapshot, realTarget);
    const recordKey = deps.independentCopies
      ? createHash('sha256')
          .update('independent:' + sourceKey)
          .digest('hex')
      : sourceKey;
    const recordPath = join(deps.promotionJournalRoot, `${recordKey}.json`);
    if (options.recover !== false && (await lstat(recordPath).catch(() => null))) {
      await recoverPromotionRecord(recordPath, deps);
    }
    const priorRecord = await readPromotionRecord(recordPath);
    if (
      priorRecord?.state === 'completed' &&
      priorRecord.recordKey === recordKey &&
      priorRecord.realTarget === realTarget &&
      (deps.independentCopies ||
        options.publicationKey ||
        promotionRecordMatchesSnapshot(priorRecord, snapshot, realTarget)) &&
      isCanonicalPromotionCandidate(priorRecord) &&
      (await completedPublishedPackageMatches(priorRecord, options.publicationKey))
    ) {
      const destPath = fromPackageRelative(
        priorRecord.productRelativePath,
        join(targetRoot, priorRecord.candidateName)
      );
      if (lockManagedWorkspace) await retainPublishedSequences(priorRecord.candidateRoot);
      return {
        destPath,
        relPath: relative(targetRoot, destPath),
        committed: priorRecord.committed,
        packageProductPaths: [destPath],
      };
    }

    const token = randomUUID();
    let destinationPackageRoot: string | null = null;
    let destinationPackageName: string | null = null;
    let promotionRecord: QuickLookPromotionRecord | null = null;
    let activeWriteLease: QuickLookPromotionWriteLease | null = null;
    let published = false;
    try {
      for (let suffix = 0; suffix <= 1000; suffix += 1) {
        const candidateName = suffix === 0 ? packageStem : `${packageStem} (${suffix})`;
        const candidate = join(realTarget, candidateName);
        const candidateWriteLease = await beginQuickLookPromotionWrite(candidate);
        try {
          await mkdir(candidate, { recursive: false, mode: 0o700 });
          destinationPackageRoot = candidate;
          destinationPackageName = candidateName;
          activeWriteLease = candidateWriteLease;
          break;
        } catch (error) {
          candidateWriteLease.release();
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EEXIST' && suffix < 1000) continue;
          throw error;
        }
      }
      if (!destinationPackageRoot || !destinationPackageName) {
        throw new Error(`Could not choose a collision-free package name for ${productName}.`);
      }
      const destinationIdentity = await physicalDirectoryIdentity(destinationPackageRoot);
      let savedMarker: string | undefined;
      let savedFiles = snapshot.files;
      if (deps.independentCopies) {
        const original = await readFile(join(sourceRoot, markerRelativePath));
        if (
          createHash('sha256').update(original).digest('hex') !==
          expectedFiles.get(markerRelativePath)
        )
          throw new Error('The preview package metadata changed during import.');
        const document = parseSequencePackageDocument(original.toString('utf8'));
        savedMarker = serializeSequencePackageDocument({ ...document, id: randomUUID() });
        const markerHash = createHash('sha256').update(savedMarker).digest('hex');
        savedFiles = snapshot.files.map((file) =>
          file.relativePath === markerRelativePath ? { ...file, sha256: markerHash } : file
        );
      }
      if (!destinationIdentity) {
        throw new Error('Quick Look promotion destination is not a physical directory.');
      }
      promotionRecord = {
        schema: QUICK_LOOK_PROMOTION_RECORD_SCHEMA,
        state: 'active',
        recordKey,
        token,
        realTarget,
        candidateRoot: destinationPackageRoot,
        candidateName: destinationPackageName,
        candidateDevice: destinationIdentity.device,
        candidateInode: destinationIdentity.inode,
        productRelativePath: snapshot.productRelativePath,
        files: savedFiles,
        committed: false,
      };
      await writePromotionRecord(recordPath, promotionRecord);
      await writeFile(
        join(destinationPackageRoot, QUICK_LOOK_PROMOTION_OWNER_FILE),
        `${JSON.stringify({ token })}\n`,
        { flag: 'wx', mode: 0o600 }
      );

      const filesInPublicationOrder = [
        ...savedFiles.filter((file) => file.relativePath !== markerRelativePath),
        ...savedFiles.filter((file) => file.relativePath === markerRelativePath),
      ];
      for (const file of filesInPublicationOrder) {
        const sourcePath = fromPackageRelative(file.relativePath, sourceRoot);
        const sourceMetadata = await lstat(sourcePath);
        if (!sourceMetadata.isFile() || sourceMetadata.isSymbolicLink()) {
          throw new Error(`Quick Look package member is not a physical file: ${file.relativePath}`);
        }
        const destinationPath = fromPackageRelative(file.relativePath, destinationPackageRoot);
        await mkdir(dirname(destinationPath), { recursive: true });
        if (file.relativePath === markerRelativePath && savedMarker !== undefined)
          await writeFile(destinationPath, savedMarker, { flag: 'wx' });
        else await copyFile(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL);
        if ((await sha256File(destinationPath)) !== file.sha256) {
          throw new Error(`Quick Look package changed while copying: ${file.relativePath}`);
        }
      }

      if (
        !(await verifyPromotedPackage(
          destinationPackageRoot,
          snapshot.productRelativePath,
          savedFiles
        ))
      ) {
        throw new Error('Copied Quick Look package does not match its verified snapshot.');
      }

      promotionRecord = { ...promotionRecord, state: 'completed' };
      await writePromotionRecord(recordPath, promotionRecord);
      await rm(join(destinationPackageRoot, QUICK_LOOK_PROMOTION_OWNER_FILE), { force: true });
      published = true;
      activeWriteLease?.allowGitPublication();

      const lexicalPackageRoot = join(targetRoot, destinationPackageName);
      const destPath = fromPackageRelative(snapshot.productRelativePath, lexicalPackageRoot);
      const relPath = relative(targetRoot, destPath);
      let committed = false;
      const repoRoot = findManagedRepoRoot(realTarget);
      if (repoRoot && options.commit !== false) {
        try {
          const oid = await commitAllIfDirty(repoRoot, `Import ${relPath}`, {
            forceInclude: snapshot.files.map((file) =>
              fromPackageRelative(file.relativePath, destinationPackageRoot!)
            ),
          });
          committed = oid !== null;
        } catch (error) {
          console.warn(
            `[importQuickLookPackage] copied ${relPath} but commit failed (will reconcile later):`,
            error
          );
        }
      }
      promotionRecord = { ...promotionRecord, committed };
      await writePromotionRecord(recordPath, promotionRecord).catch((error) =>
        console.warn(
          '[quick-look-promotion] Could not update the completed recovery receipt:',
          error
        )
      );
      if (lockManagedWorkspace) await retainPublishedSequences(lexicalPackageRoot);
      return {
        destPath,
        relPath,
        committed,
        packageProductPaths: [destPath],
      };
    } finally {
      try {
        if (!published && promotionRecord) {
          if (await removeExactOwnedPromotionCandidate(promotionRecord, deps)) {
            await rm(recordPath, { force: true });
          }
        }
      } finally {
        activeWriteLease?.release();
      }
    }
  };
  return lockManagedWorkspace
    ? withQuickLookWorkspacePublicationLock(deps.db, mutationRoot, operation)
    : operation();
}

export async function importQuickLookPackageIntoWorkspaceRoot(
  snapshot: VerifiedQuickLookPackageSnapshot,
  targetRoot: string,
  deps: QuickLookPackageImportDeps,
  options: {
    readonly commit?: boolean;
    readonly recover?: boolean;
    readonly packageName?: string;
    readonly publicationKey?: string;
  } = {}
): Promise<ImportFileResult> {
  return importQuickLookPackageIntoWorkspaceRootInternal(snapshot, targetRoot, deps, options, true);
}

async function importQuickLookPackageIntoWorkspaceRootLocked(
  snapshot: VerifiedQuickLookPackageSnapshot,
  targetRoot: string,
  deps: QuickLookPackageImportDeps,
  options: { readonly commit?: boolean; readonly recover?: boolean }
): Promise<ImportFileResult> {
  return importQuickLookPackageIntoWorkspaceRootInternal(
    snapshot,
    targetRoot,
    deps,
    options,
    false
  );
}

const QUICK_LOOK_SET_PROMOTION_SCHEMA = 'dnaforge.quick-look-set-promotion.v1';

interface QuickLookSetPromotionRecord {
  readonly schema: typeof QUICK_LOOK_SET_PROMOTION_SCHEMA;
  readonly state: 'active' | 'completed';
  readonly recordKey: string;
  readonly token: string;
  readonly realTarget: string;
  readonly stagingRoot: string;
  readonly finalRoot: string;
  readonly device: string;
  readonly inode: string;
  readonly sourceFileName: string;
  readonly records: readonly {
    readonly recordId: string;
    readonly childName: string;
    readonly productRelativePath: string;
    readonly files: readonly VerifiedQuickLookPackageSnapshot['files'][number][];
  }[];
  readonly committed: boolean;
}

async function readQuickLookSetRecord(path: string): Promise<QuickLookSetPromotionRecord | null> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
      record.schema !== QUICK_LOOK_SET_PROMOTION_SCHEMA ||
      (record.state !== 'active' && record.state !== 'completed') ||
      typeof record.recordKey !== 'string' ||
      typeof record.token !== 'string' ||
      typeof record.realTarget !== 'string' ||
      typeof record.stagingRoot !== 'string' ||
      typeof record.finalRoot !== 'string' ||
      typeof record.device !== 'string' ||
      typeof record.inode !== 'string' ||
      typeof record.sourceFileName !== 'string' ||
      typeof record.committed !== 'boolean' ||
      !Array.isArray(record.records)
    ) {
      return null;
    }
    const records = record.records.flatMap((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
      const candidate = value as Record<string, unknown>;
      if (
        typeof candidate.recordId !== 'string' ||
        typeof candidate.childName !== 'string' ||
        typeof candidate.productRelativePath !== 'string' ||
        !Array.isArray(candidate.files)
      ) {
        return [];
      }
      const files = candidate.files.flatMap((fileValue) => {
        if (!fileValue || typeof fileValue !== 'object' || Array.isArray(fileValue)) return [];
        const file = fileValue as Record<string, unknown>;
        return typeof file.relativePath === 'string' && typeof file.sha256 === 'string'
          ? [{ relativePath: file.relativePath, sha256: file.sha256 }]
          : [];
      });
      if (files.length !== candidate.files.length) return [];
      return [
        {
          recordId: candidate.recordId,
          childName: candidate.childName,
          productRelativePath: candidate.productRelativePath,
          files,
        },
      ];
    });
    if (
      records.length !== record.records.length ||
      (record.state === 'completed' && records.length === 0)
    ) {
      return null;
    }
    return {
      schema: QUICK_LOOK_SET_PROMOTION_SCHEMA,
      state: record.state,
      recordKey: record.recordKey,
      token: record.token,
      realTarget: record.realTarget,
      stagingRoot: record.stagingRoot,
      finalRoot: record.finalRoot,
      device: record.device,
      inode: record.inode,
      sourceFileName: record.sourceFileName,
      records,
      committed: record.committed,
    };
  } catch (error) {
    if (!isMissingPathError(error)) {
      console.warn(
        `[workspace-git] Failed to read Quick Look set record at ${path}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
    return null;
  }
}

async function writeQuickLookSetRecord(
  path: string,
  record: QuickLookSetPromotionRecord
): Promise<void> {
  const temporary = `${path}.tmp-${randomUUID()}`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function quickLookSetRecordKey(
  snapshot: VerifiedQuickLookGenerationSnapshot,
  realTarget: string
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        realTarget,
        sourceFileName: snapshot.sourceFileName,
        records: snapshot.records.map((record) => ({
          recordId: record.recordId,
          productRelativePath: record.productRelativePath,
          files: record.files,
        })),
      })
    )
    .digest('hex');
}

function quickLookSetResult(
  record: QuickLookSetPromotionRecord,
  lexicalTargetRoot: string
): ImportFileResult & {
  records: Array<{ recordId: string; destPath: string; relPath: string }>;
} {
  const lexicalGroupRoot = join(lexicalTargetRoot, basename(record.finalRoot));
  const records = record.records.map((entry) => {
    const destPath = fromPackageRelative(
      entry.productRelativePath,
      join(lexicalGroupRoot, entry.childName)
    );
    return {
      recordId: entry.recordId,
      destPath,
      relPath: relative(lexicalTargetRoot, destPath),
    };
  });
  const first = records[0];
  if (!first) throw new Error('Quick Look promotion contains no records.');
  return {
    destPath: first.destPath,
    relPath: first.relPath,
    committed: record.committed,
    packageProductPaths: records.map((entry) => entry.destPath),
    records,
  };
}

async function verifyQuickLookSetAtRoot(
  record: QuickLookSetPromotionRecord,
  root: string
): Promise<boolean> {
  for (const entry of record.records) {
    if (
      !(await verifyPromotedPackage(
        join(root, entry.childName),
        entry.productRelativePath,
        entry.files
      ))
    ) {
      return false;
    }
  }
  return true;
}

async function exactOwnedSetRoot(
  record: QuickLookSetPromotionRecord,
  root: string
): Promise<boolean> {
  if (!(await exactSetRootIdentity(record, root))) return false;
  return (await ownerToken(root)) === record.token;
}

async function exactSetRootIdentity(
  record: QuickLookSetPromotionRecord,
  root: string
): Promise<boolean> {
  try {
    const identity = await physicalDirectoryIdentity(root);
    return Boolean(
      identity && identity.device === record.device && identity.inode === record.inode
    );
  } catch {
    return false;
  }
}

function isCanonicalQuickLookSetRecord(record: QuickLookSetPromotionRecord): boolean {
  if (
    !/^[0-9a-f]{64}$/u.test(record.recordKey) ||
    !isAbsolute(record.realTarget) ||
    !isAbsolute(record.stagingRoot) ||
    !isAbsolute(record.finalRoot) ||
    !/^\d+$/u.test(record.device) ||
    !/^\d+$/u.test(record.inode) ||
    basename(record.sourceFileName) !== record.sourceFileName ||
    dirname(record.stagingRoot) !== record.realTarget ||
    dirname(record.finalRoot) !== record.realTarget ||
    (record.stagingRoot !== record.finalRoot &&
      !basename(record.stagingRoot).startsWith('.dnaforge-quick-look-set-'))
  ) {
    return false;
  }
  const childNames = new Set<string>();
  const recordIds = new Set<string>();
  return record.records.every((entry) => {
    const filePaths = new Set<string>();
    let productPathIsSafe = false;
    try {
      productPathIsSafe = fromPackageRelative(
        entry.productRelativePath,
        record.realTarget
      ).startsWith(`${record.realTarget}${sep}`);
    } catch {
      productPathIsSafe = false;
    }
    if (
      !/^[0-9a-f]{64}$/u.test(entry.recordId) ||
      basename(entry.childName) !== entry.childName ||
      entry.childName === '.' ||
      entry.childName === '..' ||
      childNames.has(entry.childName) ||
      recordIds.has(entry.recordId) ||
      entry.files.length === 0 ||
      !productPathIsSafe ||
      !entry.files.some((file) => file.relativePath === '.forge/plasmid.json') ||
      !entry.files.some((file) => file.relativePath === entry.productRelativePath)
    ) {
      return false;
    }
    for (const file of entry.files) {
      let pathIsSafe = false;
      try {
        pathIsSafe = fromPackageRelative(file.relativePath, record.realTarget).startsWith(
          `${record.realTarget}${sep}`
        );
      } catch {
        pathIsSafe = false;
      }
      if (!/^[0-9a-f]{64}$/u.test(file.sha256) || !pathIsSafe || filePaths.has(file.relativePath)) {
        return false;
      }
      filePaths.add(file.relativePath);
    }
    childNames.add(entry.childName);
    recordIds.add(entry.recordId);
    return true;
  });
}

async function quickLookSetTargetIsCurrentlyAdmitted(
  record: QuickLookSetPromotionRecord,
  deps: ImportFileIntoWorkspaceDeps
): Promise<boolean> {
  try {
    const currentTarget = await realpath(record.realTarget);
    return (
      currentTarget === record.realTarget &&
      (await isAdmittedWorkspaceDestination(deps.db, deps.managedRootDir, currentTarget))
    );
  } catch {
    return false;
  }
}

async function recoverQuickLookSetPromotionRecord(
  journalPath: string,
  deps: ImportFileIntoWorkspaceDeps
): Promise<void> {
  const record = await readQuickLookSetRecord(journalPath);
  if (
    !record ||
    basename(journalPath) !== `set-${record.recordKey}.json` ||
    !isCanonicalQuickLookSetRecord(record)
  ) {
    console.warn(
      `[quick-look-set-promotion] Leaving unreadable recovery record untouched: ${journalPath}`
    );
    return;
  }
  if (!(await quickLookSetTargetIsCurrentlyAdmitted(record, deps))) {
    console.warn(
      `[quick-look-set-promotion] Retaining recovery state while its target is unavailable or untrusted: ${record.realTarget}`
    );
    return;
  }

  const releaseMutationBlock = await beginQuickLookRendererMutationBlock(record.realTarget);
  try {
    if (record.state === 'completed') {
      if (await verifyQuickLookSetAtRoot(record, record.finalRoot)) {
        if (await exactOwnedSetRoot(record, record.finalRoot)) {
          await rm(join(record.finalRoot, QUICK_LOOK_PROMOTION_OWNER_FILE), { force: true });
        }
        await retirePackagePromotionRecordsForWorkspace(record.stagingRoot, dirname(journalPath));
        return;
      }
      if (!(await lstat(record.finalRoot).catch(() => null))) {
        await rm(journalPath, { force: true });
        return;
      }
      console.warn(
        `[quick-look-set-promotion] Retaining a completed package set whose contents changed after publication: ${record.finalRoot}`
      );
      return;
    }

    if (
      record.records.length > 0 &&
      (await exactOwnedSetRoot(record, record.finalRoot)) &&
      (await verifyQuickLookSetAtRoot(record, record.finalRoot))
    ) {
      const recovered = { ...record, state: 'completed' as const };
      await writeQuickLookSetRecord(journalPath, recovered);
      await rm(join(record.finalRoot, QUICK_LOOK_PROMOTION_OWNER_FILE), { force: true });
      await retirePackagePromotionRecordsForWorkspace(record.stagingRoot, dirname(journalPath));
      return;
    }
    if (await exactOwnedSetRoot(record, record.stagingRoot)) {
      await rm(record.stagingRoot, { recursive: true, force: true });
      await rm(journalPath, { force: true });
      return;
    }
    if (
      (await exactSetRootIdentity(record, record.stagingRoot)) &&
      (await ownerToken(record.stagingRoot)) === null
    ) {
      try {
        await rmdir(record.stagingRoot);
        await rm(journalPath, { force: true });
        return;
      } catch (error) {
        if (!isMissingPathError(error) && (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') {
          throw error;
        }
      }
    }
    const [stagingCandidate, finalCandidate] = await Promise.all([
      lstat(record.stagingRoot).catch(() => null),
      lstat(record.finalRoot).catch(() => null),
    ]);
    if (!stagingCandidate && !finalCandidate) {
      await rm(journalPath, { force: true });
      return;
    }
    console.warn(
      `[quick-look-set-promotion] Refusing to remove an unowned or replaced package set: ${record.stagingRoot}`
    );
  } finally {
    releaseMutationBlock();
  }
}

export async function importQuickLookGenerationIntoWorkspaceRoot(
  snapshot: VerifiedQuickLookGenerationSnapshot,
  targetRoot: string,
  deps: QuickLookPackageImportDeps
): Promise<
  ImportFileResult & { records: Array<{ recordId: string; destPath: string; relPath: string }> }
> {
  const firstSnapshot = snapshot.records[0];
  if (!firstSnapshot) throw new Error('Quick Look generation contains no records.');
  if (snapshot.records.length === 1) {
    const promoted = await importQuickLookPackageIntoWorkspaceRoot(firstSnapshot, targetRoot, deps);
    return {
      ...promoted,
      records: [
        {
          recordId: firstSnapshot.recordId,
          destPath: promoted.destPath,
          relPath: promoted.relPath,
        },
      ],
    };
  }

  const realTarget = await realpath(targetRoot);
  if (!(await stat(realTarget)).isDirectory()) {
    throw new Error(`Import target is not a directory: ${targetRoot}`);
  }
  if (!(await isAdmittedWorkspaceDestination(deps.db, deps.managedRootDir, realTarget))) {
    throw new Error('Refusing to import into an unknown workspace root.');
  }

  const mutationRoot = findManagedRepoRoot(realTarget) ?? realTarget;
  return withQuickLookWorkspacePublicationLock(deps.db, mutationRoot, async () => {
    const sourceKey = quickLookSetRecordKey(snapshot, realTarget);
    const recordKey = deps.independentCopies
      ? createHash('sha256')
          .update('independent:' + sourceKey)
          .digest('hex')
      : sourceKey;
    const recordPath = join(deps.promotionJournalRoot, `set-${recordKey}.json`);
    if (await lstat(recordPath).catch(() => null)) {
      await recoverQuickLookSetPromotionRecord(recordPath, deps);
    }
    const prior = await readQuickLookSetRecord(recordPath);
    if (prior?.recordKey === recordKey) {
      if (
        prior.state === 'completed' &&
        isCanonicalQuickLookSetRecord(prior) &&
        (await verifyQuickLookSetAtRoot(prior, prior.finalRoot))
      ) {
        await retainImportedPackages(
          deps,
          targetRoot,
          prior.records.map((record) => join(prior.finalRoot, record.childName))
        );
        return quickLookSetResult(prior, targetRoot);
      }
      throw new Error(
        'DNAForge retained unresolved Quick Look recovery state for this destination instead of risking user data.'
      );
    }

    const extension = extname(snapshot.sourceFileName);
    const sourceStem = snapshot.sourceFileName.slice(
      0,
      snapshot.sourceFileName.length - extension.length
    );
    const safeGroupStem =
      sourceStem
        .trim()
        .replace(/[/\\:*?"<>|]+/gu, '-')
        .replace(/^[.\s]+|[.\s]+$/gu, '') || 'Imported sequences';
    const token = randomUUID();
    let finalRoot: string | null = null;
    let journal: QuickLookSetPromotionRecord | null = null;
    for (let suffix = 0; suffix <= 1000; suffix += 1) {
      const candidate = join(
        realTarget,
        suffix === 0 ? safeGroupStem : `${safeGroupStem} (${suffix})`
      );
      try {
        await mkdir(candidate, { recursive: false, mode: 0o700 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EEXIST' && suffix < 1000) continue;
        throw error;
      }
      try {
        const identity = await physicalDirectoryIdentity(candidate);
        if (!identity) throw new Error('Quick Look set destination is not a physical directory.');
        journal = {
          schema: QUICK_LOOK_SET_PROMOTION_SCHEMA,
          state: 'active',
          recordKey,
          token,
          realTarget,
          stagingRoot: candidate,
          finalRoot: candidate,
          device: identity.device,
          inode: identity.inode,
          sourceFileName: snapshot.sourceFileName,
          records: [],
          committed: false,
        };
        await writeQuickLookSetRecord(recordPath, journal);
        await writeFile(
          join(candidate, QUICK_LOOK_PROMOTION_OWNER_FILE),
          `${JSON.stringify({ token })}\n`,
          { flag: 'wx', mode: 0o600 }
        );
        finalRoot = candidate;
        break;
      } catch (error) {
        if ((await ownerToken(candidate)) === token) {
          await rm(candidate, { recursive: true, force: true });
          await rm(recordPath, { force: true });
        } else {
          await rmdir(candidate).catch(() => undefined);
          if (!(await lstat(candidate).catch(() => null))) {
            await rm(recordPath, { force: true });
          }
        }
        throw error;
      }
    }
    if (!finalRoot || !journal) {
      throw new Error('Could not choose a collision-free Quick Look group name.');
    }

    const stagingRoot = finalRoot;
    let published = false;
    try {
      const recordEntries: QuickLookSetPromotionRecord['records'][number][] = [];
      for (const record of snapshot.records) {
        const promoted = await importQuickLookPackageIntoWorkspaceRootLocked(
          record,
          stagingRoot,
          deps,
          {
            commit: false,
            recover: false,
          }
        );
        recordEntries.push({
          recordId: record.recordId,
          childName: basename(dirname(promoted.destPath)),
          productRelativePath: record.productRelativePath,
          files: deps.independentCopies
            ? await Promise.all(
                record.files.map(async (file) =>
                  file.relativePath === '.forge/plasmid.json'
                    ? {
                        ...file,
                        sha256: await sha256File(
                          join(dirname(promoted.destPath), file.relativePath)
                        ),
                      }
                    : file
                )
              )
            : record.files,
        });
      }
      journal = { ...journal, records: recordEntries };
      await writeQuickLookSetRecord(recordPath, journal);
      await retirePackagePromotionRecordsForWorkspace(stagingRoot, deps.promotionJournalRoot);
      if (!(await verifyQuickLookSetAtRoot(journal, finalRoot))) {
        throw new Error('Copied Quick Look package set does not match its verified snapshot.');
      }

      journal = { ...journal, state: 'completed', committed: false };
      await writeQuickLookSetRecord(recordPath, journal);
      await rm(join(finalRoot, QUICK_LOOK_PROMOTION_OWNER_FILE), { force: true });
      published = true;
      let committed = false;
      const repoRoot = findManagedRepoRoot(realTarget);
      if (repoRoot) {
        try {
          const forceInclude = journal.records.flatMap((entry) =>
            entry.files.map((file) =>
              fromPackageRelative(file.relativePath, join(finalRoot, entry.childName))
            )
          );
          committed =
            (await commitAllIfDirty(repoRoot, `Import ${relative(realTarget, finalRoot)}`, {
              forceInclude,
            })) !== null;
        } catch (error) {
          console.warn('[quick-look-set-promotion] packages published but commit failed:', error);
        }
      }
      journal = { ...journal, committed };
      await writeQuickLookSetRecord(recordPath, journal);
      const completedGroupRoot = journal.finalRoot;
      await retainImportedPackages(
        deps,
        targetRoot,
        journal.records.map((record) => join(completedGroupRoot, record.childName))
      );
      return quickLookSetResult(journal, targetRoot);
    } finally {
      if (!published && (await exactOwnedSetRoot(journal, stagingRoot))) {
        await retirePackagePromotionRecordsForWorkspace(stagingRoot, deps.promotionJournalRoot);
        await rm(stagingRoot, { recursive: true, force: true });
        await rm(recordPath, { force: true });
      } else if (
        !published &&
        (await exactSetRootIdentity(journal, stagingRoot)) &&
        (await ownerToken(stagingRoot)) === null
      ) {
        await rmdir(stagingRoot).catch(() => undefined);
        if (!(await lstat(stagingRoot).catch(() => null))) {
          await rm(recordPath, { force: true });
        }
      }
    }
  });
}


function preparedWorkspaceIdentityMatches(
  workspace: PreparedQuickLookWorkspace,
  identity: { device: string; inode: string } | null
): boolean {
  return (
    identity !== null &&
    identity.device === workspace.containerDevice &&
    identity.inode === workspace.containerInode
  );
}

async function readPreparedWorkspaceOwnerToken(
  workspace: PreparedQuickLookWorkspace
): Promise<string | null> {
  const tokenPath = join(workspace.workspaceContainerPath, QUICK_LOOK_WORKSPACE_OWNER_FILE);
  try {
    const value = JSON.parse(await readFile(tokenPath, 'utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const token = (value as Record<string, unknown>).token;
    return typeof token === 'string' ? token : null;
  } catch (error) {
    if (!isMissingPathError(error)) {
      console.warn(
        `[workspace-git] Failed to read prepared workspace owner token at ${tokenPath}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
    return null;
  }
}

async function retirePackagePromotionRecordsForWorkspace(
  workspaceRoot: string,
  packagePromotionJournalRoot: string
): Promise<void> {
  const entries = await readdir(packagePromotionJournalRoot, { withFileTypes: true }).catch(
    () => []
  );
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const path = join(packagePromotionJournalRoot, entry.name);
    const record = await readPromotionRecord(path);
    if (
      record &&
      entry.name === `${record.recordKey}.json` &&
      isSameOrDescendant(workspaceRoot, record.realTarget)
    ) {
      await rm(path, { force: true });
      continue;
    }
    const setRecord = await readQuickLookSetRecord(path);
    if (
      setRecord &&
      entry.name === `set-${setRecord.recordKey}.json` &&
      isCanonicalQuickLookSetRecord(setRecord) &&
      isSameOrDescendant(workspaceRoot, setRecord.realTarget)
    ) {
      await rm(path, { force: true });
    }
  }
}

export async function prepareQuickLookDestinationWorkspace(
  displayName: string,
  deps: QuickLookWorkspacePreparationDeps
): Promise<PreparedQuickLookWorkspace> {
  const { managedRootDir, preparationJournalRoot } = deps;
  const name = displayName.trim() || 'My Workspace';
  const workspaceUuid = randomUUID();
  const ownerToken = randomUUID();
  const createdAt = Date.now();
  await mkdir(managedRootDir, { recursive: true });
  const realManagedRoot = await realpath(managedRootDir);
  const workspaceContainerPath = join(realManagedRoot, workspaceUuid);
  const repoPath = join(workspaceContainerPath, 'repo');
  const recordKey = createHash('sha256').update(workspaceUuid).digest('hex');
  const journalPath = join(preparationJournalRoot, `${recordKey}.json`);
  let prepared: PreparedQuickLookWorkspace | null = null;
  let releaseMutationBlock: (() => void) | null = null;

  const reservedRecord: QuickLookWorkspacePreparationRecord = {
    schema: QUICK_LOOK_WORKSPACE_PREPARATION_SCHEMA,
    state: 'reserved',
    recordKey,
    workspaceUuid,
    displayName: name,
    ownerToken,
    workspaceContainerPath,
    repoPath,
    containerDevice: null,
    containerInode: null,
    createdAt,
  };
  await writeWorkspacePreparationRecord(journalPath, reservedRecord);
  try {
    await mkdir(workspaceContainerPath, { recursive: false, mode: 0o700 });
    releaseMutationBlock = await beginQuickLookRendererMutationBlock(workspaceContainerPath);
    const identity = await physicalDirectoryIdentity(workspaceContainerPath);
    if (!identity) {
      throw new Error('Quick Look destination project is not a physical directory.');
    }
    prepared = {
      workspaceUuid,
      repoPath,
      displayName: name,
      workspaceContainerPath,
      ownerToken,
      containerDevice: identity.device,
      containerInode: identity.inode,
      journalPath,
      releaseMutationBlock,
    };
    await writeWorkspacePreparationRecord(journalPath, {
      ...reservedRecord,
      state: 'prepared',
      containerDevice: identity.device,
      containerInode: identity.inode,
    });
    await writeFile(
      join(workspaceContainerPath, QUICK_LOOK_WORKSPACE_OWNER_FILE),
      `${JSON.stringify({ token: ownerToken })}\n`,
      { flag: 'wx', mode: 0o600 }
    );
    await initializeEmptyManagedWorkspaceRepo(repoPath, workspaceUuid, createdAt);
    return prepared;
  } catch (error) {
    try {
      if (prepared) {
        await discardPreparedQuickLookDestinationWorkspace(prepared, deps);
      } else {
        await rmdir(workspaceContainerPath).catch((cleanupError: unknown) => {
          if (!isMissingPathError(cleanupError)) throw cleanupError;
        });
        await rm(journalPath, { force: true });
      }
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Quick Look workspace preparation failed and its partial workspace could not be cleaned up.'
      );
    } finally {
      releaseMutationBlock?.();
    }
    throw error;
  }
}

export async function activatePreparedQuickLookDestinationWorkspace(
  workspace: PreparedQuickLookWorkspace,
  deps: QuickLookWorkspacePreparationDeps
): Promise<void> {
  const identity = await physicalDirectoryIdentity(workspace.workspaceContainerPath).catch(
    () => null
  );
  if (!preparedWorkspaceIdentityMatches(workspace, identity)) {
    throw new Error('Prepared Quick Look destination was replaced before activation.');
  }
  if ((await readPreparedWorkspaceOwnerToken(workspace)) !== workspace.ownerToken) {
    throw new Error('Prepared Quick Look destination lost its owner marker before activation.');
  }
  const journal = workspacePreparationRecordFromUnknown(
    JSON.parse(await readFile(workspace.journalPath, 'utf8')) as unknown
  );
  if (
    !journal ||
    journal.state !== 'prepared' ||
    journal.recordKey !== basename(workspace.journalPath, '.json') ||
    journal.workspaceUuid !== workspace.workspaceUuid ||
    journal.repoPath !== workspace.repoPath ||
    journal.ownerToken !== workspace.ownerToken ||
    journal.containerDevice !== workspace.containerDevice ||
    journal.containerInode !== workspace.containerInode
  ) {
    throw new Error('Prepared Quick Look destination journal no longer matches its workspace.');
  }

  const publishRevisions = await stageNewProjectSequenceRevisions(
    deps.db,
    workspace.repoPath,
    deps.deferredPackageRoots ?? []
  );
  deps.db
    .transaction(() => {
      const inserted = deps.db
        .prepare(
          `INSERT INTO workspaces
         (name, path, repo_uuid, origin_path, created_at, last_opened_at)
       VALUES (?, ?, ?, NULL, ?, ?)`
        )
        .run(
          workspace.displayName,
          workspace.repoPath,
          workspace.workspaceUuid,
          journal.createdAt,
          Date.now()
        );
      publishRevisions(Number(inserted.lastInsertRowid));
    })
    .immediate();

  await Promise.all([
    rm(join(workspace.workspaceContainerPath, QUICK_LOOK_WORKSPACE_OWNER_FILE), { force: true }),
    rm(workspace.journalPath, { force: true }),
  ]).catch((error: unknown) =>
    console.warn(
      '[quick-look-promotion] Could not retire published workspace recovery state:',
      error
    )
  );
}

export async function discardPreparedQuickLookDestinationWorkspace(
  workspace: PreparedQuickLookWorkspace,
  deps: QuickLookWorkspacePreparationDeps
): Promise<void> {
  const releaseMutationBlock = await beginQuickLookRendererMutationBlock(
    workspace.workspaceContainerPath
  );
  try {
    const identity = await physicalDirectoryIdentity(workspace.workspaceContainerPath).catch(
      () => null
    );
    if (!preparedWorkspaceIdentityMatches(workspace, identity)) {
      throw new Error('Refusing to discard a replaced Quick Look destination project.');
    }
    if ((await readPreparedWorkspaceOwnerToken(workspace)) !== workspace.ownerToken) {
      throw new Error('Refusing to discard an unowned Quick Look destination project.');
    }
    const row = deps.db
      .prepare('SELECT id FROM workspaces WHERE repo_uuid = ? AND path = ?')
      .get(workspace.workspaceUuid, workspace.repoPath) as { id: number } | undefined;
    if (row) {
      throw new Error('Refusing to discard a published Quick Look destination project.');
    }

    await rm(workspace.workspaceContainerPath, { recursive: true, force: true });
    await retirePackagePromotionRecordsForWorkspace(
      workspace.repoPath,
      deps.packagePromotionJournalRoot
    );
    await rm(workspace.journalPath, { force: true });
  } finally {
    releaseMutationBlock();
  }
}

async function recoverQuickLookDestinationWorkspaceRecord(
  journalPath: string,
  deps: QuickLookWorkspacePreparationDeps
): Promise<void> {
  let record: QuickLookWorkspacePreparationRecord | null = null;
  try {
    record = workspacePreparationRecordFromUnknown(
      JSON.parse(await readFile(journalPath, 'utf8')) as unknown
    );
  } catch {}
  if (!record || basename(journalPath) !== `${record.recordKey}.json`) {
    console.warn(
      `[quick-look-promotion] Leaving unreadable workspace preparation record untouched: ${journalPath}`
    );
    return;
  }
  const realManagedRoot = await realpath(deps.managedRootDir).catch(() => null);
  if (
    !realManagedRoot ||
    dirname(record.workspaceContainerPath) !== realManagedRoot ||
    basename(record.workspaceContainerPath) !== record.workspaceUuid
  ) {
    console.warn(
      `[quick-look-promotion] Refusing workspace preparation recovery outside the managed root: ${record.workspaceContainerPath}`
    );
    return;
  }

  const published = deps.db
    .prepare('SELECT id FROM workspaces WHERE repo_uuid = ? AND path = ?')
    .get(record.workspaceUuid, record.repoPath) as { id: number } | undefined;
  if (published) {
    const identity = await physicalDirectoryIdentity(record.workspaceContainerPath).catch(
      () => null
    );
    if (
      record.state !== 'prepared' ||
      record.containerDevice === null ||
      record.containerInode === null ||
      identity?.device !== record.containerDevice ||
      identity.inode !== record.containerInode
    ) {
      console.warn(
        `[quick-look-promotion] Retaining published workspace recovery state after identity drift: ${record.workspaceContainerPath}`
      );
      return;
    }
    await rm(join(record.workspaceContainerPath, QUICK_LOOK_WORKSPACE_OWNER_FILE), {
      force: true,
    });
    await rm(journalPath, { force: true });
    return;
  }

  const candidate = await lstat(record.workspaceContainerPath).catch(() => null);
  if (!candidate) {
    await retirePackagePromotionRecordsForWorkspace(
      record.repoPath,
      deps.packagePromotionJournalRoot
    );
    await rm(journalPath, { force: true });
    return;
  }

  if (record.state === 'reserved') {
    try {
      await rmdir(record.workspaceContainerPath);
    } catch (error) {
      if (!isMissingPathError(error)) {
        console.warn(
          `[quick-look-promotion] Retaining a nonempty unbound workspace reservation: ${record.workspaceContainerPath}`
        );
        return;
      }
    }
    await rm(journalPath, { force: true });
    return;
  }

  if (record.containerDevice === null || record.containerInode === null) return;
  const releaseMutationBlock = await beginQuickLookRendererMutationBlock(
    record.workspaceContainerPath
  );
  const workspace: PreparedQuickLookWorkspace = {
    workspaceUuid: record.workspaceUuid,
    repoPath: record.repoPath,
    displayName: record.displayName,
    workspaceContainerPath: record.workspaceContainerPath,
    ownerToken: record.ownerToken,
    containerDevice: record.containerDevice,
    containerInode: record.containerInode,
    journalPath,
    releaseMutationBlock,
  };
  try {
    const token = await readPreparedWorkspaceOwnerToken(workspace);
    if (token === null) {
      try {
        await rmdir(record.workspaceContainerPath);
        await rm(journalPath, { force: true });
      } catch {
        console.warn(
          `[quick-look-promotion] Retaining an unowned nonempty prepared workspace: ${record.workspaceContainerPath}`
        );
      }
      return;
    }
    await discardPreparedQuickLookDestinationWorkspace(workspace, deps);
  } finally {
    releaseMutationBlock();
  }
}

export async function recoverQuickLookDestinationWorkspaces(
  deps: QuickLookWorkspacePreparationDeps
): Promise<void> {
  await mkdir(deps.preparationJournalRoot, { recursive: true });
  const entries = await readdir(deps.preparationJournalRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    await recoverQuickLookDestinationWorkspaceRecord(
      join(deps.preparationJournalRoot, entry.name),
      deps
    );
  }
}

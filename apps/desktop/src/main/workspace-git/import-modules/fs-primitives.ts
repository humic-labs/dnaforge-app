import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, mkdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type Database from 'better-sqlite3';
import {
  MANAGED_WORKSPACE_MARKER,
  type ImportProgressStatus,
  type ManagedWorkspaceLargeFile,
  type ManagedWorkspaceLargeFilePolicy,
} from '../../../shared/workspace-git-types';
import { sequencePackageMetaPaths, sequencePackagePaths } from '../../../db/sequence-package';
import { retainSequencePackagesInOrder } from '../../retain-sequence-package';
import { assertSharedProjectContentWritable } from '../../shared-project-write-access';
import { withKnownWorkspacePathMutation } from '../../workspace-sync-mutation-lease';
import {
  beginQuickLookRendererMutationBlock,
  commitAllIfDirty,
  initManagedRepo,
  withManagedWorkspaceMutationLock,
} from '../index';
import { findKnownWorkspaceRoot } from '../known-workspace-scope';
import type {
  materializeImportedSequencePackages,
  PackageImportFileOps,
} from '../sequence-package-import';

export type ImportProgressUpdate = {
  status: ImportProgressStatus;
  filesCopied: number;
  totalFiles: number;
  bytesCopied: number;
  totalBytes: number;
};

export type PhysicalFileIdentity = { dev: number; ino: number };

export interface ImportManagedWorkspaceDeps {
  db: Database.Database;
  managedRootDir: string;
  displayName?: string;
  largeFileThresholdBytes?: number;
  largeFilePolicy?: ManagedWorkspaceLargeFilePolicy;
  resolveLargeFilePolicy?: (
    files: ManagedWorkspaceLargeFile[],
    thresholdBytes: number
  ) => Promise<ManagedWorkspaceLargeFilePolicy | 'cancel'>;
  onProgress?: (update: ImportProgressUpdate) => void;
  commitAllIfDirty?: typeof commitAllIfDirty;
}

export interface ImportFileIntoWorkspaceDeps {
  db: Database.Database;
  managedRootDir: string;
  mutationLease?: () => void;
  sequenceImportFileOps?: {
    link?: (existingPath: string, newPath: string) => Promise<void>;
    mkdir?: (path: string) => Promise<void>;
    rename?: (oldPath: string, newPath: string) => Promise<void>;
  };
  sequencePackageFileOps?: PackageImportFileOps;
  sequencePackageMaterializer?: typeof materializeImportedSequencePackages;
  commitAllIfDirty?: typeof commitAllIfDirty;
}

export interface QuickLookWorkspacePreparationDeps extends ImportFileIntoWorkspaceDeps {
  readonly deferredPackageRoots?: string[];
  readonly preparationJournalRoot: string;
  readonly packagePromotionJournalRoot: string;
}

export interface QuickLookPackageImportDeps extends ImportFileIntoWorkspaceDeps {
  readonly deferredPackageRoots?: string[];
  readonly independentCopies?: boolean;
  readonly promotionJournalRoot: string;
}

export async function withQuickLookWorkspacePublicationLock<T>(
  db: Database.Database,
  mutationRoot: string,
  operation: () => Promise<T>
): Promise<T> {
  return withKnownWorkspacePathMutation(db, [mutationRoot], async () => {
    const releaseRendererMutations = await beginQuickLookRendererMutationBlock(mutationRoot);
    try {
      return await withManagedWorkspaceMutationLock(mutationRoot, operation);
    } finally {
      releaseRendererMutations();
    }
  });
}

export function findManagedRepoRoot(startDir: string): string | null {
  let dir = startDir;
  for (let i = 0; i < 64; i += 1) {
    if (existsSync(join(dir, MANAGED_WORKSPACE_MARKER))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function sha256Stream(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function assertExpectedSourceDigest(
  copiedPath: string,
  expectedSourceSha256: string | undefined
): Promise<void> {
  if (!expectedSourceSha256) return;
  if (!/^[0-9a-f]{64}$/.test(expectedSourceSha256)) {
    throw new Error('The sequence import preview carried an invalid source digest.');
  }
  if ((await sha256File(copiedPath)) !== expectedSourceSha256) {
    throw new Error(
      'The selected DNA sequence changed after preview. Review the updated package list before importing.'
    );
  }
}

export async function physicalFileIdentity(path: string): Promise<PhysicalFileIdentity> {
  const identity = await lstat(path);
  return { dev: identity.dev, ino: identity.ino };
}

export async function unlinkIfIdentityMatches(
  path: string,
  expected: PhysicalFileIdentity
): Promise<boolean> {
  let current: Awaited<ReturnType<typeof lstat>>;
  try {
    current = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  if (current.dev !== expected.dev || current.ino !== expected.ino) return false;
  await unlink(path);
  return true;
}

export async function rmdirIfIdentityMatches(
  path: string,
  expected: PhysicalFileIdentity
): Promise<boolean> {
  let current: Awaited<ReturnType<typeof lstat>>;
  try {
    current = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  if (!current.isDirectory() || current.dev !== expected.dev || current.ino !== expected.ino) {
    return false;
  }
  await rmdir(path);
  return true;
}

export async function claimEmptyDirectoryNoClobber(
  path: string,
  createDirectory: (path: string) => Promise<void>
): Promise<PhysicalFileIdentity> {
  await createDirectory(path);
  const claimed = await lstat(path);
  if (!claimed.isDirectory()) {
    throw new Error(`SEQUENCE_IMPORT_CLAIM_CHANGED: "${path}" is no longer the claimed directory.`);
  }
  return { dev: claimed.dev, ino: claimed.ino };
}

export function requiredGitFilesForProducts(productPaths: readonly string[] | undefined): string[] {
  return (productPaths ?? []).flatMap((productPath) => [
    productPath,
    sequencePackagePaths(dirname(productPath)).metaPath,
  ]);
}

export function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function validatedExpectedRelPath(
  targetRoot: string,
  expectedRelPath: string | undefined
): string | undefined {
  if (expectedRelPath === undefined) return undefined;
  const normalized = expectedRelPath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (
    normalized.length === 0 ||
    isAbsolute(normalized) ||
    /^[A-Za-z]:\//.test(normalized) ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error(
      `IMPORT_EXPECTED_PATH_OUTSIDE_ROOT: expectedRelPath must be a strict path relative to the target root: "${expectedRelPath}".`
    );
  }
  const lexicalRoot = resolve(targetRoot);
  const destination = resolve(lexicalRoot, normalized);
  const member = relative(lexicalRoot, destination);
  if (member === '' || isAbsolute(member) || member === '..' || member.startsWith(`..${sep}`)) {
    throw new Error(
      `IMPORT_EXPECTED_PATH_OUTSIDE_ROOT: expectedRelPath escapes the target root: "${expectedRelPath}".`
    );
  }
  return member;
}

export function isSameOrDescendant(parentPath: string, candidatePath: string): boolean {
  const child = relative(parentPath, candidatePath);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
}

export async function isAdmittedWorkspaceDestination(
  db: Database.Database,
  managedRootDir: string,
  realTarget: string
): Promise<boolean> {
  return (await findKnownWorkspaceRoot(realTarget, { db, managedRootDir })) !== null;
}

export async function assertKnownImportDestination(
  targetPath: string,
  deps: ImportFileIntoWorkspaceDeps
): Promise<void> {
  const workspaceRoot = await findKnownWorkspaceRoot(targetPath, deps);
  if (!workspaceRoot) {
    throw new Error('Refusing to import into an unknown project root.');
  }
  assertSharedProjectContentWritable(deps.db, workspaceRoot);
}

export async function retainImportedPackages(
  deps: Pick<QuickLookPackageImportDeps, 'db' | 'managedRootDir' | 'deferredPackageRoots'>,
  targetRoot: string,
  packageRoots: readonly string[]
): Promise<void> {
  if (packageRoots.length === 0) return;
  if (deps.deferredPackageRoots) {
    deps.deferredPackageRoots.push(...packageRoots);
    return;
  }
  const workspaceRoot = await findKnownWorkspaceRoot(targetRoot, deps);
  if (!workspaceRoot) throw new Error('The imported package has no owning project.');
  const physicalWorkspace = await realpath(workspaceRoot);
  await retainSequencePackagesInOrder(deps.db, {
    workspaceRoot: physicalWorkspace,
    packageRoots,
  });
}

export function sequenceRootsFromPackageFiles(paths: readonly string[]): string[] {
  return paths.flatMap((path) =>
    sequencePackageMetaPaths(dirname(dirname(path))).includes(path) ? [dirname(dirname(path))] : []
  );
}

export async function initializeEmptyManagedWorkspaceRepo(
  repoPath: string,
  workspaceUuid: string,
  createdAt: number
): Promise<void> {
  await mkdir(repoPath, { recursive: false, mode: 0o700 });
  await writeFile(
    join(repoPath, MANAGED_WORKSPACE_MARKER),
    `${JSON.stringify({ schema: 1, workspaceUuid, originPath: null, importedAt: createdAt }, null, 2)}\n`,
    'utf8'
  );
  await initManagedRepo(repoPath);
  await commitAllIfDirty(repoPath, 'Create workspace');
}

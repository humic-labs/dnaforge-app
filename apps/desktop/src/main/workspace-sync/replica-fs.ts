import { createHash } from 'node:crypto';
import { link, lstat, mkdir, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { WorkspaceSyncBundle, WorkspaceSyncManifestFileV1 } from '@waypoint/share-bundle';
import { flushFile } from '../fs-durability';
import { flushManagedCommitDurably } from '../workspace-git';
import {
  hashWorkspaceSyncFileOnDisk,
  materializeWorkspaceSyncFile,
} from '../workspace-sync-blob-cache';
import type { DesktopSyncWorkspaceSummaryResponse } from '../workspace-sync-project-types';

export class WorkspaceSyncPullConflictError extends Error {
  readonly code = 'SYNC_CONFLICT';

  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceSyncPullConflictError';
  }
}

export type ReplicaRenameFile = (sourcePath: string, destinationPath: string) => Promise<void>;
export type ReplicaInstallFile = (sourcePath: string, destinationPath: string) => Promise<void>;

export interface ReplicaDurabilityBarrier {
  flushFile(path: string): Promise<void>;
  flushDirectory(path: string): Promise<void>;
  flushGitCommit(repoPath: string, commitOid: string, paths: readonly string[]): Promise<void>;
}

export const DEFAULT_REPLICA_DURABILITY: ReplicaDurabilityBarrier = {
  flushFile: flushReplicaFileRequired,
  flushDirectory: flushReplicaDirectoryBestEffort,
  flushGitCommit: flushManagedCommitDurably,
};

export interface BackedUpReplicaFile {
  relativePath: string;
  backupPath: string;
  expectedContent: string;
}

export interface InstalledReplicaFile {
  relativePath: string;
  expectedContent: string;
}

export function managedWorkspaceMarker(
  remote: DesktopSyncWorkspaceSummaryResponse,
  workspaceUuid: string,
  nowMs: number
): string {
  return `${JSON.stringify(
    {
      schema: 1,
      workspaceUuid,
      restoredFromRemoteWorkspaceId: remote.workspaceId,
      restoredAt: nowMs,
    },
    null,
    2
  )}\n`;
}

export async function moveExistingReplicaFileToBackup(
  repoRootRealPath: string,
  stagingRoot: string,
  relativePath: string,
  expectedContent: string | null,
  renameFile: ReplicaRenameFile,
  durability: ReplicaDurabilityBarrier,
  rememberBackup: (backup: BackedUpReplicaFile) => void
): Promise<void> {
  let destination: string;
  let destinationStat;
  try {
    destination = await resolvePathWithVerifiedParent(
      repoRootRealPath,
      join(repoRootRealPath, relativePath),
      false
    );
    destinationStat = await lstat(destination);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      if (expectedContent !== null) {
        throw new WorkspaceSyncPullConflictError(
          `Local file was deleted while the remote replica was staged: ${relativePath}`
        );
      }
      return;
    }
    throw error;
  }
  if (destinationStat.isSymbolicLink() || !destinationStat.isFile()) {
    throw new Error('Synced project destination is not a regular file.');
  }
  const currentContent = (await hashWorkspaceSyncFileOnDisk(destination)).sha256;
  if (expectedContent === null || currentContent !== expectedContent) {
    throw new WorkspaceSyncPullConflictError(
      `Local file changed while the remote replica was staged: ${relativePath}`
    );
  }

  const backupPath = join(stagingRoot, '.backup', relativePath);
  await ensureNoSymlinkDirectoryChain(stagingRoot, dirname(backupPath));
  destination = await resolvePathWithVerifiedParent(repoRootRealPath, destination, false);
  await renameFile(destination, backupPath);

  rememberBackup({ relativePath, backupPath, expectedContent });
  await durability.flushFile(backupPath);
  await durability.flushDirectory(dirname(destination));
  await flushReplicaDirectoryChain(durability, dirname(backupPath), stagingRoot);
  const backedUpContent = (await hashWorkspaceSyncFileOnDisk(backupPath)).sha256;
  if (backedUpContent !== expectedContent) {
    throw new WorkspaceSyncPullConflictError(
      `Local file changed while it was moved into replica recovery: ${relativePath}`
    );
  }
}

export async function captureExpectedReplicaContents(
  repoRootRealPath: string,
  paths: readonly string[]
): Promise<Map<string, string>> {
  const contents = new Map<string, string>();
  for (const relativePath of paths) {
    try {
      const destination = await resolvePathWithVerifiedParent(
        repoRootRealPath,
        join(repoRootRealPath, relativePath),
        false
      );
      const destinationStat = await lstat(destination);
      if (destinationStat.isSymbolicLink() || !destinationStat.isFile()) {
        throw new Error('Synced project destination is not a regular file.');
      }
      contents.set(relativePath, (await hashWorkspaceSyncFileOnDisk(destination)).sha256);
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
    }
  }
  return contents;
}

export async function assertReplicaBackupsUnchanged(
  backups: readonly BackedUpReplicaFile[]
): Promise<void> {
  for (const backup of backups) {
    if ((await hashWorkspaceSyncFileOnDisk(backup.backupPath)).sha256 !== backup.expectedContent) {
      throw new WorkspaceSyncPullConflictError(
        `Replica recovery copy changed before finalization: ${backup.relativePath}`
      );
    }
  }
}

export async function assertInstalledReplicaFilesUnchanged(
  repoRootRealPath: string,
  installed: readonly InstalledReplicaFile[]
): Promise<void> {
  for (const file of installed) {
    const destination = await resolvePathWithVerifiedParent(
      repoRootRealPath,
      resolve(repoRootRealPath, file.relativePath),
      false
    );
    let destinationStat;
    try {
      destinationStat = await lstat(destination);
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        throw new WorkspaceSyncPullConflictError(
          `Installed replica file disappeared before finalization: ${file.relativePath}`
        );
      }
      throw error;
    }
    if (destinationStat.isSymbolicLink() || !destinationStat.isFile()) {
      throw new WorkspaceSyncPullConflictError(
        `Installed replica path changed before finalization: ${file.relativePath}`
      );
    }
    if ((await hashWorkspaceSyncFileOnDisk(destination)).sha256 !== file.expectedContent) {
      throw new WorkspaceSyncPullConflictError(
        `Installed replica file changed before finalization: ${file.relativePath}`
      );
    }
  }
}

export async function cleanupReplicaStaging(stagingRoot: string): Promise<void> {
  await rm(stagingRoot, { recursive: true, force: true });
}

export async function cleanupStagingBestEffort(
  stagingRoot: string,
  cleanupStaging: (path: string) => Promise<void>
): Promise<void> {
  try {
    await cleanupStaging(stagingRoot);
  } catch (error) {
    console.warn(
      `[workspace-sync] Could not remove completed replica staging at ${stagingRoot}:`,
      error instanceof Error ? error.message : String(error)
    );
  }
}

export async function flushReplicaFileRequired(path: string): Promise<void> {
  await flushFile(path);
}

export async function flushReplicaDirectoryBestEffort(path: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(path, 'r');
    await handle.sync();
  } catch (error) {
    if (process.platform !== 'win32') throw error;
  } finally {
    await handle?.close();
  }
}

export async function flushReplicaDirectoryChain(
  durability: ReplicaDurabilityBarrier,
  startPath: string,
  rootPath: string
): Promise<void> {
  const directories = new Set<string>();
  collectReplicaDirectoryChain(directories, startPath, rootPath);
  for (const directoryPath of replicaDirectoriesChildFirst(directories, rootPath)) {
    await durability.flushDirectory(directoryPath);
  }
}

export function collectReplicaDirectoryChain(
  directories: Set<string>,
  startPath: string,
  rootPath: string
): void {
  const root = resolve(rootPath);
  let current = resolve(startPath);
  const fromRoot = relative(root, current);
  if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) {
    throw new Error('Replica durability directory escapes its owned root.');
  }
  directories.add(current);
  while (current !== root) {
    current = dirname(current);
    directories.add(current);
  }
}

export function replicaDirectoriesChildFirst(
  directories: ReadonlySet<string>,
  rootPath: string
): string[] {
  const root = resolve(rootPath);
  return [...directories].sort((left, right) => {
    const leftRelative = relative(root, left);
    const rightRelative = relative(root, right);
    const leftDepth = leftRelative === '' ? 0 : leftRelative.split(sep).length;
    const rightDepth = rightRelative === '' ? 0 : rightRelative.split(sep).length;
    return rightDepth - leftDepth || left.localeCompare(right);
  });
}

export async function rollbackReplicaFiles(
  repoRootRealPath: string,
  installed: readonly InstalledReplicaFile[],
  backups: readonly BackedUpReplicaFile[],
  renameFile: ReplicaRenameFile,
  durability: ReplicaDurabilityBarrier
): Promise<void> {
  const preservedConcurrentPaths = new Set<string>();
  for (const file of [...installed].reverse()) {
    let currentContent: string;
    let destination: string;
    try {
      destination = await resolvePathWithVerifiedParent(
        repoRootRealPath,
        resolve(repoRootRealPath, file.relativePath),
        false
      );
      currentContent = (await hashWorkspaceSyncFileOnDisk(destination)).sha256;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') continue;
      throw error;
    }
    if (currentContent !== file.expectedContent) {
      preservedConcurrentPaths.add(file.relativePath);
      continue;
    }
    await rm(destination, { force: true });
    await durability.flushDirectory(dirname(destination));
  }

  for (const file of [...backups].reverse()) {
    if (preservedConcurrentPaths.has(file.relativePath)) continue;
    const destination = await resolvePathWithVerifiedParent(
      repoRootRealPath,
      resolve(repoRootRealPath, file.relativePath)
    );
    try {
      await lstat(destination);
      throw new Error(
        `Replica rollback destination was recreated concurrently: ${file.relativePath}`
      );
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
    }
    await ensureNoSymlinkDirectoryChain(repoRootRealPath, dirname(destination));
    await renameFile(file.backupPath, destination);
    await durability.flushFile(destination);
    await durability.flushDirectory(dirname(file.backupPath));
    await flushReplicaDirectoryChain(durability, dirname(destination), repoRootRealPath);
  }
}

export async function flushFreshRestoreDurably(input: {
  durability: ReplicaDurabilityBarrier;
  managedRootRealPath: string;
  workspacePath: string;
  repoPath: string;
  localHeadSha: string;
  operationPaths: readonly string[];
}): Promise<void> {
  const repoRootRealPath = await realpath(input.repoPath);
  const workspaceRealPath = await realpath(input.workspacePath);
  const uniquePaths = [...new Set(input.operationPaths)];
  const repoDirectories = new Set<string>();
  for (const relativePath of uniquePaths) {
    let filePath: string;
    try {
      filePath = await resolvePathWithVerifiedParent(
        repoRootRealPath,
        resolve(repoRootRealPath, relativePath),
        false
      );
      const stat = await lstat(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Restored managed path is not a regular file: ${relativePath}`);
      }
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') continue;
      throw error;
    }
    await input.durability.flushFile(filePath);
    collectReplicaDirectoryChain(repoDirectories, dirname(filePath), repoRootRealPath);
  }
  for (const directoryPath of replicaDirectoriesChildFirst(repoDirectories, repoRootRealPath)) {
    await input.durability.flushDirectory(directoryPath);
  }
  await input.durability.flushGitCommit(input.repoPath, input.localHeadSha, uniquePaths);
  await input.durability.flushDirectory(workspaceRealPath);
  await input.durability.flushDirectory(input.managedRootRealPath);
}

export async function ensureManagedRootDir(managedRootDir: string): Promise<string> {
  await mkdir(managedRootDir, { recursive: true });
  return realpath(managedRootDir);
}

export async function ensureNoSymlinkDirectoryChain(
  rootRealPath: string,
  targetDirectory: string,
  createMissing = true
): Promise<string> {
  const root = resolve(rootRealPath);
  const physicalRoot = await realpath(root);
  const target = resolve(targetDirectory);
  assertPathInsideRoot(root, target, 'Synced project directory escapes its managed root.');

  const rootStat = await lstat(physicalRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Synced project root is not a regular directory.');
  }

  let current = physicalRoot;
  const relativeDirectory = relative(root, target);
  const segments = relativeDirectory === '' ? [] : relativeDirectory.split(sep);
  for (const segment of segments) {
    current = join(current, segment);
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      if (!createMissing || !isNodeError(error) || error.code !== 'ENOENT') throw error;
      await mkdir(current, { recursive: false });
      stat = await lstat(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Synced project directory chain contains a non-directory or link.');
    }
    const currentRealPath = await realpath(current);
    assertPathInsideRoot(
      physicalRoot,
      currentRealPath,
      'Synced project directory escapes its managed root.'
    );
    current = currentRealPath;
  }
  return current;
}

export async function resolvePathWithVerifiedParent(
  rootRealPath: string,
  destination: string,
  createParent = true
): Promise<string> {
  const resolvedDestination = resolve(destination);
  assertPathInsideRoot(
    rootRealPath,
    resolvedDestination,
    'Synced project file path escapes the managed repo.'
  );
  const verifiedParent = await ensureNoSymlinkDirectoryChain(
    rootRealPath,
    dirname(resolvedDestination),
    createParent
  );
  return join(verifiedParent, basename(resolvedDestination));
}

export async function reserveManagedWorkspacePath(input: {
  workspacePath: string;
  managedRootRealPath: string;
  workspaceUuid: string;
}): Promise<void> {
  try {
    await mkdir(input.workspacePath, { recursive: false });
  } catch (error) {
    if (isNodeError(error) && error.code === 'EEXIST') {
      throw new Error(`Managed workspace path already exists for ${input.workspaceUuid}.`);
    }
    throw error;
  }

  const workspaceRealPath = await realpath(input.workspacePath);
  assertPathInsideRoot(
    input.managedRootRealPath,
    workspaceRealPath,
    'Managed workspace path escapes the managed root.'
  );
}

export async function createTextFileInsideRepo(
  repoRootRealPath: string,
  destination: string,
  content: string | Uint8Array
): Promise<void> {
  const resolvedDestination = await resolvePathWithVerifiedParent(repoRootRealPath, destination);

  const handle = await open(resolvedDestination, 'wx');
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }

  const fileStat = await lstat(resolvedDestination);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new Error('Synced project file was not materialized as a regular file.');
  }

  const destinationRealPath = await realpath(resolvedDestination);
  assertPathInsideRoot(
    repoRootRealPath,
    destinationRealPath,
    'Synced project file escapes the managed repo.'
  );
}

export async function createVerifiedStreamFileInsideRepo(
  repoRootRealPath: string,
  destination: string,
  response: Response,
  expected: WorkspaceSyncManifestFileV1
): Promise<void> {
  if (!response.body) throw new Error(`Workspace file download was empty: ${expected.path}.`);
  const resolvedDestination = await resolvePathWithVerifiedParent(repoRootRealPath, destination);
  const handle = await open(resolvedDestination, 'wx');
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let sizeBytes = 0;
  let verified = false;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      const value = chunk.value;
      sizeBytes += value.byteLength;
      if (sizeBytes > expected.sizeBytes) {
        throw new Error(`Workspace file exceeded its accepted byte count: ${expected.path}.`);
      }
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const written = await handle.write(value, offset, value.byteLength - offset, null);
        if (written.bytesWritten <= 0) {
          throw new Error(`Workspace file could not be written completely: ${expected.path}.`);
        }
        offset += written.bytesWritten;
      }
    }
    const contentSha256 = hash.digest('hex');
    if (sizeBytes !== expected.sizeBytes || contentSha256 !== expected.contentSha256) {
      throw new Error(`Workspace file failed integrity verification: ${expected.path}.`);
    }
    await handle.sync();
    verified = true;
  } finally {
    if (!verified) await reader.cancel().catch(() => undefined);
    await handle.close();
    if (!verified) await rm(resolvedDestination, { force: true }).catch(() => undefined);
  }

  const fileStat = await lstat(resolvedDestination);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new Error('Synced project file was not materialized as a regular file.');
  }
  const destinationRealPath = await realpath(resolvedDestination);
  assertPathInsideRoot(
    repoRootRealPath,
    destinationRealPath,
    'Synced project file escapes the managed repo.'
  );
}

export async function replaceStagedFileInsideRepo(
  repoRootRealPath: string,
  destination: string,
  stagedPath: string,
  installFile: ReplicaInstallFile = installStagedFileNoReplace,
  durability: ReplicaDurabilityBarrier = DEFAULT_REPLICA_DURABILITY,
  stagingRoot: string = dirname(stagedPath)
): Promise<void> {
  await preflightReplaceDestination(repoRootRealPath, destination);
  const resolvedDestination = await resolvePathWithVerifiedParent(
    repoRootRealPath,
    destination,
    false
  );
  try {
    await lstat(resolvedDestination);
    throw new WorkspaceSyncPullConflictError(
      `Local path was recreated while the remote replica was being installed: ${relative(
        repoRootRealPath,
        resolvedDestination
      )}`
    );
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
  }

  const stagedStat = await lstat(stagedPath);
  if (stagedStat.isSymbolicLink() || !stagedStat.isFile()) {
    throw new Error('Staged synced project content is not a regular file.');
  }
  await installFile(stagedPath, resolvedDestination);
  await durability.flushFile(resolvedDestination);
  await flushReplicaDirectoryChain(durability, dirname(resolvedDestination), repoRootRealPath);
  await flushReplicaDirectoryChain(durability, dirname(stagedPath), stagingRoot);

  const installedStat = await lstat(resolvedDestination);
  if (installedStat.isSymbolicLink() || !installedStat.isFile()) {
    throw new Error('Synced project file was not materialized as a regular file.');
  }
  const destinationRealPath = await realpath(resolvedDestination);
  assertPathInsideRoot(
    repoRootRealPath,
    destinationRealPath,
    'Synced project file escapes the managed repo.'
  );
}

export async function installStagedFileNoReplace(
  stagedPath: string,
  destinationPath: string
): Promise<void> {
  await link(stagedPath, destinationPath);
}

export async function preflightReplaceDestination(
  repoRootRealPath: string,
  destination: string
): Promise<void> {
  const resolvedDestination = await resolvePathWithVerifiedParent(repoRootRealPath, destination);

  try {
    const destinationStat = await lstat(resolvedDestination);
    if (destinationStat.isSymbolicLink() || !destinationStat.isFile()) {
      throw new Error('Synced project destination is not a regular file.');
    }
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
  }
}

export function assertPathInsideRoot(
  rootRealPath: string,
  candidatePath: string,
  message: string
): void {
  const relativePath = relative(rootRealPath, candidatePath);
  if (relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))) {
    return;
  }
  throw new Error(message);
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

export async function createBundleFileInsideRepo(
  root: string,
  destination: string,
  file: WorkspaceSyncBundle['files'][number]
): Promise<void> {
  const path = await resolvePathWithVerifiedParent(root, destination);

  try {
    await lstat(path);
    throw new Error('Synced project destination already exists.');
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
  }
  await materializeWorkspaceSyncFile(file, path);
  assertPathInsideRoot(root, await realpath(path), 'Synced project file escapes the managed repo.');
}

export async function materializeWorkspaceSyncBundleFiles(
  repoPath: string,
  bundle: WorkspaceSyncBundle
): Promise<void> {
  const repoRootRealPath = await realpath(repoPath);
  for (const file of bundle.files) {
    const destination = join(repoRootRealPath, file.relativePath);
    await createBundleFileInsideRepo(repoRootRealPath, destination, file);
  }
}

import { execFile, execFileSync } from 'node:child_process';
import {
  type Stats,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  chmodSync,
} from 'node:fs';
import { chmod, copyFile, link, lstat, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { claimRegularFileNoClobber } from './exclusive-file-claim';

const execute = promisify(execFile);

const copyFlags = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE;
const cloneOptions = { windowsHide: true, maxBuffer: 64 * 1024 };

function usesMacClone(source: Stats): boolean {
  return process.platform === 'darwin' && source.size >= 1024 * 1024;
}

function sameRevision(before: Stats, after: Stats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs
  );
}

function verifyIndependentCopy(before: Stats, after: Stats, cloned: Stats): void {
  if (
    !sameRevision(before, after) ||
    !cloned.isFile() ||
    cloned.size !== before.size ||
    (cloned.dev === before.dev && cloned.ino === before.ino)
  ) {
    throw new Error('IMPORT_COPY_SOURCE_CHANGED');
  }
}

function verifyStableCopy(before: Stats, after: Stats, cloned: Stats): void {
  if (
    !after.isFile() ||
    after.isSymbolicLink() ||
    before.ctimeMs !== after.ctimeMs ||
    cloned.isSymbolicLink()
  ) {
    throw new Error('IMPORT_COPY_SOURCE_CHANGED');
  }
  verifyIndependentCopy(before, after, cloned);
}

export function copyStableFileSync(sourcePath: string, destinationPath: string): void {
  const before = lstatSync(sourcePath);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error('IMPORT_COPY_SOURCE_NOT_REGULAR');
  }
  const staging = mkdtempSync(join(dirname(destinationPath), '.dnaforge-leased-copy-'));
  try {
    const clonedPath = join(staging, 'copy');
    if (usesMacClone(before)) {
      execFileSync('/bin/cp', ['-c', sourcePath, clonedPath], cloneOptions);
    } else {
      copyFileSync(sourcePath, clonedPath, copyFlags);
    }
    const after = lstatSync(sourcePath);
    const cloned = lstatSync(clonedPath);
    verifyStableCopy(before, after, cloned);
    chmodSync(clonedPath, 0o600);
    linkSync(clonedPath, destinationPath);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function copyStableFile(sourcePath: string, destinationPath: string): Promise<void> {
  const before = await lstat(sourcePath);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error('IMPORT_COPY_SOURCE_NOT_REGULAR');
  }
  const staging = await mkdtemp(join(dirname(destinationPath), '.dnaforge-leased-copy-'));
  try {
    const clonedPath = join(staging, 'copy');
    if (usesMacClone(before)) {
      await execute('/bin/cp', ['-c', sourcePath, clonedPath], cloneOptions);
    } else {
      await copyFile(sourcePath, clonedPath, copyFlags);
    }
    const after = await lstat(sourcePath);
    const cloned = await lstat(clonedPath);
    verifyStableCopy(before, after, cloned);
    await chmod(clonedPath, 0o600);
    await link(clonedPath, destinationPath);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function copyIndependentFileSync(sourcePath: string, destinationPath: string): void {
  const source = lstatSync(sourcePath);
  if (!source.isFile()) throw new Error('IMPORT_COPY_SOURCE_NOT_REGULAR');
  if (!usesMacClone(source)) {
    copyFileSync(sourcePath, destinationPath, copyFlags);
    return;
  }
  const staging = mkdtempSync(join(dirname(destinationPath), '.dnaforge-import-copy-'));
  try {
    const pinnedPath = join(staging, 'source');
    try {
      linkSync(sourcePath, pinnedPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      copyFileSync(sourcePath, pinnedPath, constants.COPYFILE_EXCL);
    }
    const pinned = lstatSync(pinnedPath);
    const before = lstatSync(sourcePath);
    if (!sameRevision(source, before)) throw new Error('IMPORT_COPY_SOURCE_CHANGED');
    const clonedPath = join(staging, 'copy');
    execFileSync('/bin/cp', ['-c', pinnedPath, clonedPath], cloneOptions);
    const after = lstatSync(pinnedPath);
    const cloned = lstatSync(clonedPath);
    if (!pinned.isFile()) throw new Error('IMPORT_COPY_SOURCE_CHANGED');
    verifyIndependentCopy(pinned, after, cloned);
    chmodSync(clonedPath, 0o600);
    linkSync(clonedPath, destinationPath);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function copyIndependentFile(
  sourcePath: string,
  destinationPath: string
): Promise<void> {
  const source = await lstat(sourcePath);
  if (!source.isFile()) throw new Error('IMPORT_COPY_SOURCE_NOT_REGULAR');
  if (!usesMacClone(source)) {
    await copyFile(sourcePath, destinationPath, copyFlags);
    return;
  }

  const staging = await mkdtemp(join(dirname(destinationPath), '.dnaforge-import-copy-'));
  try {
    const pinnedPath = join(staging, 'source');
    const pinned = await claimRegularFileNoClobber(sourcePath, pinnedPath);
    const before = await lstat(pinnedPath);
    if (pinned.method === 'link' && (before.dev !== source.dev || before.ino !== source.ino)) {
      throw new Error('IMPORT_COPY_SOURCE_CHANGED');
    }
    const clonedPath = join(staging, 'copy');
    await execute('/bin/cp', ['-c', pinnedPath, clonedPath], cloneOptions);
    const [after, cloned] = await Promise.all([lstat(pinnedPath), lstat(clonedPath)]);
    verifyIndependentCopy(before, after, cloned);
    await claimRegularFileNoClobber(clonedPath, destinationPath);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

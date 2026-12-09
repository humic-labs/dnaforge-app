import { mkdir, readFile, realpath, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES,
  type ManagedWorkspaceLargeFile,
  type ManagedWorkspaceLargeFilePolicy,
  type ManagedWorkspaceSymlinkedFile,
} from '../../../shared/workspace-git-types';
import { assertIndependentWorkImport, isWorkImportCandidate } from '../../work-task-import';
import { copyIndependentFile } from '../copy-independent-file';
import type { ImportProgressUpdate } from './fs-primitives';
import { walkImportTree } from './tree-entries';

export interface ImportTreeScan {
  largeFiles: ManagedWorkspaceLargeFile[];
  totalFiles: number;
  totalBytes: number;
}

export interface CopyTreeOptions {
  largeFileThresholdBytes: number;
  largeFilePolicy: ManagedWorkspaceLargeFilePolicy;
  onProgress?: (update: ImportProgressUpdate) => void;
  progress?: { filesCopied: number; bytesCopied: number };
  totalFiles?: number;
  totalBytes?: number;
}

export interface CopyTreeResult {
  symlinkedLargeFiles: ManagedWorkspaceSymlinkedFile[];
}

export async function findLargeWorkspaceFiles(
  sourceRoot: string,
  thresholdBytes = LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES
): Promise<ManagedWorkspaceLargeFile[]> {
  return (await scanImportTree(sourceRoot, thresholdBytes)).largeFiles;
}

export async function scanImportTree(
  sourceRoot: string,
  thresholdBytes: number,
  independent = false
): Promise<ImportTreeScan> {
  const rootPath = await realpath(sourceRoot);
  const scan: ImportTreeScan = { largeFiles: [], totalFiles: 0, totalBytes: 0 };
  for await (const { entry, path: sourcePath, relPath } of walkImportTree(rootPath)) {
    if (entry.isDirectory()) continue;
    if (independent && isWorkImportCandidate(sourcePath))
      assertIndependentWorkImport(sourcePath, await readFile(sourcePath, 'utf8'));
    const sourceStat = await stat(sourcePath);
    scan.totalFiles += 1;
    scan.totalBytes += sourceStat.size;
    if (sourceStat.size > thresholdBytes) {
      scan.largeFiles.push({
        relPath,
        sourcePath,
        sizeBytes: sourceStat.size,
      });
    }
  }
  return scan;
}

export async function copyTree(
  src: string,
  dest: string,
  options: CopyTreeOptions
): Promise<CopyTreeResult> {
  const symlinkedLargeFiles: ManagedWorkspaceSymlinkedFile[] = [];
  for await (const { entry, path: from, relPath } of walkImportTree(src)) {
    const to = join(dest, relPath);
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true });
      continue;
    }
    const sourceStat = await stat(from);
    if (
      sourceStat.size > options.largeFileThresholdBytes &&
      options.largeFilePolicy === 'symlink'
    ) {
      await symlink(from, to, 'file');
      symlinkedLargeFiles.push({
        relPath,
        sourcePath: from,
        repoPath: to,
        sizeBytes: sourceStat.size,
      });
    } else {
      await copyIndependentFile(from, to);
    }
    if (options.progress) {
      options.progress.filesCopied += 1;
      options.progress.bytesCopied += sourceStat.size;
      options.onProgress?.({
        status: 'copying',
        filesCopied: options.progress.filesCopied,
        totalFiles: options.totalFiles ?? 0,
        bytesCopied: options.progress.bytesCopied,
        totalBytes: options.totalBytes ?? 0,
      });
    }
  }
  return { symlinkedLargeFiles };
}

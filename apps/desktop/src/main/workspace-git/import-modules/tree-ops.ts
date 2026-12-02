import { mkdir, readFile, readdir, realpath, stat, symlink } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  LARGE_MANAGED_IMPORT_FILE_THRESHOLD_BYTES,
  type ManagedWorkspaceLargeFile,
  type ManagedWorkspaceLargeFilePolicy,
  type ManagedWorkspaceSymlinkedFile,
} from '../../../shared/workspace-git-types';
import { assertIndependentWorkImport, isWorkImportCandidate } from '../../work-task-import';
import { copyIndependentFile } from '../copy-independent-file';
import type { ImportProgressUpdate } from './fs-primitives';

export const COPY_SKIP = new Set(['.git', 'node_modules', '.DS_Store']);

export interface ImportTreeScan {
  largeFiles: ManagedWorkspaceLargeFile[];
  totalFiles: number;
  totalBytes: number;
}

export interface CopyTreeOptions {
  rootPath: string;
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
  await collectImportTree(rootPath, rootPath, thresholdBytes, scan, independent);
  return scan;
}

async function collectImportTree(
  rootPath: string,
  currentPath: string,
  thresholdBytes: number,
  scan: ImportTreeScan,
  independent: boolean
): Promise<void> {
  const entries = await readdir(currentPath, { withFileTypes: true });
  for (const entry of entries) {
    if (COPY_SKIP.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const sourcePath = join(currentPath, entry.name);
    if (entry.isDirectory()) {
      await collectImportTree(rootPath, sourcePath, thresholdBytes, scan, independent);
      continue;
    }
    if (!entry.isFile()) continue;
    if (independent && isWorkImportCandidate(sourcePath))
      assertIndependentWorkImport(sourcePath, await readFile(sourcePath, 'utf8'));
    const sourceStat = await stat(sourcePath);
    scan.totalFiles += 1;
    scan.totalBytes += sourceStat.size;
    if (sourceStat.size > thresholdBytes) {
      scan.largeFiles.push({
        relPath: repoRelativePath(rootPath, sourcePath),
        sourcePath,
        sizeBytes: sourceStat.size,
      });
    }
  }
}

export async function copyTree(
  src: string,
  dest: string,
  options: CopyTreeOptions
): Promise<CopyTreeResult> {
  const symlinkedLargeFiles: ManagedWorkspaceSymlinkedFile[] = [];
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (COPY_SKIP.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true });
      const nested = await copyTree(from, to, options);
      symlinkedLargeFiles.push(...nested.symlinkedLargeFiles);
    } else if (entry.isFile()) {
      const sourceStat = await stat(from);
      if (
        sourceStat.size > options.largeFileThresholdBytes &&
        options.largeFilePolicy === 'symlink'
      ) {
        await symlink(from, to, 'file');
        symlinkedLargeFiles.push({
          relPath: repoRelativePath(options.rootPath, from),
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
  }
  return { symlinkedLargeFiles };
}

export function repoRelativePath(rootPath: string, filePath: string): string {
  return relative(rootPath, filePath).split(sep).join('/');
}

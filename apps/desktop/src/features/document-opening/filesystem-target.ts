import type { WorkspaceFolder } from '../../stores/workspaceStore';
import { DocumentReadError } from '../../shared/document-read-failure';
import {
  isPathInsideBoundary,
  normalizePathForBoundary,
  rebasePath,
  resolveContainingPathBoundary,
} from '../../shared/path-boundary';
import type { FilesystemStat } from '../../shared/filesystem-stat';
import { isLargeFastqForTextPreview } from '../../shared/text-file-limits';
import { detectDocumentPackage, type DocumentPackageIo } from '../../shared/document-package';
import type { DocumentTarget } from './types';
import { typedDocumentKindForPath } from '../../utils/fileTypes';

interface FilesystemDocumentIo extends DocumentPackageIo {
  stat(
    path: string
  ): Promise<Pick<FilesystemStat, 'isFile' | 'isDirectory' | 'size' | 'canonicalPath'>>;
}
type TargetResolution =
  | { status: 'resolved'; target: DocumentTarget; packageRoot?: string }
  | { status: 'unsupported'; message: string }
  | { status: 'cancelled' };

export function resolveFilesystemDocumentTarget(
  target: Extract<DocumentTarget, { kind: 'file' }>,
  io: FilesystemDocumentIo,
  folders: readonly WorkspaceFolder[],
  signal?: AbortSignal,
  previewLargeReadFile = false
): Promise<TargetResolution> {
  if (signal?.aborted) return Promise.resolve({ status: 'cancelled' });
  const inspection = inspectFilesystemDocumentTarget(target, io, folders, previewLargeReadFile);
  if (!signal) return inspection;
  return new Promise((resolve, reject) => {
    const cancel = () => {
      signal.removeEventListener('abort', cancel);
      resolve({ status: 'cancelled' });
    };
    signal.addEventListener('abort', cancel, { once: true });
    inspection.then(
      (result) => {
        signal.removeEventListener('abort', cancel);
        resolve(result);
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', cancel);
        reject(cause);
      }
    );
    if (signal.aborted) cancel();
  });
}

async function inspectFilesystemDocumentTarget(
  target: Extract<DocumentTarget, { kind: 'file' }>,
  io: FilesystemDocumentIo,
  folders: readonly WorkspaceFolder[],
  previewLargeReadFile: boolean
): Promise<TargetResolution> {
  const source = await io.stat(target.path);
  if (source.isFile) {
    if (typedDocumentKindForPath(target.path) === 'sequence') {
      target = { ...target, path: mountedSequencePath(target.path, source.canonicalPath, folders) };
    }
    if (typedDocumentKindForPath(target.path) === 'sequence-package') {
      const packageRoot = target.path.replace(/[\\/]\.forge[\\/][^\\/]+$/iu, '');
      return {
        status: 'resolved',
        target: { kind: 'sequence-package', path: packageRoot },
        packageRoot,
      };
    }
    if (
      previewLargeReadFile &&
      (target.tabType === undefined || target.tabType === 'sequence') &&
      isLargeFastqForTextPreview(target.path, source.size)
    ) {
      return { status: 'resolved', target: { ...target, tabType: 'text' } };
    }
    return { status: 'resolved', target };
  }
  if (source.isDirectory) {
    const container = await detectDocumentPackage(target.path, io);
    if (container?.kind === 'sequence')
      return {
        status: 'resolved',
        target: { kind: 'sequence-package', path: target.path },
        packageRoot: target.path,
      };
    if (container?.kind === 'notebook')
      return {
        status: 'resolved',
        target: { kind: 'file', path: target.path, tabType: 'page' },
        packageRoot: target.path,
      };
    if (container)
      return {
        status: 'resolved',
        target: { kind: 'file', path: container.metadataPath },
        packageRoot: target.path,
      };
    return { status: 'unsupported', message: 'This folder is not an openable document package.' };
  }
  return { status: 'unsupported', message: 'This path is not a regular file or document package.' };
}

function mountedSequencePath(
  path: string,
  physicalPath: string,
  folders: readonly WorkspaceFolder[]
) {
  if (physicalPath === path || folders.some((folder) => isPathInsideBoundary(path, folder.path)))
    return path;
  const aliases = folders.flatMap((folder) =>
    (folder.mountedAliases ?? []).map((alias) => ({ path: alias, root: folder.path }))
  );
  const mounted = resolveContainingPathBoundary(aliases, path);
  if (mounted.status === 'none') return path;
  if (mounted.status === 'ambiguous') throw new DocumentReadError('project');
  const expected = rebasePath(path, mounted.entry.path, mounted.entry.root);
  if (normalizePathForBoundary(expected) !== normalizePathForBoundary(physicalPath))
    throw new DocumentReadError('project');
  return physicalPath;
}

import { sha256File } from '../content-hash';
import { basename } from 'node:path';
import { MANAGED_WORKSPACE_MARKER } from '../../shared/workspace-git-types';
import { walkImportTree } from './import-modules/tree-entries';
import {
  decideImportDedup,
  type DedupPreviewItem,
  type ExistingWorkspaceFile,
} from '../../shared/import-dedup';

export type { DedupPreviewItem };

export async function collectExistingFileHashes(root: string): Promise<ExistingWorkspaceFile[]> {
  const files: ExistingWorkspaceFile[] = [];
  for await (const { entry, path, relPath } of walkImportTree(root, MANAGED_WORKSPACE_MARKER)) {
    if (entry.isFile())
      files.push({ relPath, name: entry.name, contentHash: await sha256File(path) });
  }
  return files;
}

export async function previewImportDedup(
  sourcePaths: string[],
  targetRoot: string
): Promise<DedupPreviewItem[]> {
  const existing = await collectExistingFileHashes(targetRoot);
  const out: DedupPreviewItem[] = [];
  for (const sourcePath of sourcePaths) {
    const contentHash = await sha256File(sourcePath);
    const decision = decideImportDedup({ name: basename(sourcePath), contentHash }, existing);
    out.push({ sourcePath, decision });
  }
  return out;
}

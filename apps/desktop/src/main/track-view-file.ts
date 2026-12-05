import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { canonicalWorkspacePath } from './primer-artifact-files';
import {
  parseTrackViewDocument,
  TRACK_VIEW_SUFFIX,
  TRACK_VIEW_SCHEMA_V5,
  type SavedTrackView,
} from '../shared/track-view';
export const convertedDirectory = '.dnaforge-view-versions';

export function versionPath(original: string) {
  const key = createHash('sha256').update(basename(original)).digest('hex');
  return join(dirname(original), convertedDirectory, key + TRACK_VIEW_SUFFIX);
}

export async function checkedDocument(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Invalid Track view file.');
  const bytes = await readFile(path);
  return {
    document: parseTrackViewDocument(bytes.toString('utf8')),
    revision: createHash('sha256').update(bytes).digest('hex'),
  };
}

export async function resolveTrackViewFile(
  path: string,
  captured?: Awaited<ReturnType<typeof checkedDocument>>
): Promise<SavedTrackView> {
  const original = captured ?? (await checkedDocument(path));
  const { document } = original;
  const legacyPath = document.legacyOrigin
    ? join(dirname(dirname(path)), document.legacyOrigin.filename)
    : path;
  if (document.legacyOrigin) {
    if (resolve(versionPath(legacyPath)) !== resolve(path))
      throw new Error('Invalid converted Track View location.');
    await canonicalWorkspacePath({ workspaceRoot: dirname(legacyPath), path });
    const source = await checkedDocument(legacyPath);
    if (source.revision !== document.legacyOrigin.sha256 || source.document.id !== document.id)
      throw new Error(
        'The legacy Track View changed after conversion. Both versions are preserved.'
      );
    return {
      ...original,
      path,
      legacyPath,
    };
  }
  if (document.schema !== TRACK_VIEW_SCHEMA_V5) {
    const upgraded = versionPath(path);
    try {
      await canonicalWorkspacePath({ workspaceRoot: dirname(path), path: upgraded });
      const current = await checkedDocument(upgraded);
      if (
        current.document.id !== document.id ||
        current.document.legacyOrigin?.filename !== basename(path) ||
        current.document.legacyOrigin.sha256 !== original.revision
      )
        throw new Error(
          'The legacy Track View changed after conversion. Both versions are preserved.'
        );
      return {
        ...current,
        path: upgraded,
        legacyPath: path,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return { ...original, path };
}

import { access, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import {
  readCanonicalNotebookPackage,
  type NotebookPackageFileOps,
} from '../../db/notebook-package-migration';
import { writeWorkspaceTextFileAtomicInMain } from '../primer-artifact-files';

export const notebookFixtureFiles = {
  readTextFile: (path) => readFile(path, 'utf8'),
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  },
  async mkdir(path, options) {
    await mkdir(path, options);
  },
  writeTextFile: (path, content) => writeFile(path, content, 'utf8'),
  rename,
  async readDir(path) {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  },
  removeFile: unlink,
  writeWorkspaceTextFileAtomic: writeWorkspaceTextFileAtomicInMain,
} satisfies NotebookPackageFileOps;

export function readNotebookFixture(packageRoot: string) {
  return readCanonicalNotebookPackage(notebookFixtureFiles, packageRoot);
}

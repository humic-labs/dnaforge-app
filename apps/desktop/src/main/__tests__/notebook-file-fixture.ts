import {
  accessSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  readCanonicalNotebookPackage,
  type NotebookPackageFileOps,
} from '../../db/notebook-package-migration';
import { writeWorkspaceTextFileAtomicInMain } from '../primer-artifact-files';

export const notebookFixtureFiles = {
  readTextFile: async (path) => readFileSync(path, 'utf8'),
  async exists(path) {
    try {
      accessSync(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  },
  async mkdir(path, options) {
    mkdirSync(path, options);
  },
  writeTextFile: async (path, content) => writeFileSync(path, content, 'utf8'),
  rename: async (from, to) => renameSync(from, to),
  async readDir(path) {
    const entries = readdirSync(path, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  },
  removeFile: async (path) => unlinkSync(path),
  writeWorkspaceTextFileAtomic: writeWorkspaceTextFileAtomicInMain,
} satisfies NotebookPackageFileOps;

export function readNotebookFixture(packageRoot: string) {
  return readCanonicalNotebookPackage(notebookFixtureFiles, packageRoot);
}

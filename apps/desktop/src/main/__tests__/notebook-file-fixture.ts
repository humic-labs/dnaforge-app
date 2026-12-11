import { expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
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

export async function inspectNotebookFixture(packageRoot: string) {
  const reads = new Map<string, Buffer>();
  const current = await readCanonicalNotebookPackage(
    {
      exists: notebookFixtureFiles.exists,
      async readTextFile(file) {
        const bytes = await readFile(file);
        reads.set(file, bytes);
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      },
    },
    packageRoot
  );
  const sourceFileHashes: Record<string, string> = {};
  for (const [file, bytes] of reads) {
    expect(await readFile(file)).toEqual(bytes);
    const member = relative(packageRoot, file).split(sep).join('/');
    expect(isAbsolute(member) || member.split('/').includes('..')).toBe(false);
    sourceFileHashes[member] = createHash('sha256').update(bytes).digest('hex');
  }
  return { current, sourceFileHashes };
}

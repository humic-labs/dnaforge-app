import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type { SequencePackageIoFs } from '../db/sequence-package-io';
import { writeWorkspaceTextFileAtomicInMain } from './primer-artifact-files';

async function exists(path: string, check: (path: string) => Promise<unknown>): Promise<boolean> {
  try {
    await check(path);
    return true;
  } catch {
    return false;
  }
}

export const nativePackageTextFiles = {
  exists: (path) => exists(path, fs.stat),
  readTextFile: (path) => fs.readFile(path, 'utf8'),
  writeTextFile: (path, content) => fs.writeFile(path, content, 'utf8'),
  writeWorkspaceTextFileAtomic: (input) => writeWorkspaceTextFileAtomicInMain(input),
  mkdir: async (path, options) => {
    await fs.mkdir(path, options);
  },
  move: async (source, directory) => {
    const destPath = join(directory, basename(source));
    // workspace-entity-move: attaches within contents; member row follows.
    await fs.rename(source, destPath);
    return { destPath };
  },
  unlink: (path) => fs.unlink(path),
  // workspace-entity-move: retires verified leftovers after copy-verify.
  rename: (from, to) => fs.rename(from, to),
} satisfies SequencePackageIoFs;

export const nativePackageFiles = {
  ...nativePackageTextFiles,
  exists: (path) => exists(path, fs.access),
  readFile: (path) => fs.readFile(path),
  writeFile: (path, contents) => fs.writeFile(path, contents),
} satisfies SequencePackageIoFs;

import { readdir } from 'node:fs/promises';

export async function readNativeDirectoryEntries(path: string) {
  return (await readdir(path, { withFileTypes: true })).map((entry) => ({
    name: entry.name,
    isDirectory: entry.isDirectory(),
    isFile: entry.isFile(),
  }));
}

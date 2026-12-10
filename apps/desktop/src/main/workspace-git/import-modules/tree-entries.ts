import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

const skippedNames = new Set(['.git', 'node_modules', '.DS_Store']);

export async function* walkImportTree(
  root: string,
  skipName?: string,
  parent = ''
): AsyncGenerator<{ entry: Dirent; path: string; relPath: string }> {
  for (const entry of await readdir(join(root, parent), { withFileTypes: true })) {
    if (skippedNames.has(entry.name) || entry.name === skipName) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const relPath = parent ? `${parent}/${entry.name}` : entry.name;
    yield { entry, path: join(root, relPath), relPath };
    if (entry.isDirectory()) yield* walkImportTree(root, skipName, relPath);
  }
}

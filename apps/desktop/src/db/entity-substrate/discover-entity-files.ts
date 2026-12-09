import { sequencePackageMetaPaths } from '../sequence-package';

const MAX_DEPTH = 40;
const MAX_DIRS = 5000;

interface EntityDiscovery {
  readDir(path: string): Promise<Array<{ name: string; isDirectory: boolean; isFile: boolean }>>;
  exists(path: string): Promise<boolean>;
  accepts(path: string): boolean;
  visit(path: string): Promise<void>;
  errors: Array<{ path: string; message: string }>;
  signal?: AbortSignal;
  beforeEntry?: (index: number) => Promise<void>;
}

export async function discoverEntityFiles(root: string, scan: EntityDiscovery): Promise<void> {
  let directories = 0;
  let entriesVisited = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    scan.signal?.throwIfAborted();
    if (depth > MAX_DEPTH) return;
    if (directories++ >= MAX_DIRS) {
      if (directories === MAX_DIRS + 1)
        console.warn(
          `[entity-reconcile] MAX_DIRS (${MAX_DIRS}) reached under ${root}; coverage truncated`
        );
      return;
    }
    let entries;
    try {
      entries = await scan.readDir(dir);
    } catch (error) {
      scan.errors.push({
        path: dir,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (scan.beforeEntry) await scan.beforeEntry(entriesVisited++);
      scan.signal?.throwIfAborted();
      const path = `${dir.replace(/\/+$/, '')}/${entry.name}`;
      if (entry.isDirectory) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        let marker: string | undefined;
        for (const candidate of [
          `${path}/.forge/notebook.json`,
          ...sequencePackageMetaPaths(path),
        ]) {
          try {
            if (await scan.exists(candidate)) {
              marker = candidate;
              break;
            }
          } catch {}
        }
        if (marker) await scan.visit(marker);
        else await walk(path, depth + 1);
      } else if (entry.isFile && scan.accepts(path)) await scan.visit(path);
    }
  }

  await walk(root, 0);
}

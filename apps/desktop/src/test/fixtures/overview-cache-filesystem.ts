import type { IndexedGenomeManifest } from '@waypoint/genome-data';
import type { OverviewTileCacheDeps } from '../../main/ipc/genome-overview-tile-cache';

export function createOverviewCacheFilesystem(manifest: IndexedGenomeManifest, ctimeMs = 100) {
  const files = new Map<string, string>();
  const sources = [manifest.fastaPath, manifest.faiPath, manifest.gffPath, manifest.tbiPath];

  function missing(path: string) {
    return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  }
  function contents(path: string) {
    const value = files.get(path);
    if (value === undefined) throw missing(path);
    return value;
  }

  return {
    files,
    setCtimeMs(next) {
      ctimeMs = next;
    },
    async mkdir() {},
    async realpath(path) {
      return path;
    },
    async stat(path) {
      const index = sources.indexOf(path);
      if (index < 0) throw missing(path);
      return {
        size: path.endsWith('.gff3.gz') ? 500 : 100,
        mtimeMs: 1234,
        ctimeMs,
        dev: 1,
        ino: index + 10,
      };
    },
    async readFile(path) {
      return contents(path);
    },
    async writeFile(path, value) {
      files.set(path, value);
    },
    async rename(from, to) {
      files.set(to, contents(from));
      files.delete(from);
    },
    async unlink(path) {
      if (!files.delete(path)) throw missing(path);
    },
  } satisfies OverviewTileCacheDeps & { files: typeof files; setCtimeMs(next: number): void };
}

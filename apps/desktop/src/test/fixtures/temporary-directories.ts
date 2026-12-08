import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

export function temporaryDirectoryFixture() {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
    );
  });

  return async (prefix: string) => {
    const path = await mkdtemp(join(tmpdir(), prefix));
    directories.push(path);
    return path;
  };
}

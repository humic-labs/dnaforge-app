import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';

function createDirectory(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function removeDirectory(path: string) {
  rmSync(path, { recursive: true, force: true });
}

export function createTemporaryDirectory(prefix: string) {
  const path = createDirectory(prefix);
  return {
    path,
    [Symbol.dispose]() {
      removeDirectory(path);
    },
  };
}

export function withTemporaryDirectory(
  prefix: string,
  setup: (path: string) => void | Promise<void>
) {
  let path: string;
  beforeEach(() => {
    path = createDirectory(prefix);
    return setup(path);
  });
  afterEach(() => removeDirectory(path));
}

export function temporaryDirectoryFixtureSync() {
  const directories: string[] = [];
  afterEach(() => {
    for (const path of directories.splice(0)) removeDirectory(path);
  });
  return (prefix: string) => {
    const path = createDirectory(prefix);
    directories.push(path);
    return path;
  };
}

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

export async function runInTemporaryDirectory<T>(
  prefix: string,
  run: (directory: string) => Promise<T>
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

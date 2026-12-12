import fs from 'node:fs';
import { mkdtemp, open, lstat, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function readGitIndex(path: string) {
  return readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

export async function withTemporaryIndex<T>(
  gitDirectory: string,
  original: Buffer | null,
  action: (path: string) => Promise<T>
) {
  const directory = await mkdtemp(join(gitDirectory, 'dnaforge-index-'));
  const path = join(directory, 'index');
  try {
    if (original) await writeFile(path, original, { mode: 0o600 });
    return await action(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function withGitIndexLock<T>(
  indexPath: string,
  action: (publish: (contents: Buffer, assertCurrent?: () => void) => Promise<void>) => Promise<T>
) {
  const path = `${indexPath}.lock`;
  const lock = await open(path, 'wx', 0o600);
  const identity = await lock.stat({ bigint: true });
  const ownsLock = async () => {
    const current = await lstat(path, { bigint: true }).catch(() => null);
    return current?.dev === identity.dev && current.ino === identity.ino;
  };
  let published = false;
  try {
    return await action(async (contents, assertCurrent) => {
      await fs.promises.writeFile(lock, contents);
      await lock.sync();
      assertCurrent?.();
      if (!(await ownsLock()))
        throw new Error('PROJECT_INDEX_LOCK_CHANGED: The staging lock changed ownership.');
      await lock.close();
      assertCurrent?.();
      await rename(path, indexPath);
      published = true;
    });
  } finally {
    await lock.close();
    if (!published && (await ownsLock())) await unlink(path);
  }
}

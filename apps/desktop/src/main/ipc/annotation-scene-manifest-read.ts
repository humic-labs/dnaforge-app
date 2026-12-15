import { open } from 'node:fs/promises';
import { discoveredFileRevision } from '../discovered-file-revision';

const pending = new Map<string, Promise<unknown>>();

export async function readSceneManifest(
  path: string,
  readFile?: (path: string) => Promise<Buffer>
): Promise<unknown> {
  if (readFile) return JSON.parse((await readFile(path)).toString('utf8'));
  const file = await open(path, 'r');
  try {
    const revision = discoveredFileRevision(await file.stat({ bigint: true }));
    const key = `${path}\0${revision}`;
    const existing = pending.get(key);
    if (existing) return await existing;
    const read = file.readFile().then((bytes): unknown => JSON.parse(bytes.toString('utf8')));
    pending.set(key, read);
    try {
      return await read;
    } finally {
      pending.delete(key);
    }
  } finally {
    await file.close();
  }
}

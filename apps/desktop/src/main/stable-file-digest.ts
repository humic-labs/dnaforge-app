import { stat } from 'node:fs/promises';
import { hashWorkspaceSyncFileOnDisk } from './workspace-sync-blob-cache';

export async function fileRevisionStamp(path: string) {
  const file = await stat(path, { bigint: true });
  if (!file.isFile() || file.size === 0n) throw Error('A reference file is missing or empty.');
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join('/');
}

const verified = new Map<string, { stamp: string; digest: string }>();

export async function stableFileDigest(path: string, expectedStamp?: string) {
  const before = expectedStamp ?? (await fileRevisionStamp(path));
  const cached = verified.get(path);
  if (cached?.stamp === before) return cached.digest;
  const { sha256 } = await hashWorkspaceSyncFileOnDisk(path);
  if ((await fileRevisionStamp(path)) !== before)
    throw Error('A reference file changed during verification.');
  if (verified.size >= 4096) verified.delete(verified.keys().next().value!);
  verified.set(path, { stamp: before, digest: sha256 });
  return sha256;
}

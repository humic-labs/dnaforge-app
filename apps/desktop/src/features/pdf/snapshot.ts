import { sha256BufferHex } from '../../shared/sha256';

export async function snapshotPdfBytes(
  bytes: Uint8Array
): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> {
  const snapshot = new Uint8Array(bytes);
  return { bytes: snapshot, sha256: await sha256BufferHex(snapshot) };
}

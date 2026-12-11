import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const PUBLIC_SANGER_TRACE = 'public-chromatogram.ab1';

const sourceUrl =
  'https://raw.githubusercontent.com/biopython/biopython/883c739a057434fff4909a28e2ceb58a72eeb874/Tests/Abi/3100.ab1';
const sourceSha256 = '78588d824dd967a1e58a9667a8f7ca1687ba38266420bbc5a6562c1893888efd';
const traceTags = new Set([
  'PBAS2',
  'PLOC2',
  'PCON2',
  'FWO_1',
  'DATA9',
  'DATA10',
  'DATA11',
  'DATA12',
]);

export async function writePublicSangerTrace(directory: string): Promise<void> {
  const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok)
    throw new Error(`Public Sanger fixture download failed (HTTP ${response.status})`);
  const source = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(source).digest('hex') !== sourceSha256) {
    throw new Error('Public Sanger fixture checksum mismatch');
  }

  const trace = Buffer.alloc(source.length);
  source.copy(trace, 0, 0, 34);
  const entryCount = source.readUInt32BE(18);
  const directoryOffset = source.readUInt32BE(26);
  let copied = 0;
  for (let i = 0; i < entryCount; i++) {
    const entry = directoryOffset + i * 28;
    const tag = source.toString('ascii', entry, entry + 4) + source.readUInt32BE(entry + 4);
    if (!traceTags.has(tag)) continue;
    source.copy(trace, directoryOffset + copied * 28, entry, entry + 28);
    const size = source.readUInt32BE(entry + 16);
    if (size > 4) {
      const offset = source.readUInt32BE(entry + 20);
      source.copy(trace, offset, offset, offset + size);
    }
    copied++;
  }
  if (copied !== traceTags.size)
    throw new Error('Public Sanger fixture has incomplete trace fields');
  trace.writeUInt32BE(copied, 18);
  trace.writeUInt32BE(copied * 28, 22);
  await writeFile(join(directory, PUBLIC_SANGER_TRACE), trace, { flag: 'wx' });
}

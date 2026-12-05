import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { buildIndexedGenomePaths } from '../features/sequence/indexed-genome-paths';
import { DocumentReadError, documentReadError } from '../shared/document-read-failure';
import { isPathInsideBoundary } from '../shared/path-boundary';
import type { IndexedFastaSourcePositionRequest } from '../shared/sequence-text-range';
import { documentOpenPath } from './document-open-source';
import { readFileBoundedFromHandle } from './ipc/bounded-file-read';
import { readSequenceTextRange, readSequenceTextSourceRevision } from './read-sequence-text-range';

const CHECKPOINT_BYTES = 65536;
const HEADER_BYTES = 24;
const MAP_MAGIC = 'DFASM001';
const mapMemberSchema = z.object({
  file: z.string(),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
});
const receiptSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string(),
  source: z.object({
    path: z.string(),
    size: z.number(),
    mtimeNs: z.string(),
    ctimeNs: z.string(),
    device: z.string(),
    inode: z.string(),
  }),
  members: z.object({ fastaSourceMap: mapMemberSchema.optional() }),
  metadata: z.object({ length: z.number().int().positive() }),
});

export async function mapIndexedFastaSourcePosition(
  db: Database.Database,
  request: IndexedFastaSourcePositionRequest
): Promise<number | null> {
  if (!request || typeof request.path !== 'string' || !/\.(fa|fasta|fna)$/iu.test(request.path))
    return null;
  const { path, workspaceRoot, expectedSize, offset, revision } = request;
  if (!revision || !Number.isSafeInteger(offset) || offset < 0 || offset >= expectedSize)
    throw new DocumentReadError('changed');

  await readSequenceTextSourceRevision(db, request);
  const canonical = await documentOpenPath(path);
  const canonicalRoot = await documentOpenPath(workspaceRoot);
  const [physical, metadata] = await Promise.all([
    stat(canonical, { bigint: true }),
    stat(canonical),
  ]);
  const paths = buildIndexedGenomePaths({
    sourcePath: path,
    workspaceRoot,
    sizeBytes: expectedSize,
    sourceMtimeMs: metadata.mtimeMs,
    sourceCtimeMs: metadata.ctimeMs,
  });
  const receiptPath = join(paths.outputDir, `${paths.chrom}.waypoint-bundle.json`);
  let receiptBytes: Uint8Array;
  try {
    receiptBytes = await readFileBoundedFromHandle(
      await cachePath(receiptPath, canonicalRoot),
      8192
    );
  } catch (error) {
    if (documentReadError(error).code === 'missing') return null;
    throw error;
  }
  const json = Buffer.from(receiptBytes)
    .toString('utf8')
    .replace(/("(?:mtimeNs|ctimeNs)"\s*:\s*)(-?\d+)/gu, '$1"$2"');
  const receipt = receiptSchema.parse(JSON.parse(json));
  const map = receipt.members.fastaSourceMap;
  if (!map) return null;
  const name = `${paths.chrom}.fa.source-map`;
  if (
    receipt.name !== paths.chrom ||
    receipt.source.path !== canonical ||
    receipt.source.size !== expectedSize ||
    receipt.source.mtimeNs !== String(physical.mtimeNs) ||
    receipt.source.ctimeNs !== String(physical.ctimeNs) ||
    receipt.source.device !== String(physical.dev) ||
    receipt.source.inode !== String(physical.ino)
  )
    throw new DocumentReadError('changed');
  if (
    map.file !== name ||
    map.size !== HEADER_BYTES + 8 * (Math.floor(expectedSize / CHECKPOINT_BYTES) + 1)
  )
    throw new DocumentReadError('malformed');

  const checkpoint = Math.floor(offset / CHECKPOINT_BYTES);
  const { sequenceStart, length, basesBefore } = await readVerifiedCheckpoint(
    await cachePath(join(paths.outputDir, name), canonicalRoot),
    map,
    checkpoint
  );
  if (
    sequenceStart >= expectedSize ||
    length !== receipt.metadata.length ||
    basesBefore > length ||
    basesBefore > Math.max(0, checkpoint * CHECKPOINT_BYTES - sequenceStart)
  )
    throw new DocumentReadError('malformed');

  const scanStart = Math.max(sequenceStart, checkpoint * CHECKPOINT_BYTES);
  if (offset <= scanStart) {
    await readSequenceTextSourceRevision(db, request);
    return Math.min(basesBefore, length - 1);
  }
  const { bytes } = await readSequenceTextRange(db, {
    ...request,
    offset: scanStart,
    length: offset - scanStart,
  });
  let base0 = basesBefore;
  for (const byte of bytes) {
    if (byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13 && byte !== 32) base0++;
  }
  if (base0 > length) throw new DocumentReadError('malformed');
  return Math.min(base0, length - 1);
}

async function cachePath(path: string, workspaceRoot: string) {
  const canonical = await documentOpenPath(path);
  if (!isPathInsideBoundary(canonical, workspaceRoot)) throw new DocumentReadError('permission');
  return canonical;
}

async function readVerifiedCheckpoint(
  path: string,
  member: z.infer<typeof mapMemberSchema>,
  checkpoint: number
) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size !== member.size) throw new DocumentReadError('changed');
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(Math.min(member.size, CHECKPOINT_BYTES));
    const entry = HEADER_BYTES + 8 * checkpoint;
    let sequenceStart = 0;
    let length = 0;
    let basesBefore = 0;
    for (let position = 0; position < member.size; position += buffer.length) {
      const capacity = Math.min(buffer.length, member.size - position);
      let received = 0;
      while (received < capacity) {
        const result = await handle.read(
          buffer,
          received,
          capacity - received,
          position + received
        );
        if (result.bytesRead === 0) throw new DocumentReadError('changed');
        received += result.bytesRead;
      }
      hash.update(buffer.subarray(0, received));
      if (position === 0) {
        if (buffer.toString('ascii', 0, 8) !== MAP_MAGIC) throw new DocumentReadError('malformed');
        sequenceStart = safeMapValue(buffer, 8);
        length = safeMapValue(buffer, 16);
      }
      if (entry >= position && entry + 8 <= position + received)
        basesBefore = safeMapValue(buffer, entry - position);
    }
    if (hash.digest('hex') !== member.sha256 || length <= 0) throw new DocumentReadError('changed');
    return { sequenceStart, length, basesBefore };
  } finally {
    await handle.close();
  }
}

function safeMapValue(bytes: Buffer, index: number): number {
  const value = Number(bytes.readBigUInt64LE(index));
  if (!Number.isSafeInteger(value)) throw new DocumentReadError('malformed');
  return value;
}

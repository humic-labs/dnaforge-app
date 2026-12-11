import { createHash } from 'node:crypto';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib';

import type { PortablePreparedReferenceObjectV1 } from './portable-prepared-reference-bundle';

export const FRAME_LENGTH_BYTES = 8;
const SHA256 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export class CacheFrameWriter {
  private readonly chunks: Buffer[];
  private size: number;

  constructor(
    private readonly label: string,
    magic: Buffer,
    header: Buffer
  ) {
    const length = Buffer.allocUnsafe(4);
    length.writeUInt32BE(header.byteLength);
    this.chunks = [magic, length, header];
    this.size = magic.byteLength + length.byteLength + header.byteLength;
  }

  get byteLength(): number {
    return this.size;
  }

  append(object: PortablePreparedReferenceObjectV1, source: Uint8Array | undefined): void {
    if (!source) throw new Error(`${this.label} member "${object.id}" has no bytes.`);
    const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
    verifyMemberBytes(this.label, object, bytes);
    const length = Buffer.allocUnsafe(FRAME_LENGTH_BYTES);
    length.writeBigUInt64BE(BigInt(bytes.byteLength));
    this.chunks.push(length, bytes);
    this.size += length.byteLength + bytes.byteLength;
  }

  compress(): Buffer {
    const frame = Buffer.concat(this.chunks, this.size);
    return brotliCompressSync(frame, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_GENERIC,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: frame.byteLength,
      },
    });
  }
}

export function readCacheFrame(
  label: string,
  magic: Buffer,
  maxHeaderBytes: number,
  bytes: Buffer,
  uncompressedLength: number
) {
  let frame: Buffer;
  try {
    frame = brotliDecompressSync(bytes, {
      maxOutputLength: uncompressedLength,
    });
  } catch {
    throw new Error(`${label} Brotli frame could not be expanded within its bound.`);
  }
  if (frame.byteLength !== uncompressedLength) {
    throw new Error(`${label} expanded byte length does not match its descriptor.`);
  }
  if (
    frame.byteLength < magic.byteLength + 4 ||
    !frame.subarray(0, magic.byteLength).equals(magic)
  ) {
    throw new Error(`${label} frame magic is invalid.`);
  }
  const headerLength = frame.readUInt32BE(magic.byteLength);
  if (headerLength <= 0 || headerLength > maxHeaderBytes) {
    throw new Error(`${label} header length is invalid.`);
  }
  const cursor = magic.byteLength + 4;
  const headerEnd = cursor + headerLength;
  if (headerEnd > frame.byteLength) throw new Error(`${label} header is truncated.`);
  let headerValue: unknown;
  try {
    headerValue = JSON.parse(frame.subarray(cursor, headerEnd).toString('utf8')) as unknown;
  } catch {
    throw new Error(`${label} header is not valid JSON.`);
  }
  return {
    headerValue,
    readMembers(
      members: readonly { id: string }[],
      objects: readonly PortablePreparedReferenceObjectV1[]
    ) {
      let cursor = headerEnd;
      const parsed: { object: PortablePreparedReferenceObjectV1; bytes: Buffer }[] = [];
      for (const [index, object] of objects.entries()) {
        if (cursor + FRAME_LENGTH_BYTES > frame.byteLength) {
          throw new Error(`${label} member "${object.id}" length frame is truncated.`);
        }
        const framedLength = frame.readBigUInt64BE(cursor);
        cursor += FRAME_LENGTH_BYTES;
        if (framedLength > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error(`${label} member "${object.id}" length is unsafe.`);
        }
        if (Number(framedLength) !== object.byteLength) {
          throw new Error(`${label} member "${object.id}" length frame does not match.`);
        }
        const end = cursor + object.byteLength;
        if (end > frame.byteLength) {
          throw new Error(`${label} member "${object.id}" bytes are truncated.`);
        }
        const bytes = frame.subarray(cursor, end);
        cursor = end;
        verifyMemberBytes(label, object, bytes);
        if (members[index]?.id !== object.id) {
          throw new Error(`${label} member order does not match its header.`);
        }
        parsed.push(Object.freeze({ object, bytes }));
      }
      if (cursor !== frame.byteLength) {
        throw new Error(`${label} has trailing or unknown member bytes.`);
      }
      return Object.freeze(parsed);
    },
  };
}

function verifyMemberBytes(
  label: string,
  object: PortablePreparedReferenceObjectV1,
  bytes: Uint8Array
): void {
  if (bytes.byteLength !== object.byteLength) {
    throw new Error(`${label} member "${object.id}" byte length does not match.`);
  }
  if (sha256Bytes(bytes) !== object.sha256) {
    throw new Error(`${label} member "${object.id}" checksum does not match.`);
  }
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

export function assertOnlyKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string
): void {
  const expected = [...keys].sort().join(',');
  if (Object.keys(value).sort().join(',') !== expected) {
    throw new Error(`${label} fields are invalid.`);
  }
}

export function requireSha256(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

export function requireSafeId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SAFE_ID.test(value) || value === '.' || value === '..') {
    throw new Error(`${label} is not a safe logical ID.`);
  }
  return value;
}

export function requireText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${label} must be text.`);
  return value;
}

export function requirePositiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return value as number;
}

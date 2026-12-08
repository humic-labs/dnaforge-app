import { describe, it, expect, vi } from 'vitest';
import type { PileupAlternateColumn, PileupMismatch } from '@waypoint/genome-data';
import {
  ALIGNMENT_TILE_BINARY_MAGIC,
  ALIGNMENT_TILE_BINARY_MIME,
  ALIGNMENT_TILE_BINARY_VERSION,
  decodeBinaryAlignmentTile,
  isBinaryAlignmentTilePayload,
  projectBinaryAlignmentTileRecords,
} from './alignment-tile-binary';

type EncodeRead = {
  start: number;
  end: number;
  flag: number;
  mapq: number;
  mateStart?: number;
  templateLength?: number;
  readId: string;
  blocks?: Array<{ start: number; end: number }>;
  mismatches?: PileupMismatch[];
};

function pad4(n: number): number {
  return Math.ceil(n / 4) * 4;
}

function encodeBaseCode(base: string | undefined): number {
  if (base === undefined) return 0;
  if (base === 'A') return 1;
  if (base === 'C') return 2;
  if (base === 'G') return 3;
  if (base === 'T') return 4;
  if (base === 'N') return 5;
  return 6;
}

function encodeBinaryAlignmentTile(opts: {
  chrom: string;
  level: number;
  tileIndex: number;
  start: number;
  end: number;
  sourceCount?: number;
  fine?: boolean;
  truncated?: boolean;
  reads: EncodeRead[];
  alternateColumns?: PileupAlternateColumn[];
}): ArrayBuffer {
  const enc = new TextEncoder();
  const readCount = opts.reads.length;
  const multiBlocks = opts.reads.some((r) => (r.blocks?.length ?? 1) >= 2);
  const extraStarts: number[] = [];
  const extraEnds: number[] = [];
  const blockCounts = new Uint16Array(readCount);
  if (multiBlocks) {
    for (let i = 0; i < readCount; i += 1) {
      const blocks = opts.reads[i]!.blocks;
      if (blocks && blocks.length >= 2) {
        blockCounts[i] = blocks.length;
        for (const b of blocks) {
          extraStarts.push(b.start);
          extraEnds.push(b.end);
        }
      } else {
        blockCounts[i] = 1;
      }
    }
  }
  const extraBlockCount = extraStarts.length;

  const mmOffsets = new Uint32Array(readCount + 1);
  const mmPosList: number[] = [];
  const mmPackedList: number[] = [];
  const extEntries: Record<string, { l?: number; r?: string; q?: string }> = {};
  for (let i = 0; i < readCount; i += 1) {
    mmOffsets[i] = mmPosList.length;
    for (const mm of opts.reads[i]!.mismatches ?? []) {
      const mIdx = mmPosList.length;
      const kindCode = mm.kind === 'sub' ? 0 : mm.kind === 'ins' ? 1 : 2;
      const refCode = encodeBaseCode(mm.refBase);
      const readCode = encodeBaseCode(mm.readBase);
      const baseQ = mm.baseQ ?? 255;
      const rawLen = mm.length ?? 1;
      const lenCode = rawLen >= 0x3fff ? 0x3fff : rawLen;
      if (refCode === 6 || readCode === 6 || lenCode === 0x3fff) {
        const entry: { l?: number; r?: string; q?: string } = {};
        if (lenCode === 0x3fff) entry.l = rawLen;
        if (refCode === 6 && mm.refBase !== undefined) entry.r = mm.refBase;
        if (readCode === 6 && mm.readBase !== undefined) entry.q = mm.readBase;
        extEntries[String(mIdx)] = entry;
      }
      const packed =
        (kindCode & 0x3) |
        ((refCode & 0xf) << 2) |
        ((readCode & 0xf) << 6) |
        ((baseQ & 0xff) << 10) |
        ((lenCode & 0x3fff) << 18);
      mmPosList.push(mm.pos);
      mmPackedList.push(packed >>> 0);
    }
  }
  mmOffsets[readCount] = mmPosList.length;
  const mismatchCount = mmPosList.length;
  const mismatchExtBytes =
    Object.keys(extEntries).length > 0 ? enc.encode(JSON.stringify(extEntries)) : new Uint8Array(0);

  const readIdOffsets = new Uint32Array(readCount + 1);
  const encodedIds = opts.reads.map((r) => enc.encode(r.readId));
  let readIdBlobLen = 0;
  for (let i = 0; i < readCount; i += 1) {
    readIdOffsets[i] = readIdBlobLen;
    readIdBlobLen += encodedIds[i]!.byteLength;
  }
  readIdOffsets[readCount] = readIdBlobLen;
  const readIdBlob = new Uint8Array(readIdBlobLen);
  for (let i = 0; i < readCount; i += 1) {
    readIdBlob.set(encodedIds[i]!, readIdOffsets[i]!);
  }

  const chromBytes = enc.encode(opts.chrom);
  const altCols = opts.alternateColumns ?? [];
  const altColBytes = altCols.length > 0 ? enc.encode(JSON.stringify(altCols)) : new Uint8Array(0);

  const flags =
    (opts.fine ? 1 : 0) |
    (opts.truncated ? 2 : 0) |
    (extraBlockCount > 0 ? 4 : 0) |
    (mismatchCount > 0 ? 8 : 0);

  const totalBytes =
    64 +
    readCount * 4 +
    readCount * 4 +
    pad4(readCount * 2) +
    pad4(readCount) +
    readCount * 4 +
    readCount * 4 +
    (extraBlockCount > 0 ? pad4(readCount * 2) + extraBlockCount * 4 * 2 : 0) +
    (mismatchCount > 0
      ? (readCount + 1) * 4 + mismatchCount * 4 * 2 + pad4(mismatchExtBytes.byteLength)
      : 0) +
    (readCount > 0 ? (readCount + 1) * 4 + pad4(readIdBlobLen) : 0) +
    pad4(chromBytes.byteLength) +
    pad4(altColBytes.byteLength);

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const header = [
    ALIGNMENT_TILE_BINARY_MAGIC,
    ALIGNMENT_TILE_BINARY_VERSION,
    opts.level,
    opts.tileIndex,
    opts.start,
    opts.end,
    readCount,
    opts.sourceCount ?? readCount,
    flags,
    extraBlockCount,
    mismatchCount,
    altCols.length,
    chromBytes.byteLength,
    readIdBlobLen,
    mismatchExtBytes.byteLength,
    altColBytes.byteLength,
  ];
  for (let i = 0; i < 16; i += 1) view.setUint32(i * 4, header[i]!, true);

  let off = 64;
  const writeU32 = (arr: ArrayLike<number>) => {
    const out = new Uint32Array(buffer, off, arr.length);
    for (let i = 0; i < arr.length; i += 1) out[i] = arr[i]!;
    off += arr.length * 4;
  };
  const writeI32 = (arr: ArrayLike<number>) => {
    const out = new Int32Array(buffer, off, arr.length);
    for (let i = 0; i < arr.length; i += 1) out[i] = arr[i]!;
    off += arr.length * 4;
  };
  const writeU16 = (arr: ArrayLike<number>) => {
    const out = new Uint16Array(buffer, off, arr.length);
    for (let i = 0; i < arr.length; i += 1) out[i] = arr[i]!;
    off += pad4(arr.length * 2);
  };
  const writeU8 = (arr: ArrayLike<number>) => {
    const out = new Uint8Array(buffer, off, arr.length);
    for (let i = 0; i < arr.length; i += 1) out[i] = arr[i]!;
    off += pad4(arr.length);
  };

  writeU32(opts.reads.map((r) => r.start));
  writeU32(opts.reads.map((r) => r.end));
  writeU16(opts.reads.map((r) => r.flag));
  writeU8(opts.reads.map((r) => r.mapq));
  writeI32(opts.reads.map((r) => r.mateStart ?? -1));
  writeI32(opts.reads.map((r) => r.templateLength ?? 0));

  if (extraBlockCount > 0) {
    writeU16(blockCounts);
    writeU32(extraStarts);
    writeU32(extraEnds);
  }
  if (mismatchCount > 0) {
    writeU32(mmOffsets);
    writeU32(mmPosList);
    writeU32(mmPackedList);
    if (mismatchExtBytes.byteLength > 0) writeU8(mismatchExtBytes);
  }
  if (readCount > 0) {
    writeU32(readIdOffsets);
    writeU8(readIdBlob);
  }
  if (chromBytes.byteLength > 0) writeU8(chromBytes);
  if (altColBytes.byteLength > 0) writeU8(altColBytes);

  return buffer;
}

describe('alignment-tile-binary (DFAT v1)', () => {
  it('decodes header, reads, pairs, mismatches, ext values, multi-blocks, and alternate columns', () => {
    const altCol: PileupAlternateColumn = {
      pos: 120,
      kind: 'sub',
      length: 1,
      refBase: 'A',
      readBase: 'G',
      coveringReadCount: 10,
      supportingReadCount: 4,
      weightedDepth: 9.5,
      weightedSupport: 3.9,
      weightedFraction: 0.41,
    };
    const buf = encodeBinaryAlignmentTile({
      chrom: 'chr11',
      level: 4,
      tileIndex: 7,
      start: 0,
      end: 16384,
      sourceCount: 5,
      fine: true,
      truncated: false,
      alternateColumns: [altCol],
      reads: [
        {
          start: 100,
          end: 250,
          flag: 0x1 | 0x2 | 0x20 | 0x40,
          mapq: 60,
          mateStart: 400,
          templateLength: 450,
          readId: 'paired-read-1',
          mismatches: [
            { pos: 120, kind: 'sub', length: 1, refBase: 'A', readBase: 'G', baseQ: 37 },
            { pos: 140, kind: 'ins', length: 3, readBase: 'ATG', baseQ: 30 },
            { pos: 180, kind: 'del', length: 20000, refBase: 'ACGT' },
          ],
        },
        {
          start: 300,
          end: 450,
          flag: 0x10,
          mapq: 42,
          readId: 'unpaired-rev',
        },
        {
          start: 500,
          end: 900,
          flag: 0x1 | 0x8 | 0x80,
          mapq: 50,
          templateLength: 0,
          readId: 'spliced-read-2',
          blocks: [
            { start: 500, end: 600 },
            { start: 800, end: 900 },
          ],
          mismatches: [
            { pos: 520, kind: 'sub', length: 1, refBase: 'C', readBase: 'T', baseQ: 25 },
            { pos: 850, kind: 'sub', length: 1, refBase: 'G', readBase: 'A', baseQ: 28 },
          ],
        },
      ],
    });

    const decoded = decodeBinaryAlignmentTile(buf);
    expect(ALIGNMENT_TILE_BINARY_MIME).toBe('application/x-dnaforge-alignment-tile-v1');
    expect(isBinaryAlignmentTilePayload(decoded)).toBe(true);
    expect(isBinaryAlignmentTilePayload({ reads: [] })).toBe(false);
    expect(decoded.chrom).toBe('chr11');
    expect(decoded.level).toBe(4);
    expect(decoded.tileIndex).toBe(7);
    expect(decoded.readCount).toBe(3);
    expect(decoded.sourceCount).toBe(5);
    expect(decoded.fine).toBe(true);
    expect(decoded.truncated).toBe(false);
    expect(decoded.hasMultiBlocks).toBe(true);
    expect(decoded.hasMismatches).toBe(true);
    expect(decoded.byteLength).toBe(buf.byteLength);
    expect(decoded.alternateColumns).toEqual([altCol]);

    const offset = 1_000_000;
    const records = projectBinaryAlignmentTileRecords(decoded, {
      chrom: 'chr11',
      globalStartBp: offset,
    });
    expect(records).toHaveLength(4);

    expect(records[0]!.chrom).toBe('chr11');
    expect(records[0]!.start).toBe(offset + 100);
    expect(records[0]!.end).toBe(offset + 250);
    expect(records[0]!.strand).toBe('+');
    expect(records[0]!.mapq).toBe(60);
    expect(records[0]!.readId).toBe('paired-read-1');
    expect(records[0]!.pair).toEqual({
      paired: true,
      properPair: true,
      readNumber: 1,
      mateUnmapped: false,
      mateReverse: true,
      mateStart: offset + 400,
      templateLength: 450,
    });
    expect(records[0]!.mismatches).toEqual([
      { pos: offset + 120, kind: 'sub', length: 1, refBase: 'A', readBase: 'G', baseQ: 37 },
      { pos: offset + 140, kind: 'ins', length: 3, readBase: 'ATG', baseQ: 30 },
      { pos: offset + 180, kind: 'del', length: 20000, refBase: 'ACGT' },
    ]);

    expect(records[1]!.strand).toBe('-');
    expect(records[1]!.pair).toBeUndefined();
    expect(records[1]!.mismatches).toBeUndefined();
    expect(records[1]!.readId).toBe('unpaired-rev');

    expect(records[2]!.start).toBe(offset + 500);
    expect(records[2]!.end).toBe(offset + 600);
    expect(records[2]!.alignmentStart).toBeUndefined();
    expect(records[2]!.readId).toBe('spliced-read-2');
    expect(records[2]!.pair).toEqual({
      paired: true,
      properPair: false,
      readNumber: 2,
      mateUnmapped: true,
      mateReverse: false,
      templateLength: 0,
    });
    expect(records[2]!.mismatches).toEqual([
      { pos: offset + 520, kind: 'sub', length: 1, refBase: 'C', readBase: 'T', baseQ: 25 },
    ]);

    expect(records[3]!.start).toBe(offset + 800);
    expect(records[3]!.end).toBe(offset + 900);
    expect(records[3]!.alignmentStart).toBe(offset + 500);
    expect(records[3]!.readId).toBe('spliced-read-2');
    expect(records[3]!.mismatches).toEqual([
      { pos: offset + 850, kind: 'sub', length: 1, refBase: 'G', readBase: 'A', baseQ: 28 },
    ]);
  });

  it('decodes readId lazily only when accessed and caches the string', () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
    const buf = encodeBinaryAlignmentTile({
      chrom: 'chr1',
      level: 4,
      tileIndex: 0,
      start: 0,
      end: 16384,
      reads: Array.from({ length: 50 }, (_, i) => ({
        start: 100 + i * 10,
        end: 250 + i * 10,
        flag: 0,
        mapq: 60,
        readId: `lazy-read-${i}`,
      })),
    });

    const decoded = decodeBinaryAlignmentTile(buf);
    decodeSpy.mockClear();

    const records = projectBinaryAlignmentTileRecords(decoded, { chrom: 'chr1', globalStartBp: 0 });
    expect(records).toHaveLength(50);
    expect(decodeSpy).not.toHaveBeenCalled();

    expect(records[7]!.readId).toBe('lazy-read-7');
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(records[7]!.readId).toBe('lazy-read-7');
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    decodeSpy.mockRestore();
  });

  it('decodes an empty guides-only binary tile cleanly', () => {
    const buf = encodeBinaryAlignmentTile({
      chrom: 'chr2',
      level: 5,
      tileIndex: 1,
      start: 32768,
      end: 65536,
      sourceCount: 0,
      fine: true,
      reads: [],
      alternateColumns: [
        {
          pos: 33000,
          kind: 'sub',
          length: 1,
          refBase: 'T',
          readBase: 'C',
          coveringReadCount: 12,
          supportingReadCount: 5,
          weightedDepth: 12,
          weightedSupport: 5,
          weightedFraction: 5 / 12,
        },
      ],
    });
    const decoded = decodeBinaryAlignmentTile(buf);
    expect(decoded.readCount).toBe(0);
    expect(decoded.altColCount).toBe(1);
    expect(projectBinaryAlignmentTileRecords(decoded, { chrom: 'chr2', globalStartBp: 0 })).toEqual(
      []
    );
  });

  it('rejects invalid magic, unsupported version, or truncated buffers', () => {
    expect(() => decodeBinaryAlignmentTile(new ArrayBuffer(16))).toThrow();
    const badMagic = new ArrayBuffer(64);
    new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
    expect(() => decodeBinaryAlignmentTile(badMagic)).toThrow();

    const valid = encodeBinaryAlignmentTile({
      chrom: 'chr1',
      level: 4,
      tileIndex: 0,
      start: 0,
      end: 16384,
      reads: [{ start: 10, end: 160, flag: 0, mapq: 60, readId: 'r1' }],
    });
    expect(() => decodeBinaryAlignmentTile(valid.slice(0, valid.byteLength - 8))).toThrow();
  });
});

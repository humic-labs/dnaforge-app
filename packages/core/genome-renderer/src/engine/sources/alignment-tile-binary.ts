import type { PileupAlternateColumn, PileupMismatch, PileupRecord } from '@waypoint/genome-data';

type PileupReadPair = NonNullable<PileupRecord['pair']>;

export const ALIGNMENT_TILE_BINARY_MIME = 'application/x-dnaforge-alignment-tile-v1';
export const ALIGNMENT_TILE_BINARY_MAGIC = 0x54414644;
export const ALIGNMENT_TILE_BINARY_VERSION = 1;

const BINARY_ALIGNMENT_PAYLOAD_KIND = 'dnaforge-alignment-tile-binary-v1' as const;
const HEADER_U32_COUNT = 16;
const HEADER_BYTE_LENGTH = HEADER_U32_COUNT * 4;
const FLAG_FINE = 1;
const FLAG_TRUNCATED = 2;
const FLAG_HAS_MULTI_BLOCKS = 4;
const FLAG_HAS_MISMATCHES = 8;
const BASE_EXT_CODE = 6;
const LENGTH_EXT_MASK = 0x3fff;
const BASE_Q_ABSENT = 255;

const BASE_LUT: ReadonlyArray<string | undefined> = [undefined, 'A', 'C', 'G', 'T', 'N'];
const KIND_LUT: ReadonlyArray<PileupMismatch['kind']> = ['sub', 'ins', 'del'];
const sharedUtf8Decoder = new TextDecoder('utf-8');

type MismatchExtEntry = {
  readonly l?: number;
  readonly r?: string;
  readonly q?: string;
};

type MismatchExtMap = Readonly<Record<string, MismatchExtEntry>>;

export interface BinaryAlignmentTilePayload {
  readonly kind: typeof BINARY_ALIGNMENT_PAYLOAD_KIND;
  readonly byteLength: number;
  readonly chrom: string;
  readonly level: number;
  readonly tileIndex: number;
  readonly start: number;
  readonly end: number;
  readonly readCount: number;
  readonly count: number;
  readonly sourceCount: number;
  readonly fine: boolean;
  readonly truncated: boolean;
  readonly hasMultiBlocks: boolean;
  readonly hasMismatches: boolean;
  readonly extraBlockCount: number;
  readonly mismatchCount: number;
  readonly altColCount: number;
  readonly starts: Uint32Array;
  readonly ends: Uint32Array;
  readonly bamFlags: Uint16Array;
  readonly mapqs: Uint8Array;
  readonly mateStarts: Int32Array;
  readonly templateLengths: Int32Array;
  readonly blockCounts: Uint16Array | null;
  readonly extraBlockStarts: Uint32Array | null;
  readonly extraBlockEnds: Uint32Array | null;
  readonly mmOffsets: Uint32Array | null;
  readonly mmPos: Uint32Array | null;
  readonly mmPacked: Uint32Array | null;
  readonly mismatchExtJsonBytes: Uint8Array | null;
  readonly readIdOffsets: Uint32Array | null;
  readonly readIdBlob: Uint8Array | null;
  readonly alternateColumns: ReadonlyArray<PileupAlternateColumn>;
  _mismatchExt?: MismatchExtMap | null;
}

function pad4(byteLen: number): number {
  return Math.ceil(byteLen / 4) * 4;
}

export function isBinaryAlignmentTilePayload(
  payload: unknown
): payload is BinaryAlignmentTilePayload {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as { kind?: unknown }).kind === BINARY_ALIGNMENT_PAYLOAD_KIND
  );
}

export function decodeBinaryAlignmentTile(buffer: ArrayBuffer): BinaryAlignmentTilePayload {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HEADER_BYTE_LENGTH) {
    throw new Error('Invalid alignment tile binary buffer: truncated header');
  }
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== ALIGNMENT_TILE_BINARY_MAGIC) {
    throw new Error(`Invalid alignment tile binary magic: 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== ALIGNMENT_TILE_BINARY_VERSION) {
    throw new Error(`Unsupported alignment tile binary version: ${version}`);
  }

  const level = view.getUint32(8, true);
  const tileIndex = view.getUint32(12, true);
  const start = view.getUint32(16, true);
  const end = view.getUint32(20, true);
  const readCount = view.getUint32(24, true);
  const sourceCount = view.getUint32(28, true);
  const flags = view.getUint32(32, true);
  const extraBlockCount = view.getUint32(36, true);
  const mismatchCount = view.getUint32(40, true);
  const altColCount = view.getUint32(44, true);
  const chromByteLen = view.getUint32(48, true);
  const readIdBlobLen = view.getUint32(52, true);
  const mismatchExtJsonLen = view.getUint32(56, true);
  const altColJsonLen = view.getUint32(60, true);

  if (readCount === 0 && (extraBlockCount > 0 || mismatchCount > 0)) {
    throw new Error('Invalid alignment tile binary header: blocks or mismatches without reads');
  }

  let offset = HEADER_BYTE_LENGTH;
  const totalBytes = buffer.byteLength;
  const advance = (rawBytes: number): number => {
    const padded = pad4(rawBytes);
    if (offset + padded > totalBytes) {
      throw new Error('Invalid alignment tile binary buffer: truncated section');
    }
    const startOffset = offset;
    offset += padded;
    return startOffset;
  };

  const starts = new Uint32Array(buffer, advance(readCount * 4), readCount);
  const ends = new Uint32Array(buffer, advance(readCount * 4), readCount);
  const bamFlags = new Uint16Array(buffer, advance(readCount * 2), readCount);
  const mapqs = new Uint8Array(buffer, advance(readCount), readCount);
  const mateStarts = new Int32Array(buffer, advance(readCount * 4), readCount);
  const templateLengths = new Int32Array(buffer, advance(readCount * 4), readCount);

  let blockCounts: Uint16Array | null = null;
  let extraBlockStarts: Uint32Array | null = null;
  let extraBlockEnds: Uint32Array | null = null;
  if (extraBlockCount > 0) {
    blockCounts = new Uint16Array(buffer, advance(readCount * 2), readCount);
    extraBlockStarts = new Uint32Array(buffer, advance(extraBlockCount * 4), extraBlockCount);
    extraBlockEnds = new Uint32Array(buffer, advance(extraBlockCount * 4), extraBlockCount);
    let requiredExtra = 0;
    for (let i = 0; i < readCount; i += 1) {
      const bc = blockCounts[i]!;
      if (bc >= 2) requiredExtra += bc;
    }
    if (requiredExtra > extraBlockCount) {
      throw new Error('Invalid alignment tile binary buffer: blockCounts exceed extraBlockCount');
    }
  }

  let mmOffsets: Uint32Array | null = null;
  let mmPos: Uint32Array | null = null;
  let mmPacked: Uint32Array | null = null;
  let mismatchExtJsonBytes: Uint8Array | null = null;
  if (mismatchCount > 0) {
    mmOffsets = new Uint32Array(buffer, advance((readCount + 1) * 4), readCount + 1);
    mmPos = new Uint32Array(buffer, advance(mismatchCount * 4), mismatchCount);
    mmPacked = new Uint32Array(buffer, advance(mismatchCount * 4), mismatchCount);
    if (mismatchExtJsonLen > 0) {
      mismatchExtJsonBytes = new Uint8Array(
        buffer,
        advance(mismatchExtJsonLen),
        mismatchExtJsonLen
      );
    }
    if ((mmOffsets[readCount] ?? 0) > mismatchCount) {
      throw new Error('Invalid alignment tile binary buffer: mismatch offsets out of bounds');
    }
  }

  let readIdOffsets: Uint32Array | null = null;
  let readIdBlob: Uint8Array | null = null;
  if (readCount > 0) {
    readIdOffsets = new Uint32Array(buffer, advance((readCount + 1) * 4), readCount + 1);
    readIdBlob = new Uint8Array(buffer, advance(readIdBlobLen), readIdBlobLen);
    if ((readIdOffsets[readCount] ?? 0) > readIdBlobLen) {
      throw new Error('Invalid alignment tile binary buffer: readId offsets out of bounds');
    }
  }

  const chromBytes =
    chromByteLen > 0 ? new Uint8Array(buffer, advance(chromByteLen), chromByteLen) : null;
  const chrom = chromBytes ? sharedUtf8Decoder.decode(chromBytes) : '';

  let alternateColumns: PileupAlternateColumn[] = [];
  if (altColJsonLen > 0) {
    const altColBytes = new Uint8Array(buffer, advance(altColJsonLen), altColJsonLen);
    const parsed: unknown = JSON.parse(sharedUtf8Decoder.decode(altColBytes));
    if (!Array.isArray(parsed)) {
      throw new Error('Invalid alignment tile binary buffer: alternateColumns must be an array');
    }
    alternateColumns = parsed as PileupAlternateColumn[];
  }

  return {
    kind: BINARY_ALIGNMENT_PAYLOAD_KIND,
    byteLength: totalBytes,
    chrom,
    level,
    tileIndex,
    start,
    end,
    readCount,
    count: readCount,
    sourceCount,
    fine: (flags & FLAG_FINE) !== 0,
    truncated: (flags & FLAG_TRUNCATED) !== 0,
    hasMultiBlocks: (flags & FLAG_HAS_MULTI_BLOCKS) !== 0,
    hasMismatches: (flags & FLAG_HAS_MISMATCHES) !== 0,
    extraBlockCount,
    mismatchCount,
    altColCount,
    starts,
    ends,
    bamFlags,
    mapqs,
    mateStarts,
    templateLengths,
    blockCounts,
    extraBlockStarts,
    extraBlockEnds,
    mmOffsets,
    mmPos,
    mmPacked,
    mismatchExtJsonBytes,
    readIdOffsets,
    readIdBlob,
    alternateColumns,
  };
}

function getMismatchExt(payload: BinaryAlignmentTilePayload): MismatchExtMap | null {
  if (payload._mismatchExt !== undefined) return payload._mismatchExt;
  const bytes = payload.mismatchExtJsonBytes;
  if (!bytes || bytes.byteLength === 0) {
    payload._mismatchExt = null;
    return null;
  }
  const parsed: unknown = JSON.parse(sharedUtf8Decoder.decode(bytes));
  const map = typeof parsed === 'object' && parsed !== null ? (parsed as MismatchExtMap) : null;
  payload._mismatchExt = map;
  return map;
}

function decodeMismatchAt(
  payload: BinaryAlignmentTilePayload,
  m: number,
  globalOffset: number
): PileupMismatch {
  const pos = payload.mmPos![m]! + globalOffset;
  const packed = payload.mmPacked![m]!;
  const kindBits = packed & 0x3;
  const refBits = (packed >>> 2) & 0xf;
  const readBits = (packed >>> 6) & 0xf;
  const baseQ = (packed >>> 10) & 0xff;
  const lenBits = (packed >>> 18) & LENGTH_EXT_MASK;

  let extEntry: MismatchExtEntry | undefined;
  if (refBits === BASE_EXT_CODE || readBits === BASE_EXT_CODE || lenBits === LENGTH_EXT_MASK) {
    extEntry = getMismatchExt(payload)?.[String(m)];
  }

  const kind = KIND_LUT[kindBits] ?? 'sub';
  const length = lenBits === LENGTH_EXT_MASK ? (extEntry?.l ?? 1) : lenBits;
  const refBase = refBits === BASE_EXT_CODE ? extEntry?.r : BASE_LUT[refBits];
  const readBase = readBits === BASE_EXT_CODE ? extEntry?.q : BASE_LUT[readBits];

  const out: PileupMismatch = { pos, kind, length };
  if (refBase !== undefined) out.refBase = refBase;
  if (readBase !== undefined) out.readBase = readBase;
  if (baseQ !== BASE_Q_ABSENT) out.baseQ = baseQ;
  return out;
}

function decodeReadId(payload: BinaryAlignmentTilePayload, index: number): string {
  const offsets = payload.readIdOffsets;
  const blob = payload.readIdBlob;
  if (!offsets || !blob) return '';
  const start = offsets[index]!;
  const end = offsets[index + 1]!;
  return end > start ? sharedUtf8Decoder.decode(blob.subarray(start, end)) : '';
}

function decodePair(
  payload: BinaryAlignmentTilePayload,
  index: number,
  flag: number,
  globalOffset: number
): PileupReadPair | undefined {
  if ((flag & 0x1) === 0) return undefined;
  const pair: PileupReadPair = {
    paired: true,
    properPair: (flag & 0x2) !== 0,
    mateUnmapped: (flag & 0x8) !== 0,
    mateReverse: (flag & 0x20) !== 0,
    templateLength: payload.templateLengths[index]!,
  };
  if ((flag & 0x40) !== 0) pair.readNumber = 1;
  else if ((flag & 0x80) !== 0) pair.readNumber = 2;
  const mateStart = payload.mateStarts[index]!;
  if (mateStart >= 0) pair.mateStart = mateStart + globalOffset;
  return pair;
}

function decodeMismatchesForRange(
  payload: BinaryAlignmentTilePayload,
  index: number,
  globalOffset: number,
  localBlockStart?: number,
  localBlockEnd?: number
): ReadonlyArray<PileupMismatch> | undefined {
  const mmOffsets = payload.mmOffsets;
  if (!mmOffsets) return undefined;
  const mmStart = mmOffsets[index]!;
  const mmEnd = mmOffsets[index + 1]!;
  if (mmEnd <= mmStart) return undefined;
  const mmPos = payload.mmPos!;
  const out: PileupMismatch[] = [];
  if (localBlockStart !== undefined && localBlockEnd !== undefined) {
    for (let m = mmStart; m < mmEnd; m += 1) {
      const localPos = mmPos[m]!;
      if (localPos >= localBlockStart && localPos < localBlockEnd) {
        out.push(decodeMismatchAt(payload, m, globalOffset));
      }
    }
    return out;
  }
  for (let m = mmStart; m < mmEnd; m += 1) {
    out.push(decodeMismatchAt(payload, m, globalOffset));
  }
  return out;
}

class BinaryPileupRecord implements PileupRecord {
  readonly chrom: string;
  readonly start: number;
  readonly end: number;
  readonly strand: '+' | '-';
  readonly mapq: number;
  readonly flag: number;
  readonly binaryPayload: BinaryAlignmentTilePayload;
  readonly binaryIndex: number;
  readonly binaryOffset: number;
  _layoutId = 0;
  _layoutRow = -1;
  private _readId: string | undefined = undefined;
  private _pair: PileupReadPair | null | undefined = null;
  _mismatches: ReadonlyArray<PileupMismatch> | null | undefined = null;

  constructor(
    payload: BinaryAlignmentTilePayload,
    index: number,
    chrom: string,
    start: number,
    end: number,
    flag: number,
    mapq: number,
    offset: number
  ) {
    this.binaryPayload = payload;
    this.binaryIndex = index;
    this.binaryOffset = offset;
    this.chrom = chrom;
    this.start = start;
    this.end = end;
    this.strand = (flag & 0x10) !== 0 ? '-' : '+';
    this.mapq = mapq;
    this.flag = flag;
  }

  get readId(): string {
    let value = this._readId;
    if (value === undefined) {
      value = decodeReadId(this.binaryPayload, this.binaryIndex);
      this._readId = value;
    }
    return value;
  }

  get pair(): PileupReadPair | undefined {
    if ((this.flag & 0x1) === 0) return undefined;
    let value = this._pair;
    if (value === null) {
      value = decodePair(this.binaryPayload, this.binaryIndex, this.flag, this.binaryOffset);
      this._pair = value;
    }
    return value;
  }

  get mismatches(): ReadonlyArray<PileupMismatch> | undefined {
    const cached = this._mismatches;
    if (cached !== null) return cached;
    const decoded = decodeMismatchesForRange(
      this.binaryPayload,
      this.binaryIndex,
      this.binaryOffset
    );
    this._mismatches = decoded;
    return decoded;
  }

  set mismatches(value: ReadonlyArray<PileupMismatch> | undefined) {
    this._mismatches = value;
  }
}

class BinaryMultiBlockPileupRecord implements PileupRecord {
  readonly chrom: string;
  readonly start: number;
  readonly end: number;
  readonly alignmentStart?: number;
  readonly strand: '+' | '-';
  readonly mapq: number;
  readonly flag: number;
  readonly binaryPayload: BinaryAlignmentTilePayload;
  readonly binaryIndex: number;
  readonly binaryOffset: number;
  _layoutId = 0;
  _layoutRow = -1;
  readonly _localBlockStart: number;
  readonly _localBlockEnd: number;
  private _readId: string | undefined = undefined;
  private _pair: PileupReadPair | null | undefined = null;
  _mismatches: ReadonlyArray<PileupMismatch> | null | undefined = null;

  constructor(
    payload: BinaryAlignmentTilePayload,
    index: number,
    chrom: string,
    localBlockStart: number,
    localBlockEnd: number,
    localAlignmentStart: number,
    flag: number,
    mapq: number,
    offset: number
  ) {
    this.binaryPayload = payload;
    this.binaryIndex = index;
    this.binaryOffset = offset;
    this._localBlockStart = localBlockStart;
    this._localBlockEnd = localBlockEnd;
    this.chrom = chrom;
    this.start = localBlockStart + offset;
    this.end = localBlockEnd + offset;
    if (localBlockStart !== localAlignmentStart) {
      this.alignmentStart = localAlignmentStart + offset;
    }
    this.strand = (flag & 0x10) !== 0 ? '-' : '+';
    this.mapq = mapq;
    this.flag = flag;
  }

  get readId(): string {
    let value = this._readId;
    if (value === undefined) {
      value = decodeReadId(this.binaryPayload, this.binaryIndex);
      this._readId = value;
    }
    return value;
  }

  get pair(): PileupReadPair | undefined {
    if ((this.flag & 0x1) === 0) return undefined;
    let value = this._pair;
    if (value === null) {
      value = decodePair(this.binaryPayload, this.binaryIndex, this.flag, this.binaryOffset);
      this._pair = value;
    }
    return value;
  }

  get mismatches(): ReadonlyArray<PileupMismatch> | undefined {
    const cached = this._mismatches;
    if (cached !== null) return cached;
    const decoded = decodeMismatchesForRange(
      this.binaryPayload,
      this.binaryIndex,
      this.binaryOffset,
      this._localBlockStart,
      this._localBlockEnd
    );
    this._mismatches = decoded;
    return decoded;
  }

  set mismatches(value: ReadonlyArray<PileupMismatch> | undefined) {
    this._mismatches = value;
  }
}

export type BinaryIndexedPileupRecord = BinaryPileupRecord | BinaryMultiBlockPileupRecord;

export function isBinaryPileupRecord(record: PileupRecord): record is BinaryIndexedPileupRecord {
  return (record as { readonly binaryPayload?: unknown }).binaryPayload !== undefined;
}

export function hasBinaryPileupMismatches(record: BinaryIndexedPileupRecord): boolean {
  const cached = record._mismatches;
  if (cached !== null) {
    return cached !== undefined && cached.length > 0;
  }
  const mmOffsets = record.binaryPayload.mmOffsets;
  if (!mmOffsets) return false;
  return mmOffsets[record.binaryIndex + 1]! > mmOffsets[record.binaryIndex]!;
}

export function resolveBinaryMismatchLength(
  payload: BinaryAlignmentTilePayload,
  mismatchIndex: number,
  packed: number
): number {
  const lenBits = (packed >>> 18) & LENGTH_EXT_MASK;
  const raw =
    lenBits === LENGTH_EXT_MASK
      ? (getMismatchExt(payload)?.[String(mismatchIndex)]?.l ?? 1)
      : lenBits;
  return raw > 1 ? raw : 1;
}

export function sameBinaryPileupRecordIdentity(a: PileupRecord, b: PileupRecord): boolean | null {
  if (!isBinaryPileupRecord(a) || !isBinaryPileupRecord(b)) return null;
  const ba = a;
  const bb = b;
  if (ba.strand !== bb.strand || ba.flag !== bb.flag) return false;
  if ((ba.flag & 0x1) !== 0) {
    const aMateRaw = ba.binaryPayload.mateStarts[ba.binaryIndex]!;
    const bMateRaw = bb.binaryPayload.mateStarts[bb.binaryIndex]!;
    const aMate = aMateRaw >= 0 ? aMateRaw + ba.binaryOffset : -1;
    const bMate = bMateRaw >= 0 ? bMateRaw + bb.binaryOffset : -1;
    if (aMate !== bMate) return false;
  }
  const pa = ba.binaryPayload;
  const pb = bb.binaryPayload;
  const offA = pa.readIdOffsets;
  const offB = pb.readIdOffsets;
  const blobA = pa.readIdBlob;
  const blobB = pb.readIdBlob;
  if (!offA || !blobA || !offB || !blobB) {
    return ba.readId === bb.readId;
  }
  const sA = offA[ba.binaryIndex]!;
  const eA = offA[ba.binaryIndex + 1]!;
  const sB = offB[bb.binaryIndex]!;
  const eB = offB[bb.binaryIndex + 1]!;
  const len = eA - sA;
  if (len !== eB - sB) return false;
  for (let i = 0; i < len; i += 1) {
    if (blobA[sA + i] !== blobB[sB + i]) return false;
  }
  return true;
}

export function projectBinaryAlignmentTileRecords(
  payload: BinaryAlignmentTilePayload,
  chromosome: { readonly chrom: string; readonly globalStartBp: number },
  maxReads?: number
): PileupRecord[] {
  const readCount = payload.readCount;
  if (readCount === 0) return [];
  const chrom = chromosome.chrom;
  const offset = chromosome.globalStartBp;
  const starts = payload.starts;
  const ends = payload.ends;
  const bamFlags = payload.bamFlags;
  const mapqs = payload.mapqs;
  const blockCounts = payload.blockCounts;
  const extraStarts = payload.extraBlockStarts;
  const extraEnds = payload.extraBlockEnds;
  const stride =
    maxReads !== undefined && maxReads > 0 && readCount > maxReads
      ? Math.ceil(readCount / maxReads)
      : 1;

  if (!blockCounts || !extraStarts || !extraEnds) {
    const outCount = stride === 1 ? readCount : Math.ceil(readCount / stride);
    const out = new Array<PileupRecord>(outCount);
    let write = 0;
    for (let i = 0; i < readCount; i += stride) {
      out[write++] = new BinaryPileupRecord(
        payload,
        i,
        chrom,
        starts[i]! + offset,
        ends[i]! + offset,
        bamFlags[i]!,
        mapqs[i]!,
        offset
      );
    }
    return out;
  }

  const out: PileupRecord[] = [];
  let extraCursor = 0;
  for (let i = 0; i < readCount; i += 1) {
    const bc = blockCounts[i]!;
    const include = stride === 1 || i % stride === 0;
    if (bc >= 2) {
      if (include) {
        const readStart = starts[i]!;
        const flag = bamFlags[i]!;
        const mapq = mapqs[i]!;
        for (let b = 0; b < bc; b += 1) {
          out.push(
            new BinaryMultiBlockPileupRecord(
              payload,
              i,
              chrom,
              extraStarts[extraCursor + b]!,
              extraEnds[extraCursor + b]!,
              readStart,
              flag,
              mapq,
              offset
            )
          );
        }
      }
      extraCursor += bc;
    } else if (include) {
      out.push(
        new BinaryPileupRecord(
          payload,
          i,
          chrom,
          starts[i]! + offset,
          ends[i]! + offset,
          bamFlags[i]!,
          mapqs[i]!,
          offset
        )
      );
    }
  }
  return out;
}

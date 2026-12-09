export type StreamTabularDelimiter = ',' | '\t';

export const INITIAL_CHECKPOINT_STRIDE = 64;
export const DEFAULT_MAX_CHECKPOINTS = 65_536;

type QuoteState = 'outside' | 'inside' | 'after-quote-in-quoted' | 'after-closing-quote';

const BYTE_LF = 0x0a;
const BYTE_CR = 0x0d;
const BYTE_QUOTE = 0x22;
const BYTE_SPACE = 0x20;
const BYTE_TAB = 0x09;
const BYTE_VTAB = 0x0b;
const BYTE_FF = 0x0c;
const BYTE_COMMA = 0x2c;
const UTF8_BOM_0 = 0xef;
const UTF8_BOM_1 = 0xbb;
const UTF8_BOM_2 = 0xbf;

function delimiterByteOf(delimiter: StreamTabularDelimiter): number {
  return delimiter === '\t' ? BYTE_TAB : BYTE_COMMA;
}

function isAsciiWhitespace(byte: number): boolean {
  return (
    byte === BYTE_SPACE ||
    byte === BYTE_TAB ||
    byte === BYTE_LF ||
    byte === BYTE_CR ||
    byte === BYTE_VTAB ||
    byte === BYTE_FF
  );
}

export interface SparseCheckpointSnapshot {
  readonly stride: number;
  readonly count: number;
  readonly checkpoints: Float64Array;
}

export class SparseRowCheckpointIndex {
  private stride: number;
  private count = 0;
  private checkpoints: Float64Array;

  constructor(initialStride = INITIAL_CHECKPOINT_STRIDE, maxCheckpoints = DEFAULT_MAX_CHECKPOINTS) {
    if (!Number.isInteger(initialStride) || initialStride < 1) {
      throw new RangeError('Checkpoint stride must be a positive integer.');
    }
    if (!Number.isInteger(maxCheckpoints) || maxCheckpoints < 2 || maxCheckpoints % 2 !== 0) {
      throw new RangeError('Max checkpoints must be an even integer >= 2.');
    }
    this.stride = initialStride;
    this.checkpoints = new Float64Array(maxCheckpoints);
  }

  get currentStride(): number {
    return this.stride;
  }

  get checkpointCount(): number {
    return this.count;
  }

  recordRow(rowIndex: number, byteOffset: number): void {
    if (rowIndex % this.stride !== 0) return;
    if (this.count === this.checkpoints.length) {
      const half = this.checkpoints.length >>> 1;
      for (let i = 0; i < half; i++) {
        this.checkpoints[i] = this.checkpoints[i * 2];
      }
      this.count = half;
      this.stride *= 2;
      if (rowIndex % this.stride !== 0) return;
    }
    this.checkpoints[this.count++] = byteOffset;
  }

  seek(targetRow: number): { byteOffset: number; startRow: number; skipRows: number } {
    if (this.count === 0 || targetRow <= 0) {
      return {
        byteOffset: this.count > 0 ? this.checkpoints[0] : 0,
        startRow: 0,
        skipRows: Math.max(0, targetRow),
      };
    }
    const index = Math.min(Math.floor(targetRow / this.stride), this.count - 1);
    const startRow = index * this.stride;
    return {
      byteOffset: this.checkpoints[index],
      startRow,
      skipRows: targetRow - startRow,
    };
  }

  snapshot(): SparseCheckpointSnapshot {
    return {
      stride: this.stride,
      count: this.count,
      checkpoints: this.checkpoints.slice(0, this.count),
    };
  }

  replaceFromSnapshot(snapshot: SparseCheckpointSnapshot): void {
    this.stride = snapshot.stride;
    this.count = snapshot.count;
    if (snapshot.checkpoints.length > this.checkpoints.length) {
      this.checkpoints = new Float64Array(snapshot.checkpoints.length);
    }
    this.checkpoints.set(snapshot.checkpoints.subarray(0, snapshot.count), 0);
  }
}

export type ScanStepResult = { ok: true } | { ok: false; error: string };

export class TabularByteIndexer {
  private readonly delimByte: number;
  private quoteState: QuoteState = 'outside';
  private pendingCr = false;
  private bomBuffer: number[] | null = [];
  private bytePosition = 0;
  private rowStartOffset = 0;
  private rowStartAssigned = false;
  private rowColCount = 1;
  private fieldByteCount = 0;
  private rowHasContent = false;
  private totalNonEmptyRows = 0;
  private maxColumns = 0;
  private errorMessage: string | null = null;
  readonly index: SparseRowCheckpointIndex;

  constructor(
    delimiter: StreamTabularDelimiter,
    options?: { initialStride?: number; maxCheckpoints?: number }
  ) {
    this.delimByte = delimiterByteOf(delimiter);
    this.index = new SparseRowCheckpointIndex(
      options?.initialStride ?? INITIAL_CHECKPOINT_STRIDE,
      options?.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS
    );
  }

  get rowsIndexed(): number {
    return this.totalNonEmptyRows;
  }

  get columnsFound(): number {
    return this.maxColumns;
  }

  get bytesProcessed(): number {
    return this.bytePosition;
  }

  get error(): string | null {
    return this.errorMessage;
  }

  push(chunk: Uint8Array): ScanStepResult {
    if (this.errorMessage) return { ok: false, error: this.errorMessage };
    if (chunk.byteLength === 0) return { ok: true };

    let start = 0;
    if (this.bomBuffer !== null) {
      while (start < chunk.byteLength && this.bomBuffer.length < 3) {
        this.bomBuffer.push(chunk[start++]);
      }
      if (this.bomBuffer.length < 3) {
        return { ok: true };
      }
      const prefix = this.bomBuffer;
      this.bomBuffer = null;
      if (prefix[0] === UTF8_BOM_0 && prefix[1] === UTF8_BOM_1 && prefix[2] === UTF8_BOM_2) {
        this.bytePosition = 3;
        this.rowStartOffset = 3;
      } else {
        const prefixResult = this.processBuffer(Uint8Array.from(prefix), 0, prefix.length);
        if (!prefixResult.ok) return prefixResult;
      }
    }

    if (start < chunk.byteLength) {
      return this.processBuffer(chunk, start, chunk.byteLength);
    }
    return { ok: true };
  }

  finish(): ScanStepResult {
    if (this.errorMessage) return { ok: false, error: this.errorMessage };
    if (this.bomBuffer !== null) {
      const prefix = this.bomBuffer;
      this.bomBuffer = null;
      if (prefix.length > 0) {
        const res = this.processBuffer(Uint8Array.from(prefix), 0, prefix.length);
        if (!res.ok) return res;
      }
    }
    if (this.pendingCr) {
      this.pendingCr = false;
      this.commitRow();
    }
    if (this.quoteState === 'after-quote-in-quoted') {
      this.quoteState = 'after-closing-quote';
    }
    if (this.quoteState === 'inside') {
      this.errorMessage = 'Unterminated quoted field.';
      return { ok: false, error: this.errorMessage };
    }
    if (this.rowHasContent) {
      this.commitRow();
    }
    return { ok: true };
  }

  private commitRow(): void {
    if (this.rowHasContent) {
      this.index.recordRow(this.totalNonEmptyRows, this.rowStartOffset);
      this.totalNonEmptyRows += 1;
      if (this.rowColCount > this.maxColumns) {
        this.maxColumns = this.rowColCount;
      }
    }
    this.rowColCount = 1;
    this.fieldByteCount = 0;
    this.rowHasContent = false;
    this.quoteState = 'outside';
    this.rowStartAssigned = false;
  }

  private processBuffer(buf: Uint8Array, from: number, to: number): ScanStepResult {
    const delim = this.delimByte;
    for (let i = from; i < to; i++) {
      const b = buf[i];
      const pos = this.bytePosition++;

      if (this.pendingCr) {
        this.pendingCr = false;
        if (b === BYTE_LF) {
          this.commitRow();
          continue;
        }
        this.commitRow();
      }

      if (!this.rowStartAssigned) {
        this.rowStartOffset = pos;
        this.rowStartAssigned = true;
      }

      if (this.quoteState === 'after-quote-in-quoted') {
        if (b === BYTE_QUOTE) {
          this.quoteState = 'inside';
          this.fieldByteCount += 1;
          this.rowHasContent = true;
          continue;
        }
        this.quoteState = 'after-closing-quote';
      }

      if (this.quoteState === 'inside') {
        if (b === BYTE_QUOTE) {
          this.quoteState = 'after-quote-in-quoted';
        } else {
          this.fieldByteCount += 1;
          if (!isAsciiWhitespace(b)) this.rowHasContent = true;
        }
        continue;
      }

      if (b === delim) {
        this.rowColCount += 1;
        this.fieldByteCount = 0;
        this.quoteState = 'outside';
        continue;
      }

      if (b === BYTE_LF) {
        this.commitRow();
        continue;
      }

      if (b === BYTE_CR) {
        this.pendingCr = true;
        continue;
      }

      if (this.quoteState === 'after-closing-quote') {
        this.errorMessage = 'Unexpected text after closing quote.';
        return { ok: false, error: this.errorMessage };
      }

      if (b === BYTE_QUOTE) {
        if (this.fieldByteCount !== 0) {
          this.errorMessage = 'Unexpected quote in an unquoted field.';
          return { ok: false, error: this.errorMessage };
        }
        this.quoteState = 'inside';
        continue;
      }

      this.fieldByteCount += 1;
      if (!isAsciiWhitespace(b)) this.rowHasContent = true;
    }
    return { ok: true };
  }
}

export interface RowDecodeOptions {
  readonly delimiter: StreamTabularDelimiter;
  readonly skipRows: number;
  readonly maxRows: number;
  readonly stripLeadingBom?: boolean;
  readonly stopAfterTrailingIncompleteRow?: boolean;
}

export type RowDecodeResult =
  | { ok: true; rows: string[][]; done: boolean; bytesConsumed: number }
  | { ok: false; error: string };

export class TabularRowDecoder {
  private readonly delimByte: number;
  private readonly skipTarget: number;
  private readonly maxRows: number;
  private readonly decoder = new TextDecoder('utf-8');
  private quoteState: QuoteState = 'outside';
  private pendingCr = false;
  private bomBuffer: number[] | null;
  private skipped = 0;
  private collecting = false;
  private fieldBytes: number[] = [];
  private currentRow: string[] = [];
  private fieldByteCount = 0;
  private rowHasContent = false;
  private rows: string[][] = [];
  private consumed = 0;
  private errorMessage: string | null = null;

  constructor(options: RowDecodeOptions) {
    this.delimByte = delimiterByteOf(options.delimiter);
    this.skipTarget = Math.max(0, options.skipRows);
    this.maxRows = Math.max(0, options.maxRows);
    this.collecting = this.skipTarget === 0 && this.maxRows > 0;
    this.bomBuffer = options.stripLeadingBom ? [] : null;
  }

  get isDone(): boolean {
    return this.rows.length >= this.maxRows;
  }

  push(chunk: Uint8Array): RowDecodeResult {
    if (this.errorMessage) return { ok: false, error: this.errorMessage };
    if (this.isDone || chunk.byteLength === 0) {
      return { ok: true, rows: this.rows, done: this.isDone, bytesConsumed: this.consumed };
    }

    let start = 0;
    if (this.bomBuffer !== null) {
      while (start < chunk.byteLength && this.bomBuffer.length < 3) {
        this.bomBuffer.push(chunk[start++]);
      }
      if (this.bomBuffer.length < 3) {
        return { ok: true, rows: this.rows, done: this.isDone, bytesConsumed: this.consumed };
      }
      const prefix = this.bomBuffer;
      this.bomBuffer = null;
      if (prefix[0] === UTF8_BOM_0 && prefix[1] === UTF8_BOM_1 && prefix[2] === UTF8_BOM_2) {
        this.consumed += 3;
      } else {
        const res = this.processBuffer(Uint8Array.from(prefix), 0, prefix.length);
        if (!res.ok) return res;
        if (this.isDone) return res;
      }
    }

    if (start < chunk.byteLength) {
      return this.processBuffer(chunk, start, chunk.byteLength);
    }
    return { ok: true, rows: this.rows, done: this.isDone, bytesConsumed: this.consumed };
  }

  finish(ignoreTrailingIncompleteRow = false): RowDecodeResult {
    if (this.errorMessage) return { ok: false, error: this.errorMessage };
    if (this.isDone) {
      return { ok: true, rows: this.rows, done: true, bytesConsumed: this.consumed };
    }
    if (this.bomBuffer !== null) {
      const prefix = this.bomBuffer;
      this.bomBuffer = null;
      if (prefix.length > 0) {
        const res = this.processBuffer(Uint8Array.from(prefix), 0, prefix.length);
        if (!res.ok) return res;
        if (this.isDone) return res;
      }
    }
    if (this.pendingCr) {
      this.pendingCr = false;
      this.commitRow();
      return { ok: true, rows: this.rows, done: true, bytesConsumed: this.consumed };
    }
    if (ignoreTrailingIncompleteRow) {
      return { ok: true, rows: this.rows, done: true, bytesConsumed: this.consumed };
    }
    if (this.quoteState === 'after-quote-in-quoted') {
      this.quoteState = 'after-closing-quote';
    }
    if (this.quoteState === 'inside') {
      this.errorMessage = 'Unterminated quoted field.';
      return { ok: false, error: this.errorMessage };
    }
    if (this.rowHasContent) {
      this.commitRow();
    }
    return { ok: true, rows: this.rows, done: true, bytesConsumed: this.consumed };
  }

  private pushField(): void {
    if (this.collecting) {
      this.currentRow.push(
        this.fieldBytes.length === 0 ? '' : this.decoder.decode(Uint8Array.from(this.fieldBytes))
      );
      this.fieldBytes.length = 0;
    }
    this.fieldByteCount = 0;
    this.quoteState = 'outside';
  }

  private commitRow(): void {
    if (this.rowHasContent) {
      if (this.collecting) {
        this.pushField();
        this.rows.push(this.currentRow);
        this.currentRow = [];
        if (this.rows.length >= this.maxRows) {
          this.collecting = false;
        }
      } else {
        this.skipped += 1;
        if (this.skipped >= this.skipTarget && this.rows.length < this.maxRows) {
          this.collecting = true;
        }
      }
    } else if (this.collecting) {
      this.currentRow.length = 0;
      this.fieldBytes.length = 0;
    }
    this.fieldByteCount = 0;
    this.rowHasContent = false;
    this.quoteState = 'outside';
  }

  private processBuffer(buf: Uint8Array, from: number, to: number): RowDecodeResult {
    const delim = this.delimByte;
    for (let i = from; i < to; i++) {
      if (this.isDone) break;
      const b = buf[i];
      this.consumed += 1;

      if (this.pendingCr) {
        this.pendingCr = false;
        if (b === BYTE_LF) {
          this.commitRow();
          continue;
        }
        this.commitRow();
        if (this.isDone) break;
      }

      if (this.quoteState === 'after-quote-in-quoted') {
        if (b === BYTE_QUOTE) {
          this.quoteState = 'inside';
          this.fieldByteCount += 1;
          this.rowHasContent = true;
          if (this.collecting) this.fieldBytes.push(BYTE_QUOTE);
          continue;
        }
        this.quoteState = 'after-closing-quote';
      }

      if (this.quoteState === 'inside') {
        if (b === BYTE_QUOTE) {
          this.quoteState = 'after-quote-in-quoted';
        } else {
          this.fieldByteCount += 1;
          if (!isAsciiWhitespace(b)) this.rowHasContent = true;
          if (this.collecting) this.fieldBytes.push(b);
        }
        continue;
      }

      if (b === delim) {
        this.pushField();
        continue;
      }

      if (b === BYTE_LF) {
        this.commitRow();
        continue;
      }

      if (b === BYTE_CR) {
        this.pendingCr = true;
        continue;
      }

      if (this.quoteState === 'after-closing-quote') {
        this.errorMessage = 'Unexpected text after closing quote.';
        return { ok: false, error: this.errorMessage };
      }

      if (b === BYTE_QUOTE) {
        if (this.fieldByteCount !== 0) {
          this.errorMessage = 'Unexpected quote in an unquoted field.';
          return { ok: false, error: this.errorMessage };
        }
        this.quoteState = 'inside';
        continue;
      }

      this.fieldByteCount += 1;
      if (!isAsciiWhitespace(b)) this.rowHasContent = true;
      if (this.collecting) this.fieldBytes.push(b);
    }
    return { ok: true, rows: this.rows, done: this.isDone, bytesConsumed: this.consumed };
  }
}

export class TabularStreamSearcher {
  private readonly delimByte: number;
  private readonly queryLower: string;
  private readonly asciiQueryBytes: Uint8Array | null;
  private readonly skipFirstRow: boolean;
  private readonly decoder = new TextDecoder('utf-8');
  private quoteState: QuoteState = 'outside';
  private pendingCr = false;
  private bomBuffer: number[] | null = [];
  private fieldBytes: number[] = [];
  private fieldByteCount = 0;
  private rowHasContent = false;
  private currentRowIndex = 0;
  private matchedInRow = false;
  private errorMessage: string | null = null;
  private readonly onMatch: (sourceRow: number) => boolean;

  constructor(options: {
    delimiter: StreamTabularDelimiter;
    query: string;
    skipFirstRow: boolean;
    onMatch: (sourceRow: number) => boolean;
  }) {
    this.delimByte = delimiterByteOf(options.delimiter);
    this.queryLower = options.query.trim().toLowerCase();
    this.skipFirstRow = options.skipFirstRow;
    this.onMatch = options.onMatch;
    this.asciiQueryBytes = toPureAsciiLowerBytes(this.queryLower);
  }

  push(chunk: Uint8Array): ScanStepResult & { continueScanning?: boolean } {
    if (this.errorMessage) return { ok: false, error: this.errorMessage };
    if (this.queryLower.length === 0 || chunk.byteLength === 0) {
      return { ok: true, continueScanning: true };
    }

    let start = 0;
    if (this.bomBuffer !== null) {
      while (start < chunk.byteLength && this.bomBuffer.length < 3) {
        this.bomBuffer.push(chunk[start++]);
      }
      if (this.bomBuffer.length < 3) return { ok: true, continueScanning: true };
      const prefix = this.bomBuffer;
      this.bomBuffer = null;
      if (!(prefix[0] === UTF8_BOM_0 && prefix[1] === UTF8_BOM_1 && prefix[2] === UTF8_BOM_2)) {
        const res = this.processBuffer(Uint8Array.from(prefix), 0, prefix.length);
        if (!res.ok || !res.continueScanning) return res;
      }
    }

    if (start < chunk.byteLength) {
      return this.processBuffer(chunk, start, chunk.byteLength);
    }
    return { ok: true, continueScanning: true };
  }

  finish(): ScanStepResult {
    if (this.errorMessage) return { ok: false, error: this.errorMessage };
    if (this.bomBuffer !== null) {
      const prefix = this.bomBuffer;
      this.bomBuffer = null;
      if (prefix.length > 0) {
        const res = this.processBuffer(Uint8Array.from(prefix), 0, prefix.length);
        if (!res.ok) return res;
      }
    }
    if (this.pendingCr) {
      this.pendingCr = false;
      this.commitRow();
      return { ok: true };
    }
    if (this.quoteState === 'after-quote-in-quoted') {
      this.quoteState = 'after-closing-quote';
    }
    if (this.quoteState === 'inside') {
      this.errorMessage = 'Unterminated quoted field.';
      return { ok: false, error: this.errorMessage };
    }
    if (this.rowHasContent) {
      this.commitRow();
    }
    return { ok: true };
  }

  private checkField(): void {
    if (this.matchedInRow || this.fieldBytes.length === 0) {
      this.fieldBytes.length = 0;
      return;
    }
    if (this.asciiQueryBytes !== null) {
      if (containsAsciiLower(this.fieldBytes, this.asciiQueryBytes)) {
        this.matchedInRow = true;
      }
      this.fieldBytes.length = 0;
      return;
    }
    const text = this.decoder.decode(Uint8Array.from(this.fieldBytes));
    this.fieldBytes.length = 0;
    if (text.toLowerCase().includes(this.queryLower)) {
      this.matchedInRow = true;
    }
  }

  private commitRow(): boolean {
    let keepGoing = true;
    if (this.rowHasContent) {
      const rowIndex = this.currentRowIndex++;
      if (!(this.skipFirstRow && rowIndex === 0)) {
        this.checkField();
        if (this.matchedInRow) {
          keepGoing = this.onMatch(rowIndex);
        }
      }
    }
    this.fieldBytes.length = 0;
    this.fieldByteCount = 0;
    this.rowHasContent = false;
    this.matchedInRow = false;
    this.quoteState = 'outside';
    return keepGoing;
  }

  private processBuffer(
    buf: Uint8Array,
    from: number,
    to: number
  ): ScanStepResult & { continueScanning?: boolean } {
    const delim = this.delimByte;
    for (let i = from; i < to; i++) {
      const b = buf[i];

      if (this.pendingCr) {
        this.pendingCr = false;
        if (b === BYTE_LF) {
          if (!this.commitRow()) return { ok: true, continueScanning: false };
          continue;
        }
        if (!this.commitRow()) return { ok: true, continueScanning: false };
      }

      if (this.quoteState === 'after-quote-in-quoted') {
        if (b === BYTE_QUOTE) {
          this.quoteState = 'inside';
          this.fieldByteCount += 1;
          this.rowHasContent = true;
          if (!this.matchedInRow) this.fieldBytes.push(BYTE_QUOTE);
          continue;
        }
        this.quoteState = 'after-closing-quote';
      }

      if (this.quoteState === 'inside') {
        if (b === BYTE_QUOTE) {
          this.quoteState = 'after-quote-in-quoted';
        } else {
          this.fieldByteCount += 1;
          if (!isAsciiWhitespace(b)) this.rowHasContent = true;
          if (!this.matchedInRow) this.fieldBytes.push(b);
        }
        continue;
      }

      if (b === delim) {
        this.checkField();
        this.fieldByteCount = 0;
        this.quoteState = 'outside';
        continue;
      }

      if (b === BYTE_LF) {
        if (!this.commitRow()) return { ok: true, continueScanning: false };
        continue;
      }

      if (b === BYTE_CR) {
        this.pendingCr = true;
        continue;
      }

      if (this.quoteState === 'after-closing-quote') {
        this.errorMessage = 'Unexpected text after closing quote.';
        return { ok: false, error: this.errorMessage };
      }

      if (b === BYTE_QUOTE) {
        if (this.fieldByteCount !== 0) {
          this.errorMessage = 'Unexpected quote in an unquoted field.';
          return { ok: false, error: this.errorMessage };
        }
        this.quoteState = 'inside';
        continue;
      }

      this.fieldByteCount += 1;
      if (!isAsciiWhitespace(b)) this.rowHasContent = true;
      if (!this.matchedInRow) this.fieldBytes.push(b);
    }
    return { ok: true, continueScanning: true };
  }
}

function toPureAsciiLowerBytes(text: string): Uint8Array | null {
  if (text.length === 0) return null;
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x80) return null;
    out[i] = code >= 0x41 && code <= 0x5a ? code + 32 : code;
  }
  return out;
}

function containsAsciiLower(haystack: readonly number[], needle: Uint8Array): boolean {
  const nLen = needle.length;
  const hLen = haystack.length;
  if (nLen === 0 || hLen < nLen) return false;
  const first = needle[0];
  const limit = hLen - nLen;
  for (let i = 0; i <= limit; i++) {
    let b = haystack[i];
    if (b >= 0x41 && b <= 0x5a) b += 32;
    if (b !== first) continue;
    let matched = true;
    for (let j = 1; j < nLen; j++) {
      let hb = haystack[i + j];
      if (hb >= 0x41 && hb <= 0x5a) hb += 32;
      if (hb !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

export function inferStreamHeaderRow(rows: readonly (readonly string[])[]): boolean {
  if (rows.length < 2) return false;
  const first = rows[0];
  return (
    first.length > 0 &&
    first.every((cell) => {
      const trimmed = cell.trim();
      return trimmed.length > 0 && Number.isNaN(Number(trimmed));
    })
  );
}

export function padRowCells(row: readonly string[], totalColumns: number): string[] {
  if (row.length >= totalColumns) return [...row];
  const out = new Array<string>(totalColumns);
  for (let i = 0; i < row.length; i++) out[i] = row[i];
  for (let i = row.length; i < totalColumns; i++) out[i] = '';
  return out;
}

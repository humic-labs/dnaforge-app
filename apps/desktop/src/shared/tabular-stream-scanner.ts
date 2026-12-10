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

abstract class TabularByteScanner {
  private readonly delimiterByte: number;
  private prefix: number[] | null;
  private quoteState: QuoteState = 'outside';
  private pendingCr = false;
  private fieldStarted = false;
  private rowHasContent = false;
  private rowStart = 0;
  protected consumed = 0;
  protected errorMessage: string | null = null;
  protected capturing = false;
  protected fieldBytes: number[] = [];

  constructor(delimiter: StreamTabularDelimiter, stripBom = true) {
    this.delimiterByte = delimiterByteOf(delimiter);
    this.prefix = stripBom ? [] : null;
  }

  protected abstract endField(): void;
  protected abstract endRow(hasContent: boolean, start: number): boolean;

  private commitRow(nextRowStart: number): boolean {
    const more = this.endRow(this.rowHasContent, this.rowStart);
    this.rowStart = nextRowStart;
    this.rowHasContent = false;
    this.fieldStarted = false;
    this.quoteState = 'outside';
    return more;
  }

  protected scan(chunk: Uint8Array): boolean {
    let start = 0;
    if (this.prefix !== null) {
      const prefix = this.prefix;
      while (start < chunk.length && prefix.length < 3) prefix.push(chunk[start++]);
      if (prefix.length < 3) return true;
      this.prefix = null;
      if (prefix[0] === UTF8_BOM_0 && prefix[1] === UTF8_BOM_1 && prefix[2] === UTF8_BOM_2) {
        this.consumed = 3;
        this.rowStart = 3;
      } else if (!this.scanBytes(Uint8Array.from(prefix), 0)) {
        return false;
      }
    }
    return this.scanBytes(chunk, start);
  }

  protected finishScan(ignoreTrailingIncompleteRow = false): void {
    if (this.prefix !== null) {
      const prefix = this.prefix;
      this.prefix = null;
      if (!this.scanBytes(Uint8Array.from(prefix), 0)) return;
    }
    if (this.pendingCr) {
      this.pendingCr = false;
      this.commitRow(this.consumed);
    } else if (!ignoreTrailingIncompleteRow) {
      if (this.quoteState === 'inside') {
        this.errorMessage = 'Unterminated quoted field.';
      } else if (this.rowHasContent) {
        this.commitRow(this.consumed);
      } else if (this.quoteState === 'after-quote-in-quoted') {
        this.quoteState = 'after-closing-quote';
      }
    }
  }

  private appendBytes(bytes: Uint8Array, start: number, end: number): void {
    this.fieldStarted = true;
    if (!this.rowHasContent) {
      for (let j = start; j < end; j++) {
        if (!isAsciiWhitespace(bytes[j])) {
          this.rowHasContent = true;
          break;
        }
      }
    }
    if (this.capturing) {
      for (let j = start; j < end; j++) this.fieldBytes.push(bytes[j]);
    }
  }

  private scanBytes(bytes: Uint8Array, start: number): boolean {
    const base = this.consumed - start;
    let i = start;
    for (; i < bytes.length; i++) {
      const byte = bytes[i];
      if (this.pendingCr) {
        this.pendingCr = false;
        const isLf = byte === BYTE_LF;
        if (!this.commitRow(base + i + (isLf ? 1 : 0))) break;
        if (isLf) continue;
      }
      if (this.quoteState === 'after-quote-in-quoted') {
        if (byte === BYTE_QUOTE) {
          this.quoteState = 'inside';
          this.rowHasContent = true;
          this.fieldStarted = true;
          if (this.capturing) this.fieldBytes.push(byte);
          continue;
        }
        this.quoteState = 'after-closing-quote';
      }
      if (this.quoteState === 'inside') {
        if (byte === BYTE_QUOTE) {
          this.quoteState = 'after-quote-in-quoted';
          continue;
        }
        const closingQuote = bytes.indexOf(BYTE_QUOTE, i + 1);
        const end = closingQuote < 0 ? bytes.length : closingQuote;
        this.appendBytes(bytes, i, end);
        i = end - 1;
        continue;
      } else if (byte === this.delimiterByte) {
        this.endField();
        this.fieldStarted = false;
        this.quoteState = 'outside';
        continue;
      } else if (byte === BYTE_LF) {
        if (!this.commitRow(base + i + 1)) break;
        continue;
      } else if (byte === BYTE_CR) {
        this.pendingCr = true;
        continue;
      } else if (this.quoteState === 'after-closing-quote') {
        this.errorMessage = 'Unexpected text after closing quote.';
        break;
      } else if (byte === BYTE_QUOTE) {
        if (this.fieldStarted) {
          this.errorMessage = 'Unexpected quote in an unquoted field.';
          break;
        }
        this.quoteState = 'inside';
        continue;
      }
      let end = i + 1;
      while (end < bytes.length) {
        const next = bytes[end];
        if (
          next === this.delimiterByte ||
          next === BYTE_QUOTE ||
          next === BYTE_CR ||
          next === BYTE_LF
        )
          break;
        end++;
      }
      this.appendBytes(bytes, i, end);
      i = end - 1;
    }
    this.consumed = base + Math.min(i + 1, bytes.length);
    return i === bytes.length;
  }
}

export class TabularByteIndexer extends TabularByteScanner {
  private rowColumns = 1;
  private totalNonEmptyRows = 0;
  private maxColumns = 0;
  readonly index: SparseRowCheckpointIndex;

  constructor(
    delimiter: StreamTabularDelimiter,
    options?: { initialStride?: number; maxCheckpoints?: number }
  ) {
    super(delimiter);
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
    return this.consumed;
  }

  get error(): string | null {
    return this.errorMessage;
  }

  push(chunk: Uint8Array): ScanStepResult {
    if (!this.errorMessage) this.scan(chunk);
    return this.errorMessage ? { ok: false, error: this.errorMessage } : { ok: true };
  }

  finish(): ScanStepResult {
    if (!this.errorMessage) this.finishScan();
    return this.errorMessage ? { ok: false, error: this.errorMessage } : { ok: true };
  }

  protected endField(): void {
    this.rowColumns++;
  }

  protected endRow(hasContent: boolean, start: number): boolean {
    if (hasContent) {
      this.index.recordRow(this.totalNonEmptyRows++, start);
      this.maxColumns = Math.max(this.maxColumns, this.rowColumns);
    }
    this.rowColumns = 1;
    return true;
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

export class TabularRowDecoder extends TabularByteScanner {
  private remainingSkip: number;
  private readonly maxRows: number;
  private readonly decoder = new TextDecoder('utf-8');
  private currentRow: string[] = [];
  private readonly rows: string[][] = [];

  constructor(options: RowDecodeOptions) {
    super(options.delimiter, options.stripLeadingBom === true);
    this.remainingSkip = Math.max(0, options.skipRows);
    this.maxRows = Math.max(0, options.maxRows);
    this.capturing = this.remainingSkip === 0 && this.maxRows > 0;
  }

  get isDone(): boolean {
    return this.rows.length >= this.maxRows;
  }

  push(chunk: Uint8Array): RowDecodeResult {
    if (!this.errorMessage && !this.isDone) this.scan(chunk);
    return this.result(this.isDone);
  }

  finish(ignoreTrailingIncompleteRow = false): RowDecodeResult {
    if (!this.errorMessage && !this.isDone) this.finishScan(ignoreTrailingIncompleteRow);
    return this.result(true);
  }

  private result(done: boolean): RowDecodeResult {
    return this.errorMessage
      ? { ok: false, error: this.errorMessage }
      : { ok: true, rows: this.rows, done, bytesConsumed: this.consumed };
  }

  protected endField(): void {
    if (!this.capturing) return;
    this.currentRow.push(
      this.fieldBytes.length === 0 ? '' : this.decoder.decode(Uint8Array.from(this.fieldBytes))
    );
    this.fieldBytes.length = 0;
  }

  protected endRow(hasContent: boolean): boolean {
    if (hasContent && this.capturing) {
      this.endField();
      this.rows.push(this.currentRow);
      this.currentRow = [];
    } else if (hasContent) {
      this.remainingSkip--;
    } else {
      this.currentRow.length = 0;
      this.fieldBytes.length = 0;
    }
    this.capturing = this.remainingSkip <= 0 && this.rows.length < this.maxRows;
    return !this.isDone;
  }
}

export class TabularStreamSearcher extends TabularByteScanner {
  private readonly queryLower: string;
  private readonly asciiQueryBytes: Uint8Array | null;
  private readonly skipFirstRow: boolean;
  private readonly decoder = new TextDecoder('utf-8');
  private currentRowIndex = 0;
  private matchedInRow = false;
  private readonly onMatch: (sourceRow: number) => boolean;

  constructor(options: {
    delimiter: StreamTabularDelimiter;
    query: string;
    skipFirstRow: boolean;
    onMatch: (sourceRow: number) => boolean;
  }) {
    super(options.delimiter);
    this.capturing = true;
    this.queryLower = options.query.trim().toLowerCase();
    this.skipFirstRow = options.skipFirstRow;
    this.onMatch = options.onMatch;
    this.asciiQueryBytes = toPureAsciiLowerBytes(this.queryLower);
  }

  push(chunk: Uint8Array): ScanStepResult & { continueScanning?: boolean } {
    const more = !this.errorMessage && (!this.queryLower || this.scan(chunk));
    return this.errorMessage
      ? { ok: false, error: this.errorMessage }
      : { ok: true, continueScanning: more };
  }

  finish(): ScanStepResult {
    if (!this.errorMessage) this.finishScan();
    return this.errorMessage ? { ok: false, error: this.errorMessage } : { ok: true };
  }

  protected endField(): void {
    if (this.matchedInRow || this.fieldBytes.length === 0) {
      this.fieldBytes.length = 0;
      return;
    }
    if (this.asciiQueryBytes !== null) {
      if (containsAsciiLower(this.fieldBytes, this.asciiQueryBytes)) {
        this.matchedInRow = true;
        this.capturing = false;
      }
      this.fieldBytes.length = 0;
      return;
    }
    const text = this.decoder.decode(Uint8Array.from(this.fieldBytes));
    this.fieldBytes.length = 0;
    if (text.toLowerCase().includes(this.queryLower)) {
      this.matchedInRow = true;
      this.capturing = false;
    }
  }

  protected endRow(hasContent: boolean): boolean {
    let more = true;
    if (hasContent) {
      const rowIndex = this.currentRowIndex++;
      if (!(this.skipFirstRow && rowIndex === 0)) {
        this.endField();
        if (this.matchedInRow) more = this.onMatch(rowIndex);
      }
    }
    this.fieldBytes.length = 0;
    this.matchedInRow = false;
    this.capturing = true;
    return more;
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

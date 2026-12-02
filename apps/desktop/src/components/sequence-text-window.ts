import { MAX_SEQUENCE_TEXT_RANGE_BYTES } from '../shared/sequence-text-range';

const SOFT_ROW_BYTES = 512;
const LF = 0x0a;
const CR = 0x0d;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface SequenceTextWindow {
  readonly offset: number;
  readonly end: number;
  readonly bytes: Uint8Array;
  readonly rowBoundaries: Uint32Array;
}

export function sequenceTextReadOffset(size: number, position: number): number {
  return Math.min(
    Math.max(0, position - Math.floor(MAX_SEQUENCE_TEXT_RANGE_BYTES / 2)),
    Math.max(0, size - MAX_SEQUENCE_TEXT_RANGE_BYTES)
  );
}

export function readSequenceTextWindow(
  bytes: Uint8Array,
  offset: number,
  size: number
): SequenceTextWindow {
  const end = offset + bytes.byteLength;
  const boundaries = new Uint32Array(bytes.byteLength + 1);
  let count = 0;
  const addBoundary = (position: number) => {
    if (count === 0 || boundaries[count - 1] < position) boundaries[count++] = position;
  };
  if (offset === 0) addBoundary(0);

  let lastLineStart = 0;
  let nextSoftBreak = SOFT_ROW_BYTES - (offset % SOFT_ROW_BYTES);
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (index === nextSoftBreak) {
      nextSoftBreak += SOFT_ROW_BYTES;
      if (index - lastLineStart >= SOFT_ROW_BYTES && byte !== LF && byte !== CR) {
        let boundary = index;
        while (boundary > index - 3 && (bytes[boundary] & 0xc0) === 0x80) boundary--;
        addBoundary(boundary);
      }
    }
    if (
      byte === LF ||
      (byte === CR && bytes[index + 1] !== LF && (index + 1 < bytes.length || end === size))
    ) {
      lastLineStart = index + 1;
      addBoundary(lastLineStart);
    }
  }
  if (end === size) addBoundary(bytes.length);
  if (count < 2) throw new Error('The range did not contain readable text.');
  const rowBoundaries = boundaries.subarray(0, count);
  utf8.decode(bytes.subarray(rowBoundaries[0], rowBoundaries[count - 1]));
  return { offset, end, bytes, rowBoundaries };
}

export function sequenceTextRowOffset(window: SequenceTextWindow, line: number): number {
  return window.offset + window.rowBoundaries[line];
}

export function sequenceTextRowAtOffset(window: SequenceTextWindow, offset: number): number {
  let low = 0;
  let high = window.rowBoundaries.length - 1;
  const relative = offset - window.offset;
  while (high - low > 1) {
    const middle = Math.floor((high + low) / 2);
    if (window.rowBoundaries[middle] > relative) high = middle;
    else low = middle;
  }
  return low;
}

export function sequenceTextRow(window: SequenceTextWindow, line: number): string {
  const start = window.rowBoundaries[line];
  let end = window.rowBoundaries[line + 1];
  if (end > start && window.bytes[end - 1] === LF) end--;
  if (end > start && window.bytes[end - 1] === CR) end--;
  return utf8.decode(window.bytes.subarray(start, end));
}

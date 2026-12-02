// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SEQUENCE_TEXT_RANGE_BYTES,
  type SequenceTextRangeRequest,
  type SequenceTextRangeResult,
} from '../shared/sequence-text-range';
import { SequenceSourceText } from './SequenceSourceText';
import {
  readSequenceTextWindow,
  sequenceTextReadOffset,
  sequenceTextRow,
  sequenceTextRowAtOffset,
  sequenceTextRowOffset,
} from './sequence-text-window';

const { readRange } = vi.hoisted(() => ({ readRange: vi.fn() }));
vi.mock('../platform', () => ({ platform: () => ({ fs: { readSequenceTextRange: readRange } }) }));

const encoder = new TextEncoder();
const VIEWPORT_HEIGHT = 180;
const ROW_HEIGHT = 18;
const RANGE_BYTES = MAX_SEQUENCE_TEXT_RANGE_BYTES;
const REVISION = 'source-revision';
const FILE_PATH = '/ws/reads.fastq';
const ROOT = '/ws';

function encodeRecord(label: string) {
  return encoder.encode(`${label.padEnd(24, '_')}\nACGTACGTACGT\n+\nIIIIIIIIIIII\n`);
}

const RECORD = encodeRecord('@read');
const RECORD_BYTES = RECORD.length;
const RECORD_COUNT = Math.ceil((3 * 1024 ** 3) / RECORD_BYTES);
const FILE_SIZE = RECORD_COUNT * RECORD_BYTES;
const NEAR_EIGHTY_PERCENT = Math.floor(RECORD_COUNT * 0.8);
const markers = new Map([
  [0, '@initial_marker'],
  [NEAR_EIGHTY_PERCENT, '@distant_marker'],
  [RECORD_COUNT - 1, '@final_marker'],
]);
const label = (record: number) => markers.get(record)!.padEnd(24, '_');

function readFixture({ offset, length }: Pick<SequenceTextRangeRequest, 'offset' | 'length'>) {
  const bytes = new Uint8Array(length);
  for (let written = 0; written < length; ) {
    const position = offset + written;
    const record = Math.floor(position / RECORD_BYTES);
    const relativeOffset = position % RECORD_BYTES;
    const contents = markers.has(record) ? encodeRecord(label(record)) : RECORD;
    const count = Math.min(length - written, RECORD_BYTES - relativeOffset);
    bytes.set(contents.subarray(relativeOffset, relativeOffset + count), written);
    written += count;
  }
  return { bytes, revision: REVISION };
}

function renderViewer() {
  const onAnchorChange = vi.fn();
  const onReadable = vi.fn();
  return {
    ...render(
      <SequenceSourceText
        filePath={FILE_PATH}
        workspaceRoot={ROOT}
        size={FILE_SIZE}
        onAnchorChange={onAnchorChange}
        onReadable={onReadable}
      />
    ),
    viewport: screen.getByRole('region', { name: 'Sequence text' }),
    slider: screen.getByRole('slider', { name: 'File position' }),
    onAnchorChange,
    onReadable,
  };
}

function assertBoundedReads() {
  expect(readRange.mock.calls.length).toBeGreaterThan(0);
  for (const [{ offset, length, expectedSize }] of readRange.mock.calls) {
    expect(expectedSize).toBe(FILE_SIZE);
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(length).toBeLessThanOrEqual(RANGE_BYTES);
    expect(offset + length).toBeLessThanOrEqual(FILE_SIZE);
  }
}

describe('SequenceSourceText', () => {
  beforeEach(() => {
    readRange.mockReset().mockImplementation(async (input) => readFixture(input));
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(VIEWPORT_HEIGHT);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('seeks beyond 2 GiB and reaches the final record and the start using End and Home', async () => {
    const { viewport, slider, onAnchorChange, onReadable } = renderViewer();
    expect(await screen.findByText(label(0))).toBeInTheDocument();
    expect(onReadable).toHaveBeenCalledExactlyOnceWith(true);

    const distantOffset = NEAR_EIGHTY_PERCENT * RECORD_BYTES;
    expect(distantOffset).toBeGreaterThan(2 * 1024 ** 3);
    fireEvent.change(slider, { target: { value: String(distantOffset) } });

    expect(await screen.findByText(label(NEAR_EIGHTY_PERCENT))).toBeInTheDocument();
    expect(viewport).toHaveAttribute('data-file-position', String(distantOffset));
    expect(onAnchorChange).toHaveBeenLastCalledWith({ offset: distantOffset, revision: REVISION });
    expect(readRange).toHaveBeenLastCalledWith({
      path: FILE_PATH,
      workspaceRoot: ROOT,
      expectedSize: FILE_SIZE,
      offset: sequenceTextReadOffset(FILE_SIZE, distantOffset),
      length: RANGE_BYTES,
      revision: REVISION,
    });
    expect(screen.queryByText(label(0))).not.toBeInTheDocument();

    fireEvent.keyDown(viewport, { key: 'End' });
    expect(await screen.findByText(label(RECORD_COUNT - 1))).toBeInTheDocument();
    expect(viewport).toHaveAttribute('data-window-end', String(FILE_SIZE));
    expect(slider).toHaveValue(String(FILE_SIZE));
    expect(onAnchorChange.mock.lastCall?.[0].offset).toBeGreaterThan(FILE_SIZE - 1024);
    expect(viewport.querySelectorAll('[data-row-offset]')).toHaveLength(18);

    fireEvent.keyDown(viewport, { key: 'Home' });
    expect(await screen.findByText(label(0))).toBeInTheDocument();
    expect(viewport).toHaveAttribute('data-file-position', '0');
    expect(onAnchorChange).toHaveBeenLastCalledWith({ offset: 0, revision: REVISION });
    assertBoundedReads();
  });

  it('preserves the visible byte and partial row across forward and backward window shifts', async () => {
    const { viewport, onAnchorChange } = renderViewer();
    await screen.findByText(label(0));

    const head = readSequenceTextWindow(
      readFixture({ offset: 0, length: RANGE_BYTES }).bytes,
      0,
      FILE_SIZE
    );
    const headRow = sequenceTextRowAtOffset(head, 111 * 1024);
    const forwardOffset = sequenceTextRowOffset(head, headRow);
    fireEvent.scroll(viewport, { target: { scrollTop: headRow * ROW_HEIGHT + 5 } });

    const overlapStart = RANGE_BYTES / 2;
    await waitFor(() =>
      expect(viewport).toHaveAttribute('data-window-start', String(overlapStart))
    );
    expect(viewport).toHaveAttribute('data-file-position', String(forwardOffset));
    expect(viewport.scrollTop % ROW_HEIGHT).toBe(5);
    expect(onAnchorChange).toHaveBeenLastCalledWith({ offset: forwardOffset, revision: REVISION });

    const overlap = readSequenceTextWindow(
      readFixture({ offset: overlapStart, length: RANGE_BYTES }).bytes,
      overlapStart,
      FILE_SIZE
    );
    const overlapRow = sequenceTextRowAtOffset(overlap, 72 * 1024);
    const backwardOffset = sequenceTextRowOffset(overlap, overlapRow);
    fireEvent.scroll(viewport, { target: { scrollTop: overlapRow * ROW_HEIGHT + 5 } });

    expect(viewport).toHaveAttribute('data-window-start', '0');
    expect(viewport).toHaveAttribute('data-file-position', String(backwardOffset));
    expect(viewport.scrollTop % ROW_HEIGHT).toBe(5);
    expect(onAnchorChange).toHaveBeenLastCalledWith({ offset: backwardOffset, revision: REVISION });
    expect(readRange).toHaveBeenCalledTimes(2);
    assertBoundedReads();
  });

  it('keeps a single pending range, replaces queued seeks, and drops work on close', async () => {
    const requests: Array<{
      input: SequenceTextRangeRequest;
      resolve: (result: SequenceTextRangeResult) => void;
    }> = [];
    readRange.mockImplementation((input: SequenceTextRangeRequest) => {
      if (input.offset === 0) return Promise.resolve(readFixture(input));
      return new Promise<SequenceTextRangeResult>((resolve) => requests.push({ input, resolve }));
    });
    const { slider, onAnchorChange, unmount } = renderViewer();
    await screen.findByText(label(0));

    const firstSeek = 702_000_000;
    const latestSeek = 2_878_000_000;
    for (const position of [firstSeek, 2_622_000_000, latestSeek]) {
      fireEvent.change(slider, { target: { value: String(position) } });
    }
    expect(requests).toHaveLength(1);
    expect(requests[0].input.offset).toBe(sequenceTextReadOffset(FILE_SIZE, firstSeek));
    await act(async () => requests[0].resolve(readFixture(requests[0].input)));

    expect(requests).toHaveLength(2);
    expect(requests[1].input.offset).toBe(sequenceTextReadOffset(FILE_SIZE, latestSeek));
    expect(requests[1].input.revision).toBe(REVISION);
    expect(onAnchorChange).toHaveBeenCalledExactlyOnceWith({ offset: 0, revision: REVISION });

    fireEvent.change(slider, { target: { value: '1900000000' } });
    unmount();
    await act(async () => requests[1].resolve(readFixture(requests[1].input)));

    expect(requests).toHaveLength(2);
    expect(onAnchorChange).toHaveBeenCalledTimes(1);
    assertBoundedReads();
  });

  it('stops showing text when the source revision changes', async () => {
    readRange.mockImplementationOnce(async (input) => readFixture(input));
    readRange.mockImplementation(async (input) => ({
      ...readFixture(input),
      revision: 'replacement',
    }));
    const { slider, onReadable } = renderViewer();
    await screen.findByText(label(0));
    fireEvent.change(slider, { target: { value: '2700000000' } });

    expect(await screen.findByRole('alert')).toHaveTextContent(/file changed/i);
    expect(onReadable).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText(label(0))).not.toBeInTheDocument();
    expect(slider).toBeDisabled();
    expect(readRange).toHaveBeenCalledTimes(2);
  });

  it('refuses gzip bytes under a plain text suffix', async () => {
    readRange.mockImplementation(async (input) => {
      const result = readFixture(input);
      result.bytes.set([0x1f, 0x8b]);
      return result;
    });
    const { onReadable, onAnchorChange } = renderViewer();
    expect(await screen.findByRole('alert')).toHaveTextContent(/format/i);
    expect(onReadable).toHaveBeenCalledExactlyOnceWith(false);
    expect(onAnchorChange).not.toHaveBeenCalled();
  });

  it('keeps CRLF and a UTF-8 code point intact across overlapping reads of a long line', () => {
    const text = `header\r\n${'A'.repeat(1015)}β${'C'.repeat(1600)}\r\nlast record`;
    const bytes = encoder.encode(text);
    const first = readSequenceTextWindow(bytes.subarray(0, 1800), 0, bytes.length);
    const second = readSequenceTextWindow(bytes.subarray(300), 300, bytes.length);
    const rows = (window: typeof first) =>
      Array.from({ length: window.rowBoundaries.length - 1 }, (_, index) => {
        const offset = sequenceTextRowOffset(window, index);
        return { offset, text: sequenceTextRow(window, index) };
      });

    expect(rows(first).find((row) => row.text.includes('β'))?.text).toBe(`β${'C'.repeat(511)}`);
    expect(rows(second)[0]).toEqual(
      rows(first).find((row) => row.offset === rows(second)[0].offset)
    );
    expect(rows(second).at(-1)?.text).toBe('last record');
    expect(
      rows(second)
        .map((row) => row.text)
        .join('')
    ).not.toMatch(/[\r\n\uFFFD]/u);
  });
});

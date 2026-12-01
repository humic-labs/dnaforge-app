import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type UIEvent,
} from 'react';
import { toUserMessage, userMessage, type UserMessage } from '@waypoint/user-messages';
import { platform } from '../platform';
import { documentReadReason } from '../shared/document-read-failure';
import { MAX_SEQUENCE_TEXT_RANGE_BYTES } from '../shared/sequence-text-range';
import { TAB_PORTAL_HOST_ATTACHED_EVENT } from '../shared/tab-portal-contract';
import { isBinaryContent } from '../utils/fileTypes';
import {
  readSequenceTextWindow,
  sequenceTextReadOffset,
  sequenceTextRow,
  sequenceTextRowAtOffset,
  sequenceTextRowOffset,
  type SequenceTextWindow,
} from './sequence-text-window';

const ROW_HEIGHT = 18;
const OVERSCAN_ROWS = 8;
const WINDOW_STRIDE = MAX_SEQUENCE_TEXT_RANGE_BYTES / 2;
const EDGE_BYTES = WINDOW_STRIDE / 2;

interface SourceTextProps {
  filePath: string;
  workspaceRoot: string;
  size: number;
  active?: boolean;
  onAnchorChange?(anchor: { offset: number; revision: string }): void;
  onReadable?(readable: boolean): void;
}

interface View {
  window: SequenceTextWindow;
  top: number;
}
type Direction = -1 | 1;
type Navigation =
  | { kind: 'seek'; position: number }
  | {
      kind: 'extend';
      offset: number;
      direction: Direction;
      previousWindow: SequenceTextWindow;
    };
type QueuedRead = { id: number; navigation: Navigation };

interface Reader {
  mounted: boolean;
  active: boolean;
  failed: boolean;
  reading: QueuedRead | null;
  next: QueuedRead | null;
  requestId: number;
  revision?: string;
  view: View | null;
  adjacent: SequenceTextWindow | null;
  direction: Direction | null;
}

function windowHeight(window: SequenceTextWindow): number {
  return (window.rowBoundaries.length - 1) * ROW_HEIGHT;
}

function covers(window: SequenceTextWindow, offset: number): boolean {
  return (
    offset >= sequenceTextRowOffset(window, 0) &&
    offset < sequenceTextRowOffset(window, window.rowBoundaries.length - 1)
  );
}

function firstVisibleOffset(view: View): number {
  return sequenceTextRowOffset(view.window, Math.floor(view.top / ROW_HEIGHT));
}

function textPositionLabel(offset: number, size: number): string {
  return `Byte ${offset.toLocaleString()} of ${size.toLocaleString()} · ~${((offset / size) * 100).toFixed(1)}%`;
}

export function SequenceSourceText(props: SourceTextProps) {
  return (
    <SourceTextReader
      key={JSON.stringify([props.filePath, props.workspaceRoot, props.size])}
      {...props}
    />
  );
}

function SourceTextReader({
  filePath,
  workspaceRoot,
  size,
  active = true,
  onAnchorChange,
  onReadable,
}: SourceTextProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const heightRef = useRef(ROW_HEIGHT);
  const [height, setHeight] = useState(ROW_HEIGHT);
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<UserMessage | null>(null);
  const [seekPosition, setSeekPosition] = useState<number | null>(null);
  const [reader] = useState<Reader>(() => ({
    mounted: false,
    active: false,
    failed: false,
    reading: null,
    next: null,
    requestId: 0,
    view: null,
    adjacent: null,
    direction: null,
  }));

  const updateView = useCallback(
    (window: SequenceTextWindow, top: number) => {
      const bounded = Math.max(0, Math.min(top, windowHeight(window) - heightRef.current));
      if (reader.view?.window === window && reader.view.top === bounded) return;
      const next = { window, top: bounded };
      reader.view = next;
      setView(next);
    },
    [reader]
  );

  const extend = useCallback(
    (candidate: SequenceTextWindow, direction: Direction): boolean => {
      const current = reader.view;
      if (
        !current ||
        (direction === 1
          ? candidate.end <= current.window.end
          : candidate.offset >= current.window.offset)
      )
        return false;
      const anchor = firstVisibleOffset(current);
      if (!covers(candidate, anchor)) return false;
      const row = sequenceTextRowAtOffset(candidate, anchor);
      if (sequenceTextRowOffset(candidate, row) !== anchor) return false;
      const top = row * ROW_HEIGHT + (current.top % ROW_HEIGHT);
      if (top > Math.max(0, windowHeight(candidate) - heightRef.current)) return false;
      reader.adjacent = current.window;
      updateView(candidate, top);
      return true;
    },
    [reader, updateView]
  );

  const finishSeek = useCallback(
    (window: SequenceTextWindow, position: number) => {
      const top =
        position === size
          ? windowHeight(window)
          : sequenceTextRowAtOffset(window, position) * ROW_HEIGHT;
      updateView(window, top);
      setSeekPosition(null);
    },
    [size, updateView]
  );

  const readQueuedRanges = useCallback(async () => {
    if (reader.reading) return;
    while (reader.mounted && reader.active && !reader.failed && reader.next) {
      const request = reader.next;
      reader.next = null;
      reader.reading = request;
      const { navigation } = request;
      const offset =
        navigation.kind === 'seek'
          ? sequenceTextReadOffset(size, navigation.position)
          : navigation.offset;
      const length = Math.min(size - offset, MAX_SEQUENCE_TEXT_RANGE_BYTES);
      try {
        const fs = platform().fs;
        if (!fs.readSequenceTextRange) throw new Error(documentReadReason('runtime'));
        const { bytes, revision } = await fs.readSequenceTextRange({
          path: filePath,
          workspaceRoot,
          expectedSize: size,
          offset,
          length,
          ...(reader.revision === undefined ? {} : { revision: reader.revision }),
        });
        if (!reader.mounted) return;
        if (
          !revision ||
          bytes.byteLength !== length ||
          (reader.revision && revision !== reader.revision)
        )
          throw new Error(documentReadReason('changed'));
        if (offset === 0 && !reader.revision) {
          const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
          if (isGzip || isBinaryContent(bytes))
            throw new Error(documentReadReason('unsupported-format'));
        }
        reader.revision = revision;
        if (request.id !== reader.requestId) continue;

        const window = readSequenceTextWindow(bytes, offset, size);
        if (navigation.kind === 'seek') {
          finishSeek(window, navigation.position);
        } else if (reader.view?.window === navigation.previousWindow) {
          if (reader.direction !== navigation.direction || !extend(window, navigation.direction))
            reader.adjacent = window;
        }
      } catch (error) {
        if (!reader.mounted) return;
        reader.failed = true;
        reader.next = null;
        reader.view = null;
        reader.adjacent = null;
        setView(null);
        setSeekPosition(null);
        setError(toUserMessage(error, 'document.openFailed'));
      } finally {
        reader.reading = null;
      }
    }
  }, [extend, filePath, finishSeek, reader, size, workspaceRoot]);

  const queueRead = useCallback(
    (navigation: Navigation) => {
      reader.next = { id: ++reader.requestId, navigation };
      void readQueuedRanges();
    },
    [reader, readQueuedRanges]
  );

  useLayoutEffect(() => {
    reader.mounted = true;
    return () => {
      reader.mounted = false;
      reader.next = null;
      reader.adjacent = null;
    };
  }, [reader]);

  useLayoutEffect(() => {
    reader.active = active;
    if (!active || reader.failed) return;
    if (!reader.view && !reader.next && !reader.reading) queueRead({ kind: 'seek', position: 0 });
    else void readQueuedRanges();
  }, [active, queueRead, reader, readQueuedRanges]);

  const syncViewport = useCallback(() => {
    const element = viewportRef.current;
    if (!element?.clientHeight) return;
    heightRef.current = element.clientHeight;
    setHeight(element.clientHeight);
    const current = reader.view;
    if (!current) return;
    element.scrollTop = current.top;
    updateView(current.window, element.scrollTop);
  }, [reader, updateView]);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const host = element.closest('[id^="tab-content-"]');
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncViewport);
    observer?.observe(element);
    host?.addEventListener(TAB_PORTAL_HOST_ATTACHED_EVENT, syncViewport);
    return () => {
      observer?.disconnect();
      host?.removeEventListener(TAB_PORTAL_HOST_ATTACHED_EVENT, syncViewport);
    };
  }, [syncViewport]);

  const window = view?.window;
  useLayoutEffect(() => {
    if (active) syncViewport();
  }, [active, window, syncViewport]);

  const offset = view ? firstVisibleOffset(view) : undefined;
  const revision = reader.revision;
  useLayoutEffect(() => {
    const current = reader.view;
    if (active && current && revision)
      onAnchorChange?.({ offset: firstVisibleOffset(current), revision });
  }, [active, offset, onAnchorChange, reader, revision]);

  const readable = view !== null;
  useEffect(() => {
    if (active && (readable || error)) onReadable?.(readable);
  }, [active, error, onReadable, readable]);

  const seek = (position: number) => {
    if (!reader.active || reader.failed) return;
    const current = reader.view?.window;
    if (
      current &&
      (position === size
        ? current.end === size
        : covers(current, position) &&
          (current.end === size || current.end - position > EDGE_BYTES))
    ) {
      reader.next = null;
      reader.requestId++;
      finishSeek(current, position);
      if (viewportRef.current && reader.view) viewportRef.current.scrollTop = reader.view.top;
      return;
    }
    reader.adjacent = null;
    setSeekPosition(position);
    queueRead({ kind: 'seek', position });
  };

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const current = reader.view;
    if (!reader.active || !current || current.window !== window || !element.clientHeight) return;
    const { top, window: currentWindow } = current;
    const nextTop = Math.max(0, element.scrollTop);
    if (top === nextTop) return;
    const direction = nextTop > top ? 1 : -1;
    reader.direction = direction;
    updateView(currentWindow, nextTop);
    if (
      reader.next?.navigation.kind === 'seek' ||
      (reader.reading?.navigation.kind === 'seek' && reader.reading.id === reader.requestId)
    )
      return;
    const anchor = firstVisibleOffset(reader.view ?? current);
    const margin = Math.max(element.clientHeight * 2, ROW_HEIGHT * 8);
    const nearEdge =
      direction === 1
        ? currentWindow.end < size &&
          (windowHeight(currentWindow) - nextTop - element.clientHeight < margin ||
            currentWindow.end - anchor < EDGE_BYTES)
        : currentWindow.offset > 0 &&
          (nextTop < margin || anchor - currentWindow.offset < EDGE_BYTES);
    if (!nearEdge) return;
    if (reader.adjacent && extend(reader.adjacent, direction)) return;

    const nextOffset = Math.max(
      0,
      Math.min(
        size - MAX_SEQUENCE_TEXT_RANGE_BYTES,
        currentWindow.offset + direction * WINDOW_STRIDE
      )
    );
    const alreadyRequested = (read: QueuedRead | null) =>
      read?.id === reader.requestId &&
      read.navigation.kind === 'extend' &&
      read.navigation.offset === nextOffset;
    if (
      reader.adjacent?.offset === nextOffset ||
      alreadyRequested(reader.next) ||
      alreadyRequested(reader.reading)
    )
      return;
    reader.adjacent = null;
    queueRead({ kind: 'extend', offset: nextOffset, direction, previousWindow: currentWindow });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const isHome = event.key === 'Home' || (event.metaKey && event.key === 'ArrowUp');
    const isEnd = event.key === 'End' || (event.metaKey && event.key === 'ArrowDown');
    if (!isHome && !isEnd) return;
    event.preventDefault();
    event.stopPropagation();
    seek(isEnd ? size : 0);
  };

  const top = view?.top ?? 0;
  const start = Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN_ROWS);
  const end = Math.min(
    (window?.rowBoundaries.length ?? 1) - 1,
    Math.ceil((top + height) / ROW_HEIGHT) + OVERSCAN_ROWS
  );
  const rows = useMemo(() => {
    if (!window) return [];
    return Array.from({ length: end - start }, (_, index) => ({
      offset: sequenceTextRowOffset(window, start + index),
      text: sequenceTextRow(window, start + index),
    }));
  }, [end, start, window]);

  const atEnd = window?.end === size && top + height >= windowHeight(window) - 1;
  const position = seekPosition ?? (atEnd ? size : (offset ?? 0));

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg-inset">
      <div
        ref={viewportRef}
        role="region"
        aria-label="Sequence text"
        tabIndex={0}
        data-testid="sequence-text-viewport"
        data-file-position={offset}
        data-window-start={window?.offset}
        data-window-end={window?.end}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-auto overscroll-contain [overflow-anchor:none] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/45"
      >
        {window ? (
          <div className="relative" style={{ height: windowHeight(window) }}>
            <div
              className="absolute left-0 min-w-full w-max px-3 whitespace-pre font-mono text-xs text-fg select-text"
              style={{ top: start * ROW_HEIGHT, lineHeight: `${ROW_HEIGHT}px` }}
            >
              {rows.map((row) => (
                <div key={row.offset} data-row-offset={row.offset} style={{ height: ROW_HEIGHT }}>
                  {row.text}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div role={error ? 'alert' : 'status'} className="m-4 text-sm text-fg-muted">
            {error ?? userMessage('tracks.statusLoading')}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 border-t border-border bg-bg-subtle px-3 py-1 text-xs text-fg-muted">
        <label className="flex min-w-40 flex-1 items-center gap-2">
          <span className="shrink-0">File position</span>
          <input
            type="range"
            min={0}
            max={size}
            step={1}
            value={position}
            disabled={!window}
            aria-valuetext={textPositionLabel(position, size)}
            onChange={(event) => seek(event.currentTarget.valueAsNumber)}
            className="h-4 min-w-0 flex-1 cursor-pointer accent-accent"
          />
        </label>
        <div className="grid shrink-0 whitespace-nowrap tabular-nums">
          <span aria-hidden className="invisible col-start-1 row-start-1">
            {textPositionLabel(size, size)}
          </span>
          {offset !== undefined && (
            <span className="col-start-1 row-start-1">{textPositionLabel(offset, size)}</span>
          )}
        </div>
      </div>
    </div>
  );
}

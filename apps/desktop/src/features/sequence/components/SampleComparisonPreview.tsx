import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SampleAlignmentPreview } from '../sample-comparison';
import {
  usePresentationListener,
  usePresentationOverlay,
} from '../../../presentation/PresentationSurface';
import type { SequenceDisplayName } from '../../../shared/sequence-presentation';
import type { IndexedGenomeTileNativeMapHandle } from './IndexedGenomeTileNativeMap';
import { buildSharedSequenceAxis, type SharedSequenceAxis } from './shared-sequence-read-model';
import {
  primaryBiologicalSelectionForColumns,
  sampleColumnForSharedColumn,
} from './shared-sequence-read-selection';

const COLUMN_COUNT = 31;

export function SampleComparisonPreview({
  anchor,
  map,
  sharedAxis,
  sequence,
  referenceName,
  sample,
  onDismiss,
}: {
  anchor: HTMLButtonElement;
  map: Pick<IndexedGenomeTileNativeMapHandle, 'getViewCenter' | 'subscribeToPresentedFrames'>;
  sharedAxis: SharedSequenceAxis;
  sequence: string;
  referenceName: SequenceDisplayName;
  sample: SampleAlignmentPreview;
  onDismiss: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const popup = usePresentationOverlay('keyboard');
  const events = usePresentationListener(popup.scope);
  const { setReturnFocus, setReturnFocusPolicy } = popup;
  const axis = useMemo(
    () =>
      buildSharedSequenceAxis(sequence, {
        mode: 'gapped',
        gappedSequence: sample.reference,
        alignedQuery: sample.consensus,
      }),
    [sequence, sample]
  );
  const readStart = useCallback(() => {
    const column = sampleColumnForSharedColumn(sharedAxis, axis, map.getViewCenter() ?? 0);
    return Math.max(0, Math.min(axis.length - COLUMN_COUNT, column - Math.floor(COLUMN_COUNT / 2)));
  }, [axis, map, sharedAxis]);
  const [start, setStart] = useState(readStart);
  useLayoutEffect(() => {
    setReturnFocus(anchor);
    const node = panel.current;
    const boundary = node?.parentElement;
    if (!node || !(boundary instanceof HTMLElement)) return;
    let priorColumn = -1;
    function sync() {
      if (!node || !(boundary instanceof HTMLElement)) return;
      const row = anchor.getBoundingClientRect();
      const box = boundary.getBoundingClientRect();
      if (!anchor.isConnected || !row.height || row.bottom <= box.top || row.top >= box.bottom) {
        setReturnFocusPolicy('preserve');
        onDismiss();
        return;
      }
      const position = Math.max(
        4,
        Math.min(box.height - node.offsetHeight - 4, row.bottom - box.top + 4)
      );
      const top = position + 'px';
      if (node.style.top !== top) node.style.top = top;
      const next = readStart();
      if (next !== priorColumn) {
        priorColumn = next;
        setStart(next);
      }
    }
    sync();
    const unsubscribe = map.subscribeToPresentedFrames(sync);
    const resize = new ResizeObserver(sync);
    resize.observe(boundary);
    resize.observe(node);
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !node.contains(event.target) &&
        !anchor.contains(event.target)
      ) {
        setReturnFocusPolicy('preserve');
        onDismiss();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    events.add(document, 'keydown', escape, true);
    close.current?.focus({ preventScroll: true });
    return () => {
      unsubscribe();
      resize.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      events.remove(document, 'keydown', escape, true);
    };
  }, [anchor, events, map, onDismiss, readStart, setReturnFocus, setReturnFocusPolicy]);

  const end = Math.min(start + COLUMN_COUNT, axis.length);
  const bases = primaryBiologicalSelectionForColumns(axis, { start, end: end - 1 });
  const reference = sample.reference.slice(start, end).toUpperCase();
  const consensus = Array.from(sample.consensus.slice(start, end).toUpperCase(), (base, i) => {
    const covered = sample.coveredColumns.some((s) => s.start <= start + i && start + i < s.end);
    return (
      <span
        key={i}
        className={
          covered && reference[i] !== base ? 'bg-error/10 text-error font-semibold' : undefined
        }
      >
        {covered ? base : ' '}
      </span>
    );
  });
  return (
    <div
      ref={popup.bindRef(panel, 'comparison')}
      role="dialog"
      aria-label={sample.label + ' reference comparison'}
      className="absolute left-1 z-20 w-max max-w-[calc(100%-8px)] overflow-hidden rounded-md border border-border bg-bg px-3 py-2 text-xs text-fg shadow-lg"
    >
      <div className="mb-1.5 flex items-center gap-4">
        <strong className="min-w-0 truncate font-semibold">{sample.label}</strong>
        <span className="ml-auto whitespace-nowrap text-fg-subtle">
          {bases ? bases.start + 1 + '–' + (bases.end + 1) + ' bp' : 'Insertion'}
        </span>
        <button
          ref={close}
          type="button"
          aria-label="Close comparison"
          title="Close comparison (Esc)"
          onClick={onDismiss}
          className="flex h-6 w-6 items-center justify-center rounded text-base leading-none text-fg-subtle hover:bg-surface hover:text-fg"
        >
          ×
        </button>
      </div>
      <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-0.5 overflow-x-auto">
        <span title={referenceName} className="max-w-32 truncate text-fg-subtle">
          {referenceName}
        </span>
        <code className="whitespace-pre font-mono">{reference}</code>
        <span className="text-fg-subtle">Consensus</span>
        <code className="whitespace-pre font-mono">{consensus}</code>
      </div>
    </div>
  );
}

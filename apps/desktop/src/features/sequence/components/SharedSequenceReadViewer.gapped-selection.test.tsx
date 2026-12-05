import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { annotatedSequenceToParsedPlasmid } from '../adapters';
import { SharedSequenceReadViewer } from './SharedSequenceReadViewer';
import type { AnnotatedSequence } from '@waypoint/sequence-utils';

const native = vi.hoisted(() => ({
  range: null as [number, number] | null,
  drag: (_start: number, _end: number) => {},
}));

vi.mock('./IndexedGenomeTileNativeMap', async (importOriginal) => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const renderer = {
    setChromosome() {},
    registerTrack() {},
    setTrackHitHandler() {},
    setTrackInstances() {},
    setTrackData() {},
    setSequencePresentation() {},
    getSequenceRowAt: () => 'forward',
    getSelectableSequenceTrackAt: (y: number) => (y > 70 ? 'read' : null),
    getLaneScreenSnapshot: () => ({ trackScreenBounds: { read: { topPx: 80, bottomPx: 140 } } }),
  };
  const handle = {
    getLinearRenderer: () => renderer,
    requestRender() {},
    setSelectionRow() {},
    setSelectionPreviewRow() {},
    setSelectionTapAction() {},
    hitTestSelectionColumns: () => false,
    setSelection: (start: number | null, end: number | null) => {
      native.range = start === null || end === null ? null : [start, end];
    },
    getSelection: () => native.range,
    clientToCanvasY: (y: number) => y,
  };
  return {
    ...(await importOriginal<typeof import('./IndexedGenomeTileNativeMap')>()),
    IndexedGenomeTileNativeMap: forwardRef(function Map(
      props: { onSelectionChange(start: number, end: number): void },
      ref
    ) {
      useImperativeHandle(ref, () => handle, []);
      native.drag = (start, end) => {
        native.range = [Math.min(start, end), Math.max(start, end)];
        props.onSelectionChange(...native.range);
      };
      return <canvas data-testid="map" />;
    }),
  };
});

const sequence: AnnotatedSequence = {
  id: 'reference',
  name: 'Reference',
  sequence: 'ACT',
  length: 3,
  annotations: [],
  circular: false,
};
const plasmid = annotatedSequenceToParsedPlasmid(sequence);
const alignment = { mode: 'gapped' as const, gappedSequence: 'A---CT--', alignedQuery: 'AA-TCT--' };
const lanes = [
  {
    kind: 'alignment' as const,
    id: 'read',
    label: 'Read',
    alignedReference: alignment.gappedSequence,
    alignedQuery: alignment.alignedQuery,
  },
];
function Viewer({ externalControls = false }: { externalControls?: boolean }) {
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  return (
    <>
      {externalControls && (
        <>
          <button onClick={() => setSelection({ start: 1, end: 1 })}>Select C</button>
          <button onClick={() => setSelection(null)}>Clear range</button>
        </>
      )}
      <SharedSequenceReadViewer
        sequence={sequence}
        plasmid={plasmid}
        alignmentLanes={lanes}
        coordinateSpace={alignment}
        selection={selection}
        onSelectionChange={setSelection}
        onViewportChange={() => {}}
        zoomPercent={100}
      />
    </>
  );
}

beforeEach(() => {
  native.range = null;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('PointerEvent', MouseEvent);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  { row: 'forward', y: 12, start: 0, end: 2, bio: [0, 0] },
  { row: 'forward', y: 12, start: 5, end: 2, bio: [1, 2] },
  { row: 'forward', y: 12, start: 7, end: 6, bio: null },
  { row: 'read', y: 100, start: 1, end: 3, bio: null },
  { row: 'read', y: 100, start: 7, end: 6, bio: null },
])(
  'keeps columns $start to $end on $row after biological selection feedback',
  ({ row, y, start, end, bio }) => {
    const ui = render(<Viewer />);
    const canvas = ui.getByTestId('map');
    const viewer = ui.getByTestId('shared-sequence-read-viewer');
    fireEvent.pointerDown(canvas, { button: 0, clientY: y });
    act(() => native.drag(start, end));
    const expected = [Math.min(start, end), Math.max(start, end)];
    expect(native.range).toEqual(expected);
    expect([viewer.dataset.columnStart, viewer.dataset.columnEnd]).toEqual(expected.map(String));
    expect(viewer.dataset.selectionTarget).toBe(row);
    expect([viewer.dataset.selectionStart, viewer.dataset.selectionEnd]).toEqual(
      bio?.map(String) ?? ['', '']
    );
  }
);

it('copies only the selected read calls and leaves the clipboard unchanged for gap-only ranges', async () => {
  const writeText = vi.fn(async (_value: string) => {});
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const ui = render(<Viewer />);
    const canvas = ui.getByTestId('map');
    fireEvent.pointerDown(canvas, { button: 0, clientY: 100 });
    act(() => native.drag(1, 3));
    expect(ui.queryByRole('button', { name: /copy read bases/i })).toBeNull();
    expect(ui.queryByTestId('sequence-read-inspection')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(canvas, { ctrlKey: true, key: 'c' });
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith('AT');
    act(() => native.drag(6, 7));
    fireEvent.keyDown(canvas, { ctrlKey: true, key: 'c' });
    fireEvent.pointerDown(canvas, { button: 0, clientY: 12 });
    act(() => native.drag(6, 7));
    fireEvent.keyDown(canvas, { ctrlKey: true, key: 'c' });
    expect(writeText).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('releases a gap-only pick after an external selection takes ownership', () => {
  const ui = render(<Viewer externalControls />);
  const viewer = ui.getByTestId('shared-sequence-read-viewer');
  fireEvent.pointerDown(ui.getByTestId('map'), { button: 0, clientY: 100 });
  act(() => native.drag(6, 7));
  expect(viewer.dataset.selectionTarget).toBe('read');
  fireEvent.click(ui.getByRole('button', { name: 'Select C' }));
  expect(native.range).toEqual([4, 4]);
  fireEvent.click(ui.getByRole('button', { name: 'Clear range' }));
  expect(native.range).toBeNull();
  expect(viewer.dataset.selectionTarget).toBeUndefined();
});

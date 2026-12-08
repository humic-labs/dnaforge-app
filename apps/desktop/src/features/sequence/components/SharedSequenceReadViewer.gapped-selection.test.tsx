import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useMemo, useState } from 'react';
import { trackViewFixture } from '../../../shared/track-view-fixture';
import type { SequenceReadView } from '../sequence-track-view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { annotatedSequenceToParsedPlasmid } from '../adapters';
import { SharedSequenceReadViewer } from './SharedSequenceReadViewer';
import type {
  Genome,
  Track,
  LinearSequencePresentation,
  TrackInstanceData,
} from '@waypoint/genome-renderer';
import { alignmentFrame, applyTrackInstanceCommand, bindTrackSource, type TrackStack } from '@waypoint/genome-data';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';
import type { AnnotatedSequence } from '@waypoint/sequence-utils';

const native = vi.hoisted(() => ({
  range: null as [number, number] | null,
  setViewport: vi.fn(),
  tracks: [] as readonly Track[],
  genome: undefined as Genome | undefined,
  data: new Map<string, TrackInstanceData<'alignment-row'>>(),
  presentation: undefined as LinearSequencePresentation | undefined,
  presented: new Set<() => void>(),
  ready: () => {},
  drag: (_start: number, _end: number) => {},
}));

vi.mock('./IndexedGenomeTileNativeMap', async (importOriginal) => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const renderer = {
    setChromosome() {},
    registerTrack() {},
    setTrackHitHandler() {},
    setTrackInstances(tracks: readonly Track[]) { native.tracks = tracks; },
    setTrackData(id: string, data: TrackInstanceData<'alignment-row'>) {
      native.data.set(id, data);
    },
    setSequencePresentation() {},
    getSequenceRowAt: () => 'forward',
    getSelectableSequenceTrackAt: (y: number) => (y > 70 ? 'read' : null),
    getLaneScreenSnapshot: () => ({ trackScreenBounds: { read: { topPx: 80, bottomPx: 140 } } }),
  };
  const handle = {
    setViewport: native.setViewport,
    subscribeToPresentedFrames: (listener: () => void) => {
      native.presented.add(listener);
      return () => native.presented.delete(listener);
    },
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
      props: {
        onSelectionChange(start: number, end: number): void;
        genome: Genome;
        sequencePresentation?: LinearSequencePresentation;
        onRendererGenomeCommit(epoch: number, genome: Genome): void;
      },
      ref
    ) {
      useImperativeHandle(ref, () => handle, []);
      native.genome = props.genome;
      native.presentation = props.sequencePresentation;
      native.ready = () => props.onRendererGenomeCommit(1, props.genome);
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
function Viewer({
  externalControls = false,
  axis = alignment,
  view,
}: {
  externalControls?: boolean;
  axis?: typeof alignment;
  view?: SequenceReadView;
}) {
  const alignmentLanes = useMemo(
    () =>
      lanes.map((lane) => ({
        ...lane,
        alignedReference: axis.gappedSequence,
        alignedQuery: axis.alignedQuery,
      })),
    [axis]
  );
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
        readView={view}
        sequence={sequence}
        plasmid={plasmid}
        alignmentLanes={alignmentLanes}
        coordinateSpace={axis}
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
  native.data.clear();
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

it.each([alignment, { ...alignment, gappedSequence: 'A----CT--', alignedQuery: 'AA--TCT--' }])(
  'restores a saved viewport with its committed coordinate space $gappedSequence',
  (nextAxis) => {
    const view = (id: string, start0: number): SequenceReadView => ({
      referenceId: sequence.id,
      stack: [],
      tabId: 'tab',
      saved: {
        document: { ...trackViewFixture(id), viewport: { start0, end0: start0 + 30 } },
        path: '/project/' + id,
        revision: 'revision',
      },
    });
    const bounds = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 480, 240));
    try {
      const a = view('layout-a', 20);
      const ui = render(<Viewer view={a} />);
      act(() => native.ready());
      expect(native.setViewport).toHaveBeenLastCalledWith(expect.objectContaining({ start: 20 }));
      const canvas = ui.getByTestId('map');
      ui.rerender(<Viewer axis={nextAxis} view={view('layout-b', 150)} />);
      if (nextAxis !== alignment)
        expect(native.setViewport).toHaveBeenLastCalledWith(expect.objectContaining({ start: 20 }));
      expect(ui.getByTestId('map')).toBe(canvas);
      act(() => native.ready());
      expect(native.setViewport).toHaveBeenLastCalledWith(expect.objectContaining({ start: 150 }));
    } finally {
      bounds.mockRestore();
    }
  }
);

it('shows the annotated reference CDS for a saved view and a final CDS for a standalone comparison', () => {
  const bases = 'ATGAAACCCTAA';
  const record: AnnotatedSequence = {
    ...sequence,
    sequence: bases,
    length: bases.length,
    annotations: [{ type: 'CDS', name: 'Reference protein', start: 1, end: 12, direction: 1 }],
  };
  const axis = { mode: 'gapped' as const, gappedSequence: bases, alignedQuery: 'ATGTAACCCTAA' };
  const props = {
    sequence: record,
    plasmid: annotatedSequenceToParsedPlasmid(record),
    coordinateSpace: axis,
    alignmentLanes: [
      {
        kind: 'alignment' as const,
        id: 'one',
        label: 'Specimen',
        alignedReference: bases,
        alignedQuery: axis.alignedQuery,
      },
    ],
    selection: null,
    onSelectionChange: () => {},
    onViewportChange: () => {},
    zoomPercent: 100,
  };
  const readView: SequenceReadView = {
    referenceId: record.id,
    stack: [],
    tabId: 'tab',
    saved: { document: trackViewFixture('saved'), path: '/project/saved', revision: 'one' },
  };
  const ui = render(<SharedSequenceReadViewer {...props} readView={readView} />);
  expect(ui.queryByTestId('cds-comparison-controls')).toBeNull();
  expect(ui.queryByRole('combobox', { name: 'Jump to feature' })).toBeNull();
  expect(native.genome?.features?.some(feature => feature.displayName === 'Reference protein')).toBe(true);
  ui.rerender(<SharedSequenceReadViewer {...props} />);
  expect(ui.getByTestId('cds-comparison-controls').textContent).toContain('Final CDS');
});

it('puts each sample translation on its singleton or consensus track and leaves the reference unchanged', () => {
  const bases = 'ATGAAACCCTAA';
  const record: AnnotatedSequence = {
    ...sequence,
    sequence: bases,
    length: bases.length,
    annotations: [{ type: 'CDS', name: 'Protein', start: 1, end: bases.length, direction: 1 }],
  };
  const projection = buildSharedAlignmentProjection(
    bases,
    [
      { id: 'solo', label: 'Solo', alignedQuery: 'ATGGAACCCTAA' },
      { id: 'forward', label: 'Pair forward', alignedQuery: 'ATGTAACCCTAA' },
      { id: 'reverse', label: 'Pair reverse', alignedQuery: 'ATGTAACCCTAA' },
    ].map((read) => ({
      ...read,
      alignedReference: bases,
      sample: read.id === 'solo' ? { id: 'solo', label: 'Solo' } : { id: 'pair', label: 'Pair' },
    }))
  )!;
  const frame = alignmentFrame(record.id, 'test-axis');
  const stack: TrackStack = projection.lanes.map((lane) => {
    const info = { id: lane.id, label: lane.label, sourceId: lane.id, visible: true };
    return lane.isConsensus
      ? { ...info, kind: 'consensus', binding: bindTrackSource('sample-consensus', frame) }
      : { ...info, kind: 'alignment-row', binding: bindTrackSource('aligned-read', frame) };
  });
  const view: SequenceReadView = {
    referenceId: record.id,
    axisRevision: frame.axisRevision,
    stack,
    tabId: 'tab',
    saved: { document: trackViewFixture('saved'), path: '/project/saved', revision: 'one' },
  };
  const props = {
    sequence: record,
    plasmid: annotatedSequenceToParsedPlasmid(record),
    coordinateSpace: projection.coordinateSpace,
    alignmentLanes: projection.lanes,
    selection: null,
    onSelectionChange: () => {},
    onViewportChange: () => {},
    zoomPercent: 100,
  };
  const ui = render(<SharedSequenceReadViewer {...props} readView={view} />);
  const solo = native.data.get('alignment-query-solo')?.sampleAnnotations;
  const pair = native.data.get('alignment-consensus-pair')?.sampleAnnotations;
  const sourceFeature = native.presentation!.referenceCoding!.genome.features![0];
  expect(solo?.[0].source).toBe(sourceFeature);
  expect(pair?.[0].source).toBe(sourceFeature);
  expect(solo?.[0].geometry).not.toBe(pair?.[0].geometry);
  expect(solo?.[0].codons[1].aa).toBe('E');
  expect(pair?.[0].codons[1]).toMatchObject({ aa: '*', mutation: { prematureStop: true } });
  expect(native.data.get('alignment-query-forward')?.sampleAnnotations).toBeUndefined();
  expect(native.data.get('alignment-query-reverse')?.sampleAnnotations).toBeUndefined();
  expect(native.presentation?.biologicalGenome?.sequence).toBe(bases);
  expect(native.presentation?.codingFeatures).toBeUndefined();

  act(() => native.ready());
  act(() => native.presented.forEach(listener => listener()));
  expect(ui.queryByText('Sample annotations')).toBeNull();
  fireEvent.click(ui.getByTestId('track-gutter-settings-alignment-consensus-pair'));
  expect(ui.getByRole('group', { name: 'Sample annotations' })).toBeTruthy();
  expect(ui.getByText('New stop')).toBeTruthy();
  expect(ui.getByRole('option', { name: 'Protein · CDS' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(ui.getByTestId('track-gutter-settings-alignment-query-forward'));
  expect(ui.queryByRole('group', { name: 'Sample annotations' })).toBeNull();

  const visible = stack.filter(
    (track) => track.kind !== 'consensus' && track.id !== 'alignment-query-reverse'
  );
  native.data.clear();
  ui.rerender(
    <SharedSequenceReadViewer
      {...props}
      readView={{ ...view, stack: visible }}
      alignmentLanes={projection.lanes.filter((lane) =>
        visible.some((track) => track.id === lane.id)
      )}
    />
  );
  expect(native.data.get('alignment-query-forward')).toBeDefined();
  expect(native.data.get('alignment-query-forward')?.sampleAnnotations).toBeUndefined();
  expect(native.data.get('alignment-query-solo')?.sampleAnnotations?.[0].codons[1].aa).toBe('E');
});

it('toggles an entire sample in place while retaining source-bound row data and the alignment axis', () => {
  const record = {
    ...sequence,
    annotations: [{ type: 'CDS', name: 'Protein', start: 1, end: 3, direction: 1 as const }],
  };
  const frame = alignmentFrame(record.id, 'test-axis');
  const groupId = 'sample-instance';
  const read = (id: string, sourceId: string, visible: boolean, owner?: string) => ({
    id, sourceId, visible, groupId: owner, label: sourceId,
    kind: 'alignment-row' as const, binding: bindTrackSource('aligned-read', frame),
  });
  const consensus = {
    id: 'consensus-instance', sourceId: 'sample-source', label: 'Sample', visible: true, groupId,
    kind: 'consensus' as const, binding: bindTrackSource('sample-consensus', frame),
  };
  const stack: TrackStack = [
    { id: groupId, kind: 'group', groupType: 'sample', label: 'Sample', visible: true, consensusTrackId: consensus.id },
    consensus, read('first-instance', 'forward', true, groupId),
    read('second-instance', 'reverse', false, groupId), read('peer-instance', 'peer', true),
  ];
  const alignmentLanes = [
    { ...lanes[0], id: 'alignment-consensus-sample-source', isConsensus: true as const },
    ...['forward', 'reverse', 'peer'].map(id => ({ ...lanes[0], id: 'alignment-query-' + id })),
  ];
  const view: SequenceReadView = {
    referenceId: record.id, axisRevision: frame.axisRevision, stack, tabId: 'tab',
    saved: { document: trackViewFixture('grouped'), path: '/project/grouped', revision: 'one' },
  };
  const props = {
    sequence: record, plasmid: annotatedSequenceToParsedPlasmid(record),
    coordinateSpace: alignment, alignmentLanes, selection: null,
    onSelectionChange: vi.fn(), onViewportChange: vi.fn(), zoomPercent: 100,
  };
  const ui = render(<SharedSequenceReadViewer {...props} readView={view} />);
  const visible = () => native.tracks.filter(t => t.visible).map(t => t.id);
  const expected = [consensus.id, 'first-instance', 'peer-instance'];
  expect(visible()).toEqual(expected);
  expect(native.data.get(consensus.id)?.sampleAnnotations?.[0].source).toBeDefined();
  const retained = new Map(native.data);
  const genome = native.genome;
  const assertRetained = () => {
    expect(native.genome).toBe(genome);
    expect(native.data.size).toBe(4);
    for (const [id, data] of retained) expect(native.data.get(id)).toBe(data);
  };
  const hidden = applyTrackInstanceCommand(stack, { type: 'visibility', id: groupId, visible: false });
  ui.rerender(<SharedSequenceReadViewer {...props} readView={{ ...view, stack: hidden }} />);
  expect(visible()).toEqual([groupId, 'peer-instance']);
  expect(native.tracks[0]).toMatchObject({
    id: groupId, type: 'track-group-header', sizing: { kind: 'fixed', pixels: 28 },
  });
  assertRetained();
  const shown = applyTrackInstanceCommand(hidden, { type: 'visibility', id: groupId, visible: true });
  ui.rerender(<SharedSequenceReadViewer {...props} readView={{ ...view, stack: shown }} />);
  expect(visible()).toEqual(expected);
  assertRetained();
});

import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { alignmentFrame, bindTrackSource, type TrackStack } from '@waypoint/genome-data';
import { trackViewFixture } from '../../shared/track-view-fixture';
import { sha256Hex } from '../../shared/sha256-sync';
import { useAlignmentSignals, type AlignedSignal } from './use-alignment-signals';
import { createBbiSourceSession } from './bbi-source-session';

const worker = vi.hoisted(() => ({ queryQuantitative: vi.fn() }));
vi.mock('./bbi-reader-runtime', () => ({ getBbiReaderWorkerClient: () => worker }));
vi.mock('./bbi-source-session', () => ({
  createBbiSourceSession: vi.fn(() => ({
    execute: (_signal: AbortSignal, query: (ctx: { sourceKey: string }) => Promise<unknown>) =>
      query({ sourceKey: 'signal' }),
    dispose: async () => {},
  })),
}));

function fixture() {
  const base = trackViewFixture();
  const request = {
    contract: 'dnaforge.track-admission-request.v1' as const,
    assemblyId: 'local-1234567890abcdef12345678',
    source: {
      kind: 'http' as const,
      url: 'https://results.example.org/run/signal.bw',
      authRef: 'credential-broker/team-signal-read',
    },
    formatId: 'bigwig',
    scientificKind: 'quantitative' as const,
    label: 'Signal',
    ingress: { kind: 'automation' as const },
  };
  const value = {
    ...base,
    dataTracks: [
      {
        trackId: 'data:signal-v2',
        trackType: 'quantitative',
        label: 'Signal',
        color: 0x2563eb,
        trackPx: 128,
        laneHeightPx: 8,
        maxLanes: 32,
        visible: true,
        source: {
          uri: 'https://results.example.org/run/signal.bw',
          input: { kind: 'url' as const, url: 'https://results.example.org/run/signal.bw' },
          formatId: 'bigwig',
          admissionVersion: 2 as const,
          request,
          admittedAt: '2026-09-21T18:00:00.000Z',
          fingerprint: 'signal-v2-fingerprint',
          readerKind: 'bbi' as const,
          scientificKind: 'quantitative' as const,
          assemblyId: 'local-1234567890abcdef12345678',
          referenceReceipt: {
            assemblyId: 'local-1234567890abcdef12345678',
            referenceSignature: 'reference-signature',
            sourceSignature: 'source-signature',
            contigMap: { pUC19: 'pUC19' },
            checkedContigs: 1,
            status: 'compatible' as const,
            checkedAt: '2026-09-21T18:00:00.000Z',
          },
          provenance: { provider: 'direct-url', label: 'Signal' },
        },
      },
    ],
  };

  return value;
}

it('retains projected bins across unrelated edits and rejects obsolete queries', async () => {
  const doc = fixture(),
    bases = 'ACGT'.repeat(1024);
  const row: AlignedSignal = {
    kind: 'quantitative',
    id: 'row',
    label: 'Signal',
    sourceId: doc.dataTracks[0].trackId,
    visible: true,
    groupId: 'group',
    binding: bindTrackSource(
      'quantitative-signal',
      alignmentFrame(doc.reference.assemblyId, 'revision')
    ),
    projection: { contig: 'pUC19', referenceBasesSha256: sha256Hex(bases) },
  };
  const stack: TrackStack = [
    { kind: 'group', id: 'group', groupType: 'user', label: 'Reads', visible: true },
    row,
  ];
  const axis = {
    length: bases.length,
    biologicalLength: bases.length,
    bioToColumn: vi.fn((n: number) => n),
    columnToBio: (n: number) => n,
  };
  const props = { doc, stack, axis };
  const batch = (value: number) => [{ values: [value], starts: [100], ends: [120] }];
  worker.queryQuantitative.mockResolvedValue(batch(7));
  const view = renderHook(
    ({ doc, stack, axis }: typeof props) =>
      useAlignmentSignals(doc, stack, bases, axis, 'revision', 800),
    { initialProps: props }
  );
  await waitFor(() => expect(view.result.current.data.get('row')?.[0].value).toBe(7));
  const initial = view.result.current.data.get('row');
  const hidden = stack.map((t) => (t.kind === 'group' ? { ...t, visible: false } : t));
  view.rerender({
    ...props,
    doc: structuredClone(doc),
    stack: stack.map((t) => ({ ...t, label: 'Changed' })),
  });
  expect(view.result.current.data.get('row')).toBe(initial);
  view.rerender({ ...props, stack: hidden });
  expect(view.result.current.data.size).toBe(0);
  view.rerender(props);
  expect(view.result.current.data.get('row')).toBe(initial);
  expect(createBbiSourceSession).toHaveBeenCalledTimes(1);
  expect(axis.bioToColumn).toHaveBeenCalledTimes(bases.length);

  let resolve!: (result: ReturnType<typeof batch>) => void;
  worker.queryQuantitative.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const other = structuredClone(doc);
  other.dataTracks[0].source.uri += '?revision=2';
  view.rerender({ ...props, doc: other });
  expect(view.result.current.data.has('row')).toBe(false);
  view.rerender({ ...props, doc: other, stack: hidden });
  await act(async () => resolve(batch(99)));
  expect(view.result.current.data.has('row')).toBe(false);
  worker.queryQuantitative.mockResolvedValue(batch(9));
  view.rerender({ ...props, doc: other });
  await waitFor(() => expect(view.result.current.data.get('row')?.[0].value).toBe(9));
  const newAxis = { ...axis, bioToColumn: vi.fn((n: number) => n) };
  view.rerender({ ...props, doc: other, axis: newAxis });
  expect(view.result.current.data.has('row')).toBe(false);
  await waitFor(() => expect(view.result.current.data.has('row')).toBe(true));
  act(() => view.result.current.setViewport(2048, 3072));
  await waitFor(() => expect(view.result.current.data.get('row')).toEqual([]));
  expect(worker.queryQuantitative).toHaveBeenCalledTimes(5);
  view.unmount();
});

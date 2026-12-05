import { act, renderHook, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { sangerRead } from '../../../test/sanger-read-fixture';
import { useAlignmentTraces } from './use-alignment-traces';
import type { VerificationTrack } from '../../alignment-manager/types';

const read = vi.hoisted(() => vi.fn<(path: string) => Promise<Uint8Array>>());
vi.mock('../../../platform', () => ({ platform: () => ({ fs: { readFile: read } }) }));
vi.mock('../../alignment-manager/public/trace-source', async () => ({
  retainedEvidencePaths: vi.fn(),
  resolveAlignmentQueryPath: (await import('../../alignment-manager/utils/alignment-query-path'))
    .resolveAlignmentQueryPath,
}));

it('projects the current legacy AB1 on a rapid saved-view change and ignores the late read', async () => {
  let finish!: (bytes: Uint8Array) => void;
  const bytes = sangerRead();
  read.mockImplementation((path) =>
    path.includes('slow')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(bytes)
  );
  const tracks = (filename: string, calls: string): VerificationTrack[] => [
    {
      id: 'read',
      queryPath: filename,
      label: filename,
      alignment: { alignedQuery: calls, alignedReference: calls, referenceOffset: 0 },
    } as VerificationTrack,
  ];
  const first = tracks('slow.ab1', 'AC');
  const second = tracks('reverse.ab1', 'GT');
  const hook = renderHook(({ ref, seq, tracks }) => useAlignmentTraces(ref, seq, tracks), {
    initialProps: { ref: '/first/ref.gb', seq: 'AC', tracks: first },
  });
  hook.rerender({ ref: '/second/ref.gb', seq: 'GT', tracks: second });
  await waitFor(() =>
    expect(hook.result.current.rows.get('read')?.sourceBaseIndices).toEqual([1, 0])
  );
  await act(async () => finish(bytes));
  expect(hook.result.current.rows.get('read')?.sequence).toBe('GT');
  expect(read.mock.calls.map((call) => call[0])).toEqual([
    '/first/slow.ab1',
    '/second/reverse.ab1',
  ]);
});

it('shows prepared waveforms on the first render of the destination session', async () => {
  const bytes = sangerRead();
  const secondRead = Promise.withResolvers<Uint8Array>();
  const tracks = (id: string): VerificationTrack[] => [
    {
      id,
      queryPath: id + '.ab1',
      label: id,
      alignment: { alignedQuery: 'AC', alignedReference: 'AC', referenceOffset: 0 },
    } as VerificationTrack,
  ];
  const first = tracks('first');
  const second = tracks('second');
  read.mockReset().mockResolvedValueOnce(bytes).mockReturnValueOnce(secondRead.promise);
  const frames: string[][] = [];
  const view = renderHook(
    ({ tracks }) => {
      const result = useAlignmentTraces('/project/ref.gb', 'AC', tracks);
      frames.push([...result.rows.keys()]);
      return result;
    },
    { initialProps: { tracks: first } }
  );
  await waitFor(() => expect(view.result.current.rows.has('first')).toBe(true));
  const loading = view.result.current.prepare(second);
  view.rerender({ tracks: first });
  expect(view.result.current.rows.has('first')).toBe(true);
  secondRead.resolve(bytes);
  await loading;
  frames.length = 0;
  await act(async () => view.rerender({ tracks: second }));
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.every((frame) => frame.length === 1 && frame[0] === 'second')).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps the same pinned chromatogram visible during relocation and publishes a failed recheck', async () => {
  const moved = Promise.withResolvers<Uint8Array>();
  read.mockReset().mockResolvedValueOnce(sangerRead()).mockReturnValueOnce(moved.promise);
  const tracks = [
    {
      id: 'read',
      queryPath: 'read.ab1',
      label: 'Read',
      alignment: { alignedQuery: 'AC', alignedReference: 'AC', referenceOffset: 0 },
    } as VerificationTrack,
  ];
  const view = renderHook(({ path, owner }) => useAlignmentTraces(path, 'AC', tracks, owner), {
    initialProps: { path: '/old/ref.gb', owner: 'reference@sha' },
  });
  await waitFor(() => expect(view.result.current.rows.has('read')).toBe(true));
  view.rerender({ path: '/moved/ref.gb', owner: 'reference@sha' });
  expect(view.result.current.rows.has('read')).toBe(true);
  expect(read.mock.calls.map((call) => call[0])).toEqual(['/old/read.ab1', '/moved/read.ab1']);
  await act(async () => moved.reject(new Error('The relative evidence file is missing')));
  expect(view.result.current.rows.size).toBe(0);
  expect(view.result.current.missing).toEqual(['Read']);
});

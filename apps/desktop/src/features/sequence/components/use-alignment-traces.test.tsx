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

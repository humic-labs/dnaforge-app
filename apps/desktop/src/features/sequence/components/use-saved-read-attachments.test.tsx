import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSavedReadAttachments } from './use-saved-read-attachments';
import { attachReadToReference, type AttachResult } from '../tracks/attach-read-to-reference';
vi.mock('../tracks/attach-read-to-reference', () => ({ attachReadToReference: vi.fn() }));

it('keeps repeated attachment IDs tied to each reference across rapid same-tab view changes', async () => {
  const pending = new Map<string, (result: AttachResult) => void>();
  vi.mocked(attachReadToReference).mockImplementation(
    (_owner, refPath) => new Promise((resolve) => pending.set(refPath, resolve))
  );
  const files = [{ id: 'same-read', path: 'reads/same.ab1' }];
  const makeRead = (start: number) =>
    ({
      identity: 100,
      reverseComplemented: false,
      wraps: false,
      read: {
        id: 'same-read',
        label: 'read',
        coverageStart: start,
        coverageEnd: start + 1,
        identity: 100,
        laneOptions: {
          baseToColumn: [start],
          trace: {
            channels: { A: [1], C: [0], G: [0], T: [0] },
            peakPositions: [0],
            maxValue: 1,
            baseOrder: 'ACGT',
          },
        },
      },
    }) satisfies AttachResult;
  const hook = renderHook(
    ({ view, reference }) =>
      useSavedReadAttachments('same-tab', view, files, reference, '/project/owner.gb'),
    {
      initialProps: { view: 'first', reference: '/immutable/one.gb' },
    }
  );
  await act(async () => pending.get('/immutable/one.gb')!(makeRead(3)));
  expect(hook.result.current.reads[0].coverageStart).toBe(3);
  hook.rerender({ view: 'second', reference: '/immutable/two.gb' });
  expect(hook.result.current.reads).toHaveLength(0);
  hook.rerender({ view: 'third', reference: '/immutable/three.gb' });
  await act(async () => pending.get('/immutable/three.gb')!(makeRead(103)));
  await act(async () => pending.get('/immutable/two.gb')!(makeRead(53)));
  expect(hook.result.current.reads[0].laneOptions.baseToColumn).toEqual([103]);
  expect(vi.mocked(attachReadToReference).mock.calls.map((args) => args[2])).toEqual(
    Array(3).fill('/project/reads/same.ab1')
  );
});

it('reports missing read files and continues displaying the other recorded attachments', async () => {
  vi.mocked(attachReadToReference)
    .mockRejectedValueOnce(new Error('file gone'))
    .mockResolvedValueOnce({ read: { id: 'intact' } } as AttachResult);
  const files = [
    { id: 'lost', path: '/reads/lost.ab1' },
    { id: 'intact', path: '/reads/intact.ab1' },
  ];
  const hook = renderHook(() => useSavedReadAttachments('tab', 'view', files, '/ref.gb', null));
  await waitFor(() =>
    expect(hook.result.current).toEqual({ missing: ['lost.ab1'], reads: [{ id: 'intact' }] })
  );
});

it('retains loaded traces when a saved presentation edit returns a fresh attachment list', async () => {
  const files = [{ id: 'trace', path: '/reads/trace.ab1' }];
  vi.mocked(attachReadToReference)
    .mockClear()
    .mockResolvedValue({ read: { id: 'trace' } } as AttachResult);
  const hook = renderHook(
    ({ attachments }) => useSavedReadAttachments('tab', 'view', attachments, '/reference.gb', null),
    { initialProps: { attachments: files } }
  );
  await waitFor(() => expect(hook.result.current.reads).toHaveLength(1));
  const loaded = hook.result.current;
  hook.rerender({ attachments: files.map((file) => ({ ...file })) });
  expect(hook.result.current).toBe(loaded);
  expect(attachReadToReference).toHaveBeenCalledTimes(1);
});

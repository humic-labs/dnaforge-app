import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { trackViewFixture } from '../../shared/track-view-fixture';
import type { SavedTrackView } from '../../shared/track-view';
import { queueTrackEdit, usePendingTrackStack } from './pending-track-edits';
import { rawReadStack } from './sequence-track-membership';
import {
  applyUnsavedSequenceTrackCommands,
  editUnsavedSequenceTrack,
} from './unsaved-sequence-tracks';

const stack = rawReadStack('ref', sequenceDisplayName('Reference'), true, []);
const saved: SavedTrackView = { document: trackViewFixture(), path: '/view', revision: 'one' };
const hide = { type: 'visibility', id: 'sanger-direct', visible: false } as const;
const show = { ...hide, visible: true } as const;

it('shows the latest edit immediately while ordered saves use the successive revisions', async () => {
  const hook = renderHook(({ view }) => usePendingTrackStack(view), {
    initialProps: { view: saved },
  });
  let release!: (value: SavedTrackView) => void;
  const committed = { ...saved, revision: 'two' };
  const persist = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<SavedTrackView>((resolve) => {
          release = resolve;
        })
    )
    .mockResolvedValueOnce({ ...saved, revision: 'three' });
  const publish = vi.fn();
  let first!: Promise<SavedTrackView>;
  act(() => {
    first = queueTrackEdit(saved, stack, hide, persist, publish);
  });
  expect(hook.result.current?.[1].visible).toBe(false);
  let second!: Promise<SavedTrackView>;
  act(() => {
    second = queueTrackEdit(saved, stack, show, persist, publish);
  });
  expect(hook.result.current?.[1].visible).toBe(true);
  await Promise.resolve();
  expect(persist).toHaveBeenCalledTimes(1);
  await act(async () => {
    release(committed);
    await Promise.all([first, second]);
  });
  expect(persist.mock.calls.map(([base, next]) => [base.revision, next[1].visible])).toEqual([
    ['one', false],
    ['two', true],
  ]);
  expect(hook.result.current).toBeUndefined();
  expect(publish.mock.calls[1][0]).toBe(committed);
});

it('rolls back unpublished edits together if a preceding write fails', async () => {
  const hook = renderHook(() => usePendingTrackStack(saved));
  const persist = vi.fn().mockRejectedValue(new Error('stale revision'));
  const publish = vi.fn();
  await act(async () => {
    const first = queueTrackEdit(saved, stack, hide, persist, publish);
    const second = queueTrackEdit(saved, stack, show, persist, publish);
    const results = await Promise.allSettled([first, second]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });
  expect(persist).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
  expect(hook.result.current).toBeUndefined();
});

it('replays a group creation before editing that unsaved group', () => {
  const create = {
    type: 'create-group',
    id: 'new',
    label: 'Sample',
    trackIds: ['sanger-direct'],
  } as const;
  editUnsavedSequenceTrack('unsaved', 'ref', stack, { ...create, trackIds: [...create.trackIds] });
  const grouped = applyUnsavedSequenceTrackCommands(stack, 'unsaved', 'ref');
  expect(grouped.find((t) => t.id === 'sanger-direct')?.groupId).toBe('new');
  editUnsavedSequenceTrack('unsaved', 'ref', grouped, {
    type: 'visibility',
    id: 'new',
    visible: false,
  });
  expect(
    applyUnsavedSequenceTrackCommands(stack, 'unsaved', 'ref').find((t) => t.id === 'new')?.visible
  ).toBe(false);
});

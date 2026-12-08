import { create } from 'zustand';
import {
  applyTrackInstanceCommand,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import type { ResolvedSavedTrackView, SavedTrackView } from '../../shared/track-view';

const localEdits = new WeakSet<ResolvedSavedTrackView>();

export function recordCommittedTrackEdit(saved: ResolvedSavedTrackView) {
  localEdits.add(saved);
  return saved;
}

export function isCommittedTrackEdit(saved: ResolvedSavedTrackView) {
  return localEdits.has(saved);
}

interface PendingEdit {
  revisions: Set<string>;
  stack: TrackStack;
  tail: Promise<SavedTrackView>;
}

const usePendingTrackEdits = create(() => new Map<string, PendingEdit>());

export function usePendingTrackStack(saved?: SavedTrackView) {
  return usePendingTrackEdits((state) => {
    const edit = saved && state.get(saved.path);
    return edit && saved && edit.revisions.has(saved.revision) ? edit.stack : undefined;
  });
}

export function queueTrackEdit(
  saved: SavedTrackView,
  stack: TrackStack,
  command: TrackInstanceCommand,
  persist: (base: SavedTrackView, next: TrackStack) => Promise<SavedTrackView>,
  publish: (base: SavedTrackView, committed: SavedTrackView) => void
): Promise<SavedTrackView> {
  const previous = usePendingTrackEdits.getState().get(saved.path);
  if (previous && !previous.revisions.has(saved.revision))
    throw new Error('Another revision of this view is being edited.');
  const next = applyTrackInstanceCommand(previous?.stack ?? stack, command);
  const revisions = previous?.revisions ?? new Set([saved.revision]);
  const write = async (base: SavedTrackView) => {
    const committed = await persist(base, next);
    revisions.add(committed.revision);
    publish(base, committed);
    return committed;
  };
  const pending: PendingEdit = {
    revisions,
    stack: next,
    tail: (previous?.tail ?? Promise.resolve(saved)).then(write),
  };
  usePendingTrackEdits.setState((state) => new Map(state).set(saved.path, pending), true);
  const finish = () => {
    if (usePendingTrackEdits.getState().get(saved.path) === pending) {
      usePendingTrackEdits.setState((state) => {
        const updated = new Map(state);
        updated.delete(saved.path);
        return updated;
      }, true);
    }
  };
  return pending.tail.finally(finish);
}

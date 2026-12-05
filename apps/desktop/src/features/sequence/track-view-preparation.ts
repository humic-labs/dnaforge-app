import type { ResolvedSavedTrackView } from '../../shared/track-view';

type Prepare = (view: ResolvedSavedTrackView, assertCurrent: () => void) => Promise<void>;
const preparations = new Map<string, Prepare>();

export function registerTrackViewPreparation(tabId: string, prepare: Prepare) {
  preparations.set(tabId, prepare);
  return () => {
    if (preparations.get(tabId) === prepare) preparations.delete(tabId);
  };
}

export function prepareTrackView(
  tabId: string,
  view: ResolvedSavedTrackView,
  assertCurrent: () => void
) {
  return preparations.get(tabId)?.(view, assertCurrent);
}

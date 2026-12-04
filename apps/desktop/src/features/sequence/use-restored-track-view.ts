import { useEffect } from 'react';
import { platform } from '../../platform';
import { useToastStore } from '../../stores/toast-store';
import { toUserMessage } from '@waypoint/user-messages';
import { useCanvasStore } from '../canvas/store';
import type { Tab } from '../canvas/types';

export function useRestoredTrackView(tab: Tab | null | undefined, active: boolean) {
  const saved = tab?.trackView;
  const tabId = tab?.id;
  const dirty = tab?.isDirty;
  useEffect(() => {
    if (!active || !saved || !tabId || dirty) return;
    let current = true;
    const ownsSnapshot = () =>
      current &&
      Object.values(useCanvasStore.getState().panels).some((panel) =>
        panel.tabs.some(
          (t) =>
            t.id === tabId &&
            !t.isDirty &&
            t.trackView?.revision === saved.revision &&
            t.trackView.path === saved.path
        )
      );
    void Promise.resolve()
      .then(() => platform().trackViews.read(saved.path))
      .then(async (fresh) => {
        if (!ownsSnapshot() || fresh.revision === saved.revision) return;
        if (fresh.document.id !== saved.document.id || fresh.workspaceRoot !== saved.workspaceRoot)
          throw new Error(
            'Another saved view now occupies this path. The open layout was preserved.'
          );
        const { openSavedTrackView } = await import('./open-track-view');
        if (ownsSnapshot())
          await openSavedTrackView(fresh, { intoTabId: tabId, commitGuard: ownsSnapshot });
      })
      .catch((error) => {
        if (ownsSnapshot())
          useToastStore.getState().addToast(toUserMessage(error, 'tracks.loadFailed'), 'error');
      });
    return () => {
      current = false;
    };
  }, [active, tabId, saved, dirty]);
}

import { usePendingTrackStack } from './pending-track-edits';
import { useCallback } from 'react';
import type { TrackInstanceCommand } from '@waypoint/genome-data';
import { toUserMessage } from '@waypoint/user-messages';
import { useToastStore } from '../../stores/toast-store';
import { useCanvasStore } from '../canvas/store';
import { useTrackGutterLayoutStore } from './components/track-gutter-layout-store';

export function useIndexedTrackPresentation(tabId: string) {
  const tab = useCanvasStore((s) =>
    Object.values(s.panels)
      .flatMap((p) => p.tabs)
      .find((t) => t.id === tabId)
  );
  const legacyVisible = useTrackGutterLayoutStore((s) => s.cytobandVisible);
  const saved = tab?.trackView;
  const stack = usePendingTrackStack(saved) ?? saved?.document.state?.stack;
  const cytoband = stack?.find((t) => t.kind === 'cytoband');
  const edit = useCallback(
    (command: TrackInstanceCommand) => {
      if (!saved || !stack) return;
      void import('./sequence-track-view')
        .then(({ editSequenceTrackView }) => editSequenceTrackView(tabId, saved, stack, command))
        .catch((error) => useToastStore.getState().addToast(toUserMessage(error), 'error'));
    },
    [saved, stack, tabId]
  );
  const setCytobandVisible = useCallback(
    (visible: boolean) => {
      if (stack) {
        if (cytoband) edit({ type: 'visibility', id: cytoband.id, visible });
        return;
      }
      const store = useCanvasStore.getState();
      const panel = Object.values(store.panels).find((p) => p.tabs.some((t) => t.id === tabId));
      if (panel) store.setTabViewState(panel.id, tabId, { indexedCytobandVisible: visible });
      else useTrackGutterLayoutStore.getState().setCytobandVisible(visible);
    },
    [stack, cytoband, edit, tabId]
  );
  return {
    stack,
    edit,
    cytoband,
    setCytobandVisible,
    cytobandVisible: stack
      ? cytoband?.visible
      : (tab?.viewState?.indexedCytobandVisible ?? legacyVisible),
  };
}

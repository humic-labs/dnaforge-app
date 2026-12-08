import { useEffect, useRef, useState } from 'react';
import {
  isResolvedTrackView,
  requireResolvedTrackView,
  validateTrackViewDocument,
  type SavedTrackView,
} from '../../shared/track-view';
import { isCommittedTrackEdit } from './pending-track-edits';
import { platform } from '../../platform';
import { useToastStore } from '../../stores/toast-store';
import { toUserMessage } from '@waypoint/user-messages';
import { useCanvasStore } from '../canvas/store';
import type { Tab } from '../canvas/types';

export function useRestoredTrackView(tab: Tab | null | undefined, active: boolean) {
  const saved = tab?.trackView;
  const tabId = tab?.id;
  const dirty = tab?.isDirty;
  const [checked, setChecked] = useState<{ saved: typeof saved; result: string }>();
  const lastActive = useRef<{ saved: SavedTrackView; tabId: string; dirty: boolean | undefined }>();
  useEffect(() => {
    const previous = lastActive.current;
    lastActive.current = active && saved && tabId ? { saved, tabId, dirty } : undefined;
    if (!active || !saved || !tabId) return;
    if (
      previous?.tabId === tabId &&
      previous.dirty === dirty &&
      previous.saved !== saved &&
      previous.saved.path === saved.path &&
      isResolvedTrackView(saved) &&
      isCommittedTrackEdit(saved)
    )
      return;
    let current = true;
    const ownsSnapshot = () =>
      current &&
      Object.values(useCanvasStore.getState().panels).some((panel) =>
        panel.tabs.some(
          (t) =>
            t.id === tabId &&
            Boolean(t.isDirty) === Boolean(dirty) &&
            t.trackView?.revision === saved.revision &&
            t.trackView.path === saved.path
        )
      );
    void Promise.resolve()
      .then(() => platform().trackViews.read(saved.path))
      .then(async (fresh) => {
        if (!ownsSnapshot()) return;
        requireResolvedTrackView(fresh);
        if (fresh.document.id !== saved.document.id || fresh.workspaceRoot !== saved.workspaceRoot)
          throw new Error(
            'Another saved view now occupies this path. The open layout was preserved.'
          );
        if (
          (dirty || fresh.revision === saved.revision) &&
          saved.resolvedReference &&
          JSON.stringify(saved.resolvedReference) === JSON.stringify(fresh.resolvedReference)
        ) {
          setChecked({ saved, result: 'ready' });
          return;
        }
        const { openSavedTrackView } = await import('./open-track-view');
        if (!ownsSnapshot()) return;
        if (!dirty) {
          await openSavedTrackView(fresh, { intoTabId: tabId, commitGuard: ownsSnapshot });
          return;
        }
        if (
          fresh.revision !== saved.revision &&
          (!saved.document.referenceBinding ||
            JSON.stringify(saved.document.referenceBinding) !==
              JSON.stringify(fresh.document.referenceBinding))
        )
          throw new Error('The saved reference changed. The open edits were preserved.');
        const panel = Object.values(useCanvasStore.getState().panels).find((panel) =>
          panel.tabs.some((t) => t.id === tabId)
        );
        const draft = panel?.tabs.find((t) => t.id === tabId);
        if (!panel || !draft) return;
        const { retainViewStateAcrossAssemblyRefresh } = await import('./openAssembly');
        if (!ownsSnapshot()) return;
        const original = requireResolvedTrackView({
          ...saved,
          document: validateTrackViewDocument(saved.document),
          resolvedReference: fresh.resolvedReference,
        });
        await openSavedTrackView(original, { intoTabId: tabId, commitGuard: ownsSnapshot });
        const store = useCanvasStore.getState();
        const restored = store.panels[panel.id]?.tabs.find((t) => t.id === tabId);
        if (restored?.trackView?.revision !== saved.revision) return;
        store.updateTab(panel.id, tabId, {
          isDirty: true,
          viewState: draft.viewState,
          ...(restored.indexedGenome && {
            indexedGenome: {
              ...restored.indexedGenome,
              ...retainViewStateAcrossAssemblyRefresh(draft.indexedGenome),
            },
          }),
        });
      })
      .catch((error) => {
        if (!ownsSnapshot()) return;
        setChecked({
          saved,
          result:
            error instanceof Error
              ? error.message
              : 'The reference revision could not be verified.',
        });
        useToastStore.getState().addToast(toUserMessage(error, 'tracks.loadFailed'), 'error');
      });
    return () => {
      current = false;
    };
  }, [active, tabId, saved, dirty]);
  if (checked?.saved === saved) return checked?.result;
  return saved && isResolvedTrackView(saved) ? 'ready' : undefined;
}

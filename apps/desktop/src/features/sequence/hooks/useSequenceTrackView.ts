import { useCallback, useEffect, useRef, useState } from 'react';
import {
  sequenceDocumentKey,
  type SequenceDocumentRef,
} from '../../../shared/managed-sequence-document';
import type { ReadTrackLayout } from '../../../shared/read-track-layout';
import type { SequenceTrackViewState } from '../../../shared/track-view';
import { useVerificationStore } from '../../alignment-manager/public/store';
import { useCanvasStore } from '../../canvas/public/store';
import {
  commitReadTrackView,
  findReadViewTab,
  flushReadTrackView,
  updateReadViewLayout,
  useReadViewSaveErrors,
} from '../sequence-track-view-autosave';
import { attachReadToReference } from '../tracks/attach-read-to-reference';
import { subscribeToReadAttachments, useAttachedReadsStore } from '../tracks/attached-reads-store';

const emptyLayout: ReadTrackLayout = { version: 1, rows: [], tracks: {} };

export function useSequenceTrackView(
  tabId: string,
  reference: SequenceDocumentRef,
  filePath: string,
  referenceName: string,
  length: number,
  referenceHasTrace: boolean,
  workspaceRoot?: string
) {
  const tab = useCanvasStore((state) =>
    Object.values(state.panels)
      .flatMap((panel) => panel.tabs)
      .find((candidate) => candidate.id === tabId)
  );
  const saved = tab?.trackView;
  const sourceId = sequenceDocumentKey(reference);
  const ownerId = tabId;
  const savedState = saved?.document.sequenceView;
  const saveError = useReadViewSaveErrors((errors) => errors[tabId]);
  const [restoreError, setRestoreError] = useState('');
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const savedSessionId = savedState?.alignment?.sessionId;
  const restoredAlignment = useVerificationStore((store) =>
    Boolean(
      savedSessionId &&
      store.verificationState[sourceId]?.sessions.some((s) => s.id === savedSessionId)
    )
  );
  const [missingSessionId, setMissingSessionId] = useState<string>();
  const viewId = saved?.document.id;
  const alignmentOwnerId = sourceId;
  const restoreSource = useRef(savedState);
  restoreSource.current = savedState;
  const attachmentsRestored = useRef(false);

  useEffect(() => {
    let active = true;
    const state = restoreSource.current;
    if (!state) {
      const reads = useAttachedReadsStore.getState();
      const prior = reads.attachedBySequenceId[sourceId];
      if (prior?.length && !reads.attachedBySequenceId[ownerId]) {
        reads.restore(ownerId, prior);
        reads.clear(sourceId);
      }
      return;
    }
    setRestoreError('');
    setMissingSessionId(undefined);
    const reads = useAttachedReadsStore.getState();
    const current = reads.attachedBySequenceId[ownerId] ?? [];
    const restore = async () => {
      const result = await Promise.all(
        state.attachments.map(
          async (attachment) =>
            current.find(
              (read) => read.id === attachment.id && read.sourcePath === attachment.path
            ) ??
            (
              await attachReadToReference(ownerId, filePath, attachment.path, {
                readIdOverride: attachment.id,
                restoreOnly: true,
              })
            ).read
        )
      );
      if (!active) return;
      const latest = useAttachedReadsStore.getState().attachedBySequenceId[ownerId] ?? [];
      const restored = result.filter(
        (r) => !current.some((read) => read.id === r.id) && !latest.some((read) => read.id === r.id)
      );
      if (restored.length) reads.restore(ownerId, [...latest, ...restored]);
      attachmentsRestored.current = true;
    };
    const restoreAlignment = async () => {
      const alignment = state.alignment;
      if (!alignment) return;
      const store = useVerificationStore.getState();
      store.registerReferenceSource(alignmentOwnerId, filePath);
      if (
        !store
          .getVerificationState(alignmentOwnerId)
          ?.sessions.some((s) => s.id === alignment.sessionId)
      )
        await store.loadSidecar(alignmentOwnerId);
      if (
        active &&
        !useVerificationStore
          .getState()
          .getVerificationState(alignmentOwnerId)
          ?.sessions.some((s) => s.id === alignment.sessionId)
      ) {
        setMissingSessionId(alignment.sessionId);
      }
    };
    for (const pending of [restore(), restoreAlignment()]) {
      void pending.catch((error) => {
        if (active) setRestoreError(error instanceof Error ? error.message : String(error));
      });
    }
    return () => {
      active = false;
    };
  }, [ownerId, viewId, sourceId, filePath, alignmentOwnerId, savedSessionId, restoreAttempt]);

  const commit = useCallback(
    (layout?: ReadTrackLayout, alignmentChanged = false) => {
      if (!length || reference.kind === 'indexed-sequence') return;
      const owner = findReadViewTab(tabId);
      if (!owner) return;
      const previous = owner.tab.trackView?.document.sequenceView;
      const store = useVerificationStore.getState();
      const session = store.getActiveSession(alignmentOwnerId);
      const prefs = session && store.getSessionViewPreferences(alignmentOwnerId, session.id);
      const alignment =
        session &&
        (alignmentChanged || (!previous && store.alignmentPanelOpen.has(alignmentOwnerId)))
          ? {
              sessionId: session.id,
              trackIds: session.tracks.map((track) => track.id),
              selectedTrackId: prefs?.selectedTrackId ?? null,
              viewMode: prefs?.viewMode ?? ('single' as const),
              hiddenTrackIds: prefs?.hiddenTrackIds ?? [],
              alignmentVisible: prefs?.alignmentVisible ?? true,
            }
          : alignmentChanged
            ? undefined
            : previous?.alignment;
      const reads = useAttachedReadsStore.getState().attachedBySequenceId[ownerId] ?? [];
      const files = new Map(
        (attachmentsRestored.current ? [] : (previous?.attachments ?? [])).map((entry) => [
          entry.id,
          entry,
        ])
      );
      for (const read of reads)
        if (read.sourcePath) files.set(read.id, { id: read.id, path: read.sourcePath });
      const state: SequenceTrackViewState = {
        reference,
        ...(referenceHasTrace ? { referenceHasTrace: true } : {}),
        attachments: [...files.values()],
        alignment,
        layout:
          layout ?? owner.tab.viewState?.sequenceReadTrackLayout ?? previous?.layout ?? emptyLayout,
      };
      commitReadTrackView(tabId, { state, referenceName, length, workspaceRoot });
    },
    [
      tabId,
      reference,
      referenceName,
      referenceHasTrace,
      length,
      workspaceRoot,
      ownerId,
      alignmentOwnerId,
    ]
  );

  const commitAttachment = useRef(commit);
  commitAttachment.current = commit;
  useEffect(() => {
    return subscribeToReadAttachments(tabId, () => commitAttachment.current());
  }, [tabId]);

  const alignmentLoadFailed = Boolean(
    savedSessionId && missingSessionId === savedSessionId && !restoredAlignment
  );
  return {
    saved,
    alignmentOwnerId,
    restoredAlignment,
    error:
      saveError ||
      restoreError ||
      (alignmentLoadFailed ? 'The saved alignment could not be loaded from this reference.' : ''),
    retry: () => {
      if (restoreError || alignmentLoadFailed) setRestoreAttempt((attempt) => attempt + 1);
      if (saveError) void flushReadTrackView(tabId);
    },
    commitAlignment: () => commit(undefined, true),
    controls: {
      isSavedSequenceView: Boolean(savedState),
      attachmentOwnerId: ownerId,
      readTrackLayout: tab?.viewState?.sequenceReadTrackLayout ?? savedState?.layout,
      onReadTrackLayoutChange: (layout: ReadTrackLayout) => {
        updateReadViewLayout(tabId, layout);
        commit(layout);
      },
    },
  };
}

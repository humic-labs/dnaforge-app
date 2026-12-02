import { platform } from '../platform';
import { SaveAllCancelled, SaveAllError, failedSaveAllResult } from '../shared/save-all-result';
import { usePageStore } from '../features/page/store';
import { useSequenceStore } from '../features/sequence/store';
import { saveAllDirtySequences } from '../features/sequence/save-all-sequences';
import { getNativeSequenceDocumentClient } from '../features/sequence/sequence-document-client';
import { ownsNativeFileDocument } from '../features/workspace/file-document-client';
import type { DirtyWorkItem } from '../shared/dirty-work-state';
import { isDesktopRuntime } from '../utils/environment';
import { isTabDirty, saveTargetForTab } from '../features/canvas/artifact-document-lifecycle';
import { documentLifecycle } from '../shared/document-lifecycle';
import { classifyTabSession } from '../features/canvas/tab-document-session';
import { useCanvasStore } from '../features/canvas/store';
import { isKnownTabType, quitWorkPhrase, TAB_TYPES, type TabType } from '../shared/tab-kind';
import {
  beginDesignArtifactPublication,
  confirmDesignArtifactPublication,
  hasUnrecoverableDesignWork,
  persistDesignRecovery,
  useDesignRecoveryStore,
} from '../features/design/design-recovery';

export function initDirtyReporter(): () => void {
  let lastReport: string | undefined;
  const publish = () => {
    try {
      const dirtyPageIds = [...usePageStore.getState().dirtyIds];
      const dirtySequenceDocumentIds = Object.keys(useSequenceStore.getState().dirtyPaths);
      const dirtyTabs = Object.values(useCanvasStore.getState().panels).flatMap((panel) =>
        panel.tabs.filter(isTabDirty)
      );
      const dirtyTabIds = dirtyTabs.map((tab) => tab.id);
      const dirtyFilePaths = dirtyTabs
        .filter((tab) => tab.type === 'text' && !tab.readOnly)
        .map((tab) => tab.entityId);
      const dirtyDesignIds = hasUnrecoverableDesignWork();
      const unsavedIds = emptyUnsavedIds();
      for (const tab of dirtyTabs) {
        if (!isKnownTabType(tab.type)) continue;
        unsavedIds[tab.type].add(unsavedIdentity(tab));
      }
      for (const id of dirtyPageIds) unsavedIds.page.add(id);
      for (const id of dirtySequenceDocumentIds) unsavedIds.sequence.add(id);
      for (const id of dirtyDesignIds) unsavedIds.design.add(id);

      const parts = TAB_TYPES.flatMap((type) => {
        const count = unsavedIds[type].size;
        return count > 0 ? [quitWorkPhrase(type, count)] : [];
      });
      const hasDirtyWork = parts.length > 0;
      const details = parts.join(' and ');
      const dirtyItems: DirtyWorkItem[] = TAB_TYPES.flatMap((kind) =>
        [...unsavedIds[kind]].map((id) => ({
          kind,
          id,
          ...(kind === 'sequence' || kind === 'page' ? { nativeDocumentId: id } : {}),
          ...(kind === 'text' || kind === 'file' || kind === 'table' ? { filePath: id } : {}),
        }))
      );

      const report = {
        hasDirtyWork,
        details,
        dirtyPageIds,
        dirtySequenceDocumentIds,
        dirtyTabIds,
        dirtyFilePaths,
        ...(isDesktopRuntime() ? { dirtyItems } : {}),
      };
      const serialized = JSON.stringify(report);
      if (serialized !== lastReport) {
        platform().app.reportDirtyState(report);
        lastReport = serialized;
      }
    } catch (err) {
      console.warn('[DirtyReporter] Failed to report dirty state:', err);
    }
  };

  publish();

  const unsubPage = usePageStore.subscribe((state, prev) => {
    if (state.dirtyIds !== prev.dirtyIds) publish();
  });
  const unsubSequence = useSequenceStore.subscribe((state, prev) => {
    if (state.dirtyPaths !== prev.dirtyPaths) publish();
  });
  const unsubCanvas = useCanvasStore.subscribe((state, prev) => {
    if (state.panels !== prev.panels) publish();
  });
  const unsubDesign = useDesignRecoveryStore.subscribe(publish);
  const unsubLifecycle = documentLifecycle.subscribe(publish);

  return () => {
    unsubPage();
    unsubSequence();
    unsubCanvas();
    unsubDesign();
    unsubLifecycle();
  };
}

function emptyUnsavedIds(): Record<TabType, Set<string>> {
  return Object.fromEntries(TAB_TYPES.map((type) => [type, new Set<string>()])) as Record<
    TabType,
    Set<string>
  >;
}

function unsavedIdentity(tab: { id: string; entityId?: string }): string {
  const entityId = tab.entityId?.trim();
  return entityId ? entityId : tab.id;
}

export async function saveAllUnsavedWork(): Promise<void> {
  const bridge = platform();
  const nativeDocumentsSettled =
    isDesktopRuntime() && typeof bridge.fs?.settleDirtyDocuments === 'function';
  let nativeFailure: SaveAllError | null = null;
  if (nativeDocumentsSettled) {
    if (typeof bridge.fs.listDirtyDocuments === 'function') {
      const { saveDirtySequenceCopiesAsNeeded } =
        await import('../features/sequence/save-edited-sequence-copy');
      await saveDirtySequenceCopiesAsNeeded();
    }
    try {
      const result = await bridge.fs.settleDirtyDocuments({ action: 'save' });
      if (result.failures.length || result.remaining.length) {
        if (result.failures.some((failure) => failure.documentId === null)) {
          throw new SaveAllError(result.failures);
        }
        nativeFailure = new SaveAllError(result.failures);
      }
    } catch (error) {
      if (error instanceof SaveAllCancelled || error instanceof SaveAllError) throw error;
      nativeFailure = new SaveAllError([
        {
          documentId: null,
          error: error instanceof Error ? error.message : String(error),
        },
      ]);
    }
  }
  const nativeSequences = getNativeSequenceDocumentClient();
  const excluded = nativeDocumentsSettled
    ? new Set(
        Object.keys(useSequenceStore.getState().dirtyPaths).filter((id) =>
          nativeSequences?.owns(id)
        )
      )
    : new Set<string>();
  const pending: Array<Promise<unknown>> = [
    saveAllDirtySequences({ excludeDocumentIds: excluded }).then((result) => {
      if (!result.failed.length) return true;
      console.error('[Save All] Sequence saves not completed:', {
        documentIds: result.failed,
        failedCount: result.failed.length,
      });
      return false;
    }),
  ];
  const handledPageIds = new Set<string>();
  const handledDesignIds = new Set<string>();
  for (const panel of Object.values(useCanvasStore.getState().panels)) {
    for (const tab of panel.tabs) {
      if (!isTabDirty(tab)) continue;
      if (tab.type === 'page' && tab.entityId) handledPageIds.add(tab.entityId);
      if (tab.type === 'design' && tab.entityId) handledDesignIds.add(tab.entityId);
      if (tab.assemblyEditDesignId) handledDesignIds.add(tab.assemblyEditDesignId);
      const target = saveTargetForTab(tab);
      if (
        target.kind === 'sequence-document' &&
        classifyTabSession(tab).kind !== 'sequence-assembly' &&
        !documentLifecycle.hasAdditionalEdits(target, tab.id)
      )
        continue;
      if (
        nativeDocumentsSettled &&
        target.kind === 'file' &&
        ownsNativeFileDocument(target.filePath) &&
        !documentLifecycle.hasAdditionalEdits(target, tab.id)
      )
        continue;
      if (target.kind === 'tab' && tab.trackView && !documentLifecycle.has(target, tab.id)) {
        const { getTrackViewSession } =
          await import('../features/sequence/track-view-control');
        getTrackViewSession(tab.id);
      }
      pending.push(documentLifecycle.save(target, tab.id, 'all'));
    }
  }
  const pageState = usePageStore.getState();
  for (const pageId of pageState.dirtyIds) {
    if (handledPageIds.has(pageId)) continue;
    const target = { kind: 'page' as const, pageId };
    if (documentLifecycle.has(target)) {
      pending.push(documentLifecycle.save(target, undefined, 'all'));
      continue;
    }
    const page = pageState.pages?.[pageId];
    if (page && typeof pageState.savePage === 'function') {
      pending.push(
        pageState.savePage(pageId, page.content).then(() => {
          pageState.setDirty?.(pageId, false);
          return true;
        })
      );
    }
  }
  const unrecoverableDesignIds = hasUnrecoverableDesignWork();
  if (unrecoverableDesignIds.length > 0) {
    const records = useDesignRecoveryStore.getState().records;
    for (const designId of unrecoverableDesignIds) {
      if (handledDesignIds.has(designId)) continue;
      const record = records?.[designId];
      if (!record || !record.pending || record.retired) continue;
      pending.push(
        (async () => {
          const { writeDesignArtifactSnapshot } = await import('../db/workspace-artifacts');
          const saved = await writeDesignArtifactSnapshot({
            designId,
            name: record.design.name,
            design: record.design,
            recovery: {
              base: record.base,
              attempted: record.attempted,
              beforeWrite: () => beginDesignArtifactPublication(record.design),
            },
          });
          if (saved) {
            confirmDesignArtifactPublication(record.design);
            return true;
          }
          persistDesignRecovery(designId, record);
          return useDesignRecoveryStore.getState().records[designId]?.durable === true;
        })()
      );
    }
  }
  const results = await Promise.allSettled(pending);
  for (const result of results) {
    if (result.status === 'rejected') console.error('[Save All] Save failed:', result.reason);
  }
  if (nativeFailure) throw nativeFailure;
  if (results.some((result) => result.status === 'rejected' || result.value === false))
    throw new Error('Some documents still have unsaved work.');
}

export function initSaveAllHandler(): () => void {
  const bridge = platform();
  return bridge.on('app:saveAll', (requestId) => {
    void saveAllUnsavedWork().then(
      () => bridge.app.saveAllDone(requestId, { status: 'saved' }),
      (error) => {
        if (error instanceof SaveAllCancelled) {
          bridge.app.saveAllDone(requestId, { status: 'cancelled' });
          return;
        }
        try {
          console.error('[Save All] Some changes were not saved:', error);
        } catch {}
        bridge.app.saveAllDone(requestId, failedSaveAllResult(error));
      }
    );
  });
}

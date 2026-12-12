import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { JSONContent } from '@tiptap/core';

import { contentFingerprint } from '../../../db/entity-substrate/adapter';
import { notebookPackagePaths } from '../../../db/notebook-package';
import { readCanonicalNotebookPackage } from '../../../db/notebook-package-migration';
import { getCurrentCatalogFileForEntity } from '../../../db/workspace-catalog';
import { watchFile } from '../../../platform/file-watch';
import { platform } from '../../../platform';
import { withWorkspaceArtifactOpen } from '../../../services/workspace-artifact-open';
import {
  getReferenceGeneration,
  startReferenceInvalidationListeners,
  subscribeToReferenceGeneration,
} from '../entity-ref/reference-generation';
import { usePageStore } from '../store';
import { withNotebookAuthorityOperation } from '../notebook-authority-queue';
import { trackRendererEvent } from '../../../lib/analytics';
import { notebookReloadResultProperties } from './notebook-reload-result';
import {
  isExternalConflictError,
  isSourceChangedDuringReadError,
} from '../notebook-external-conflict';
import type { NOTEBOOK_RELOAD_STAGES } from '../../../shared/desktop-failure-telemetry';

interface NotebookWatchTarget {
  packageRoot: string;
  markdownPath: string;
}

interface UseNotebookFileWatcherInput {
  pageId: string;
  workspaceRoot: string | null;
  isDirty: boolean;
  enabled?: boolean;
  onReload?: (content: JSONContent) => void;
  onKeepLocal?: (expectedCanonicalFingerprint: string) => Promise<void>;
  /** Undefined unless the app's own save is publishing; resolves with the fingerprint it published. */
  ownSaveSettled?: () => Promise<string | undefined> | undefined;
}

export type NotebookSyncState = 'current' | 'conflict' | 'reload-unavailable';

const MAX_CHANGED_READ_RETRIES = 3;

function notebookConflictState(current: NotebookSyncState): NotebookSyncState {
  return current === 'reload-unavailable' ? current : 'conflict';
}

export interface NotebookFileWatcherResult {
  state: NotebookSyncState;
  showExternalChangeToast: boolean;
  showExternalReloadError: boolean;
  acceptExternalChange: () => void;
  retryExternalReload: () => void;
  dismissExternalChange: () => void;
  expectedCanonicalFingerprint: () => string | undefined;
  recordOwnSave: (committedFingerprint: string | undefined) => void;
  recordLocalEdit: () => void;
  reportSaveConflict: () => Promise<void>;
}

async function resolveWatchTarget(pageId: string): Promise<NotebookWatchTarget | null> {
  const binding = await getCurrentCatalogFileForEntity(pageId);
  if (!binding || binding.file_kind !== 'waypoint-notebook') return null;

  if (binding.path.toLowerCase().endsWith('.wpnote.json')) {
    return { packageRoot: binding.path, markdownPath: binding.path };
  }
  return {
    packageRoot: binding.path,
    markdownPath: notebookPackagePaths(binding.path).markdownPath,
  };
}

export function useNotebookFileWatcher({
  pageId,
  workspaceRoot,
  isDirty,
  enabled = true,
  onReload,
  onKeepLocal,
  ownSaveSettled,
}: UseNotebookFileWatcherInput): NotebookFileWatcherResult {
  const [state, setState] = useState<NotebookSyncState>('current');
  const reloadFailureOperationRef = useRef<string>();
  const [watchAttempt, setWatchAttempt] = useState(0);
  const [targetVersion, setTargetVersion] = useState(0);
  const watchReady = useRef(false);
  const targetRef = useRef<NotebookWatchTarget | null>(null);
  const prefetchedTargetRef = useRef<{
    pageId: string;
    target: NotebookWatchTarget | null;
  } | null>(null);
  const baselineFingerprintRef = useRef<string>();
  const conflictFingerprintRef = useRef<string>();
  const diskInspectionRef = useRef(0);
  const isDirtyRef = useRef(isDirty);
  const onReloadRef = useRef(onReload);
  const onKeepLocalRef = useRef(onKeepLocal);
  const ownSaveSettledRef = useRef(ownSaveSettled);
  const workspaceRootRef = useRef(workspaceRoot);
  const generationRef = useRef(0);
  const localEditGenerationRef = useRef(0);
  const reloadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const reinspectPendingRef = useRef<(() => void) | null>(null);
  const subscribeGeneration = useCallback(
    (listener: () => void) => (enabled ? subscribeToReferenceGeneration(listener) : () => {}),
    [enabled]
  );
  const catalogGeneration = useSyncExternalStore(subscribeGeneration, getReferenceGeneration);
  const lastCheckedGenerationRef = useRef(catalogGeneration);
  const wasEnabledRef = useRef(enabled);
  isDirtyRef.current = isDirty;
  onReloadRef.current = onReload;
  onKeepLocalRef.current = onKeepLocal;
  ownSaveSettledRef.current = ownSaveSettled;
  workspaceRootRef.current = workspaceRoot;

  useEffect(() => {
    if (!enabled) return;
    return startReferenceInvalidationListeners();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !wasEnabledRef.current) {
      wasEnabledRef.current = enabled;
      lastCheckedGenerationRef.current = catalogGeneration;
      return;
    }
    if (catalogGeneration === lastCheckedGenerationRef.current) return;
    lastCheckedGenerationRef.current = catalogGeneration;
    let active = true;
    void resolveWatchTarget(pageId)
      .then((nextTarget) => {
        if (!active) return;
        const current = targetRef.current;
        if (
          current?.packageRoot === nextTarget?.packageRoot &&
          current?.markdownPath === nextTarget?.markdownPath
        ) {
          reinspectPendingRef.current?.();
          return;
        }
        prefetchedTargetRef.current = { pageId, target: nextTarget };
        setTargetVersion((version) => version + 1);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [enabled, pageId, catalogGeneration]);

  const reportReloadFailure = useCallback(
    (error: unknown, stage: (typeof NOTEBOOK_RELOAD_STAGES)[number]) => {
      const operationId = crypto.randomUUID();
      reloadFailureOperationRef.current = operationId;
      setState('reload-unavailable');
      trackRendererEvent(
        'notebook_external_reload_result',
        notebookReloadResultProperties('failed', { error, stage, operationId })
      );
    },
    []
  );

  const readFingerprint = useCallback(async (): Promise<string | undefined> => {
    const target = targetRef.current;
    if (!target) return undefined;
    return contentFingerprint(await platform().fs.readTextFile(target.markdownPath));
  }, []);

  const performReloadFromDisk = useCallback(
    async (request: {
      generation: number;
      editGeneration: number;
      discardLocalEdits: boolean;
      failureOperationId: string | undefined;
    }): Promise<void> =>
      withNotebookAuthorityOperation(pageId, async () => {
        const canReload = (fingerprint?: string): boolean => {
          if (
            request.generation !== generationRef.current ||
            request.failureOperationId !== reloadFailureOperationRef.current
          )
            return false;
          if (
            request.editGeneration !== localEditGenerationRef.current ||
            (!request.discardLocalEdits && isDirtyRef.current)
          ) {
            if (fingerprint && fingerprint !== baselineFingerprintRef.current) {
              conflictFingerprintRef.current = fingerprint;
              setState(notebookConflictState);
            }
            return false;
          }
          return true;
        };
        if (!canReload()) return;
        const target = targetRef.current;
        const owningRoot = workspaceRootRef.current;
        if (!target || !owningRoot) return;
        await withWorkspaceArtifactOpen({
          path: target.packageRoot,
          workspaceRoot: owningRoot,
          notebookConflictResolution: request.discardLocalEdits ? 'use-file' : undefined,
          consume: async (resolved, mutationToken) => {
            if (!canReload(resolved.authorityFingerprint)) return;
            if (!('content' in resolved.artifact)) {
              throw new Error(`Notebook artifact has no content: ${target.packageRoot}`);
            }
            const content = resolved.artifact.content as JSONContent;
            await usePageStore.getState().upsertPageFromArtifact({
              id: resolved.entity.id,
              title: resolved.artifact.title,
              content,
              workspaceRoot: owningRoot,
              authorityFingerprint: resolved.authorityFingerprint,
              mutationToken,
            });

            if (!canReload(resolved.authorityFingerprint)) return;
            baselineFingerprintRef.current = resolved.authorityFingerprint;
            conflictFingerprintRef.current = undefined;
            setState('current');
            if (request.failureOperationId) {
              trackRendererEvent(
                'notebook_external_reload_result',
                notebookReloadResultProperties('recovered', {
                  stage: 'reload',
                  operationId: request.failureOperationId,
                })
              );
            }
            reloadFailureOperationRef.current = undefined;
            usePageStore.getState().setDirty(pageId, false);
            onReloadRef.current?.(content);
          },
        });
      }),
    [pageId]
  );

  const reloadFromDisk = useCallback(
    (discardLocalEdits = false): Promise<void> => {
      const request = {
        generation: generationRef.current,
        editGeneration: localEditGenerationRef.current,
        discardLocalEdits,
        failureOperationId: reloadFailureOperationRef.current,
      };
      const queued = reloadQueueRef.current
        .catch(() => {})
        .then(() => performReloadFromDisk(request));
      reloadQueueRef.current = queued;
      return queued;
    },
    [performReloadFromDisk]
  );

  const inspectDiskChange = useCallback(
    async (retry = false): Promise<void> => {
      const generation = generationRef.current;
      const inspection = ++diskInspectionRef.current;
      // A newer check read a newer file; an older one finishing late must not replace its result.
      const superseded = () =>
        generation !== generationRef.current || inspection !== diskInspectionRef.current;
      const ownSave = ownSaveSettledRef.current?.();
      if (ownSave) {
        const published = await ownSave;
        if (superseded()) return;
        if (published) baselineFingerprintRef.current = published;
      }
      const nextFingerprint = await readFingerprint();
      if (
        superseded() ||
        !nextFingerprint ||
        (!retry && nextFingerprint === baselineFingerprintRef.current)
      )
        return;
      if (isDirtyRef.current) {
        const target = targetRef.current;
        if (target && target.packageRoot !== target.markdownPath) {
          await readCanonicalNotebookPackage(platform().fs, target.packageRoot);
        }
        if (superseded()) return;
        conflictFingerprintRef.current = nextFingerprint;
        setState(retry ? 'conflict' : notebookConflictState);
        return;
      }
      await reloadFromDisk();
    },
    [readFingerprint, reloadFromDisk]
  );

  useEffect(() => {
    if (!enabled) {
      generationRef.current++;
      watchReady.current = false;
      targetRef.current = null;
      prefetchedTargetRef.current = null;
      baselineFingerprintRef.current = undefined;
      conflictFingerprintRef.current = undefined;
      setState('current');
      return;
    }
    const generation = ++generationRef.current;
    let disposed = false;
    let watch: ReturnType<typeof watchFile> | undefined;
    const isCurrent = () => !disposed && generation === generationRef.current;

    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) dispose();
    };
    let changedReadRetries = 0;
    const notifyFailure = (error: unknown, stage: 'watch' | 'reload' | 'external-change') => {
      if (!isCurrent()) return;
      if (isExternalConflictError(error)) {
        void readFingerprint().then((fingerprint) => {
          if (!isCurrent()) return;
          conflictFingerprintRef.current = fingerprint;
          setState(notebookConflictState);
        });
        return;
      }
      if (isSourceChangedDuringReadError(error) && changedReadRetries < MAX_CHANGED_READ_RETRIES) {
        changedReadRetries++;
        retryChangedRead();
        return;
      }
      console.warn(`[useNotebookFileWatcher] Notebook ${stage} failed:`, error);
      reportReloadFailure(error, stage);
    };
    let latestInspection = 0;
    let pendingInspections = 0;
    const inspectExternalChange = () => {
      const inspection = ++latestInspection;
      pendingInspections++;
      void inspectDiskChange()
        .catch((error) => {
          if (inspection === latestInspection) notifyFailure(error, 'external-change');
        })
        .finally(() => {
          pendingInspections--;
        });
    };
    const reinspectPendingExternalChange = () => {
      if (pendingInspections > 0) inspectExternalChange();
    };
    // The package changed outside DNAForge while a reload read it. A clean editor reads it again;
    // a dirty one is offered the outside version.
    const retryChangedRead = () => {
      if (isDirtyRef.current) {
        inspectExternalChange();
        return;
      }
      void reloadFromDisk().then(
        () => {
          changedReadRetries = 0;
        },
        (error) => notifyFailure(error, 'reload')
      );
    };
    void (async () => {
      const prefetched =
        prefetchedTargetRef.current?.pageId === pageId ? prefetchedTargetRef.current : null;
      prefetchedTargetRef.current = null;
      const target = prefetched ? prefetched.target : await resolveWatchTarget(pageId);
      if (!isCurrent() || !target) return;
      targetRef.current = target;
      watch = watchFile(target.markdownPath, () => {
        if (isCurrent()) inspectExternalChange();
      });
      await watch.ready;
      if (!isCurrent()) return;
      watchReady.current = true;
      reinspectPendingRef.current = reinspectPendingExternalChange;
      const fingerprint = await readFingerprint();
      if (!isCurrent()) return;
      baselineFingerprintRef.current = fingerprint;
      if (!isDirtyRef.current) await reloadFromDisk();
      else if (reloadFailureOperationRef.current) await inspectDiskChange(true);
    })().catch((error) => notifyFailure(error, watchReady.current ? 'reload' : 'watch'));

    function dispose() {
      if (disposed) return;
      disposed = true;
      generationRef.current++;
      watchReady.current = false;
      if (reinspectPendingRef.current === reinspectPendingExternalChange)
        reinspectPendingRef.current = null;
      targetRef.current = null;
      baselineFingerprintRef.current = undefined;
      conflictFingerprintRef.current = undefined;
      watch?.stop();
      window.removeEventListener('pagehide', onPageHide);
    }
    window.addEventListener('pagehide', onPageHide);
    return dispose;
  }, [
    enabled,
    watchAttempt,
    targetVersion,
    inspectDiskChange,
    pageId,
    readFingerprint,
    reloadFromDisk,
    reportReloadFailure,
    workspaceRoot,
  ]);

  const acceptExternalChange = useCallback(() => {
    const generation = generationRef.current;
    void reloadFromDisk(true).catch((error) => {
      if (generation !== generationRef.current) return;
      console.warn('[useNotebookFileWatcher] Could not reload notebook Markdown:', error);
      reportReloadFailure(error, 'reload');
    });
  }, [reloadFromDisk, reportReloadFailure]);

  const retryExternalReload = useCallback(() => {
    if (!watchReady.current) {
      setWatchAttempt((attempt) => attempt + 1);
      return;
    }
    const generation = generationRef.current;
    void inspectDiskChange(true).catch((error) => {
      if (generation !== generationRef.current) return;
      console.warn('[useNotebookFileWatcher] Could not retry notebook Markdown:', error);
      reportReloadFailure(error, 'reload');
    });
  }, [inspectDiskChange, reportReloadFailure]);

  const recordOwnSave = useCallback((committedFingerprint: string | undefined) => {
    baselineFingerprintRef.current = committedFingerprint;
    conflictFingerprintRef.current = undefined;
    setState('current');
  }, []);

  const recordLocalEdit = useCallback(() => {
    localEditGenerationRef.current += 1;
    isDirtyRef.current = true;
  }, []);

  const reportSaveConflict = useCallback(async () => {
    const generation = generationRef.current;
    const fingerprint = await readFingerprint();
    if (generation !== generationRef.current) return;
    conflictFingerprintRef.current = fingerprint;
    setState(notebookConflictState);
  }, [readFingerprint]);

  const dismissExternalChange = useCallback(() => {
    const fingerprint = conflictFingerprintRef.current;
    const keepLocal = onKeepLocalRef.current;
    if (!fingerprint) {
      if (!keepLocal) setState('current');
      return;
    }
    const generation = generationRef.current;
    const recoveryOperationId = reloadFailureOperationRef.current;
    const acknowledge = () => {
      if (
        generation !== generationRef.current ||
        conflictFingerprintRef.current !== fingerprint ||
        recoveryOperationId !== reloadFailureOperationRef.current
      )
        return false;
      baselineFingerprintRef.current = fingerprint;
      conflictFingerprintRef.current = undefined;
      setState('current');
      return true;
    };
    if (!keepLocal) {
      acknowledge();
      return;
    }
    void (async () => {
      try {
        await keepLocal(fingerprint);
        if (!acknowledge() || !recoveryOperationId) return;
        trackRendererEvent(
          'notebook_external_reload_result',
          notebookReloadResultProperties('recovered', {
            stage: 'keep-local',
            operationId: recoveryOperationId,
          })
        );
        reloadFailureOperationRef.current = undefined;
      } catch (error) {
        if (generation !== generationRef.current) return;
        console.warn('[useNotebookFileWatcher] Could not keep notebook edits:', error);
        await reportSaveConflict().catch((reloadError) => {
          if (generation === generationRef.current) reportReloadFailure(reloadError, 'keep-local');
        });
      }
    })();
  }, [reportSaveConflict, reportReloadFailure]);

  return {
    state,
    showExternalChangeToast: state === 'conflict',
    showExternalReloadError: state === 'reload-unavailable',
    acceptExternalChange,
    retryExternalReload,
    dismissExternalChange,
    expectedCanonicalFingerprint: () => baselineFingerprintRef.current,
    recordOwnSave,
    recordLocalEdit,
    reportSaveConflict: async () => {
      try {
        await reportSaveConflict();
      } catch (error) {
        if (!isExternalConflictError(error)) throw error;
      }
    },
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/core';
import { reportSaveFailure } from '../../../lib/report-save-failure';
import {
  beginWorkspaceEditorWrite,
  registerWorkspaceEditorBlocker,
  type WorkspaceEditorScope,
} from '../../../services/workspace-editor-mutation-state';
import { isExternalConflictError } from '../notebook-external-conflict';

export type SaveStatus = 'clean' | 'dirty' | 'saving';

export type EditorAutosaveResult = void | 'superseded';

export interface UseEditorAutosaveOptions {
  pageId: string;
  workspaceRoot?: string | null;

  contentRef: React.MutableRefObject<JSONContent | null>;

  onSave: (content: JSONContent, pageId: string) => Promise<EditorAutosaveResult>;

  onDirtyTransition?: (pageId: string) => void;

  onSaved?: (pageId: string) => void;

  debounceMs?: number;
  nativeOwner?: boolean;
  shouldRetry?: (error: unknown) => boolean;
}

const RETRY_BASE_MS = 1500;
const RETRY_MAX_DELAY_MS = 30_000;
const MAX_AUTO_RETRIES = 5;

function isDefaultRetryableSaveError(error: unknown): boolean {
  if (isExternalConflictError(error)) return false;
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (code === 'EROFS') return false;
  }
  return true;
}

export interface UseEditorAutosaveReturn {
  saveStatus: SaveStatus;

  markDirty: () => void;

  saveNow: () => Promise<boolean>;

  discardPendingChanges: () => void;
  acceptOwnerClean: () => void;
}

export function useEditorAutosave({
  pageId,
  workspaceRoot,
  contentRef,
  onSave,
  onDirtyTransition,
  onSaved,
  debounceMs = 1000,
  nativeOwner = false,
  shouldRetry,
}: UseEditorAutosaveOptions): UseEditorAutosaveReturn {
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('clean');

  const saveStatusRef = useRef<SaveStatus>('clean');
  saveStatusRef.current = saveStatus;

  const pageIdRef = useRef(pageId);
  pageIdRef.current = pageId;
  const scopeRef = useRef<WorkspaceEditorScope>({
    entityId: pageId,
    path: workspaceRoot ?? undefined,
  });
  if (scopeRef.current.entityId !== pageId) scopeRef.current = { entityId: pageId };
  scopeRef.current.path = workspaceRoot ?? undefined;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onDirtyTransitionRef = useRef(onDirtyTransition);
  onDirtyTransitionRef.current = onDirtyTransition;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const shouldRetryRef = useRef(shouldRetry);
  shouldRetryRef.current = shouldRetry;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dirtyDuringSaveRef = useRef(false);

  const inFlightRef = useRef(false);
  const inFlightPromiseRef = useRef<Promise<boolean> | null>(null);

  const discardEpochRef = useRef(0);
  const retryAttemptsRef = useRef(0);
  useEffect(
    () =>
      registerWorkspaceEditorBlocker(() => ({
        ...scopeRef.current,
        state: inFlightRef.current
          ? 'saving'
          : timerRef.current || dirtyDuringSaveRef.current
            ? 'dirty'
            : saveStatusRef.current,
      })),
    []
  );

  const performSave = useCallback(
    async (
      targetScope?: WorkspaceEditorScope,
      phase: 'autosave' | 'manual' = 'autosave'
    ): Promise<boolean> => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      if (inFlightRef.current) {
        dirtyDuringSaveRef.current = true;
        return false;
      }

      const content = contentRef.current;
      const scope = targetScope ?? scopeRef.current;
      const id = scope.entityId;
      if (!content) return false;
      const saveEpoch = discardEpochRef.current;

      dirtyDuringSaveRef.current = false;
      setSaveStatus('saving');
      inFlightRef.current = true;

      const savePromise = (async () => {
        let finishWrite: (() => void) | undefined;
        try {
          finishWrite = beginWorkspaceEditorWrite({ ...scope });
          const outcome = await onSaveRef.current(content, id);
          if (saveEpoch !== discardEpochRef.current) return false;

          retryAttemptsRef.current = 0;

          if (outcome === 'superseded') {
            if (id === pageIdRef.current) {
              setSaveStatus('dirty');
              if (!timerRef.current && contentRef.current) {
                const nextScope = scopeRef.current;
                timerRef.current = setTimeout(() => {
                  void performSave(nextScope);
                }, debounceMs);
              }
            }
            return false;
          }

          if (id === pageIdRef.current) {
            if (dirtyDuringSaveRef.current && !nativeOwner) {
              setSaveStatus('dirty');

              if (!timerRef.current) {
                timerRef.current = setTimeout(() => {
                  void performSave();
                }, 0);
              }
            } else {
              if (nativeOwner) {
                if (timerRef.current) clearTimeout(timerRef.current);
                timerRef.current = null;
                dirtyDuringSaveRef.current = false;
              }
              setSaveStatus('clean');
              onSavedRef.current?.(id);
              return true;
            }
          } else {
            onSavedRef.current?.(id);
          }
          return false;
        } catch (err) {
          if (saveEpoch !== discardEpochRef.current) return false;
          reportSaveFailure(
            '[useEditorAutosave] save failed:',
            { pageId: id, operation: phase },
            err,
            { notebookPhase: phase }
          );
          if (id === pageIdRef.current) {
            setSaveStatus('dirty');
          }

          const retryAllowed =
            isDefaultRetryableSaveError(err) &&
            (shouldRetryRef.current ? shouldRetryRef.current(err) : true);
          if (
            retryAllowed &&
            retryAttemptsRef.current < MAX_AUTO_RETRIES &&
            !timerRef.current &&
            contentRef.current
          ) {
            const delay = Math.min(
              RETRY_BASE_MS * 2 ** retryAttemptsRef.current,
              RETRY_MAX_DELAY_MS
            );
            retryAttemptsRef.current += 1;
            const retryScope = scopeRef.current;
            timerRef.current = setTimeout(() => {
              void performSave(retryScope);
            }, delay);
          }
          return false;
        } finally {
          finishWrite?.();
          inFlightRef.current = false;
        }
      })();

      inFlightPromiseRef.current = savePromise;
      try {
        return await savePromise;
      } finally {
        if (inFlightPromiseRef.current === savePromise) inFlightPromiseRef.current = null;
      }
    },
    [contentRef, debounceMs, nativeOwner]
  );

  const markDirty = useCallback(() => {
    retryAttemptsRef.current = 0;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }

    const scheduledScope = scopeRef.current;
    timerRef.current = setTimeout(() => {
      void performSave(scheduledScope);
    }, debounceMs);

    if (saveStatusRef.current === 'saving') {
      dirtyDuringSaveRef.current = true;
    }
    if (saveStatusRef.current === 'clean') {
      setSaveStatus('dirty');
      onDirtyTransitionRef.current?.(pageIdRef.current);
    }
  }, [debounceMs, performSave]);

  const saveNow = useCallback(async () => {
    retryAttemptsRef.current = 0;
    const scope = { ...scopeRef.current };
    const epoch = discardEpochRef.current;
    const pending = inFlightPromiseRef.current;
    if (pending) {
      const saved = await pending;
      if (
        epoch !== discardEpochRef.current ||
        scope.entityId !== scopeRef.current.entityId ||
        scope.path !== scopeRef.current.path
      )
        return false;
      if (saved && !dirtyDuringSaveRef.current && !timerRef.current) return true;
    }
    return await performSave(scope, 'manual');
  }, [performSave, nativeOwner]);

  const acceptOwnerClean = useCallback(() => {
    if (inFlightRef.current) return;
    retryAttemptsRef.current = 0;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyDuringSaveRef.current = false;
    saveStatusRef.current = 'clean';
    setSaveStatus('clean');
  }, []);

  const discardPendingChanges = useCallback(() => {
    discardEpochRef.current += 1;
    retryAttemptsRef.current = 0;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyDuringSaveRef.current = false;
    setSaveStatus('clean');
  }, []);

  useEffect(() => {
    retryAttemptsRef.current = 0;
    const oldPageId = pageId;
    const oldScope = scopeRef.current;
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        const content = contentRef.current;
        if (content) {
          void (async () => {
            let finishWrite: (() => void) | undefined;
            try {
              finishWrite = beginWorkspaceEditorWrite({ ...oldScope });
              await onSaveRef.current(content, oldPageId);
              onSavedRef.current?.(oldPageId);
            } catch (err) {
              reportSaveFailure(
                '[useEditorAutosave] flush save failed:',
                { pageId: oldPageId, operation: 'flush' },
                err,
                { notebookPhase: 'flush' }
              );
            } finally {
              finishWrite?.();
            }
          })();
        }
      }
    };
  }, [pageId, contentRef]);

  useEffect(() => {
    const handler = () => {
      if (document.hidden && timerRef.current) {
        void performSave();
      }
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, [performSave, nativeOwner]);

  return { saveStatus, markDirty, saveNow, discardPendingChanges, acceptOwnerClean };
}

import type { JSONContent } from '@tiptap/core';
import { toUserMessage } from '@waypoint/user-messages';

import { useToastStore } from '../../../stores/toast-store';
import type { NativeNotebookDocumentClient } from '../notebook-document-client';
import { useNotebookFileWatcher, type NotebookFileWatcherResult } from './useNotebookFileWatcher';

export type NotebookWatcherNativeClient = Pick<
  NativeNotebookDocumentClient,
  'dirty' | 'command' | 'discard'
>;

export function usePageNotebookFileWatcher({
  pageId,
  workspaceRoot,
  isDirty,
  nativeNotebook,
  onReload,
}: {
  pageId: string;
  workspaceRoot: string | null;
  isDirty: boolean;
  nativeNotebook: NotebookWatcherNativeClient | null;
  onReload: (content: JSONContent) => void;
}): NotebookFileWatcherResult {
  return useNotebookFileWatcher({
    pageId,
    workspaceRoot,
    isDirty,
    reloadOnOpen: !nativeNotebook,
    onKeepLocal: nativeNotebook
      ? async (expectedCanonicalFingerprint) => {
          await nativeNotebook.command({ kind: 'keep-local', expectedCanonicalFingerprint });
        }
      : undefined,
    onReload: nativeNotebook
      ? () => {
          void (
            nativeNotebook.dirty
              ? nativeNotebook.discard()
              : nativeNotebook.command({ kind: 'inspect-copy' })
          ).catch((error) =>
            useToastStore
              .getState()
              .addToast(toUserMessage(error, 'failure.the-notebook-could-not-reload'), {
                definition: 'native-notebook-reload-failed',
              })
          );
        }
      : onReload,
  });
}

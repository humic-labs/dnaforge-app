import { userMessage } from '@waypoint/user-messages';
import { useEffect, useMemo, useRef } from 'react';
import { captureWorkspaceSessionIntent } from '../features/workspace-session/public/electron-session';
import { FileDocumentClient } from '../features/workspace/file-document-client';
import {
  type FileDocumentDraft,
  saveCurrentFileEdits,
} from '../features/workspace/public/file-document-draft';
import { reportSaveFailure } from '../lib/report-save-failure';
import { platform } from '../platform';
import type { DocumentLifecycleOwner } from '../shared/document-lifecycle';
import { useToastStore } from '../stores/toast-store';
import { isHostedBrowserRuntime } from '../utils/environment';

type EditorDocument = FileDocumentClient | FileDocumentDraft;

export function useFileEditorSession(document: EditorDocument, view: 'text' | 'table') {
  const current = useRef(document);
  current.current = document;
  const mounted = useRef(view === 'text');
  const offeredRecovery = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useMemo(() => {
    const isCurrent = () => mounted.current && current.current === document;
    return {
      isCurrent,
      offerRecovery() {
        if (!(document instanceof FileDocumentClient)) return;
        const recoveryId = document.snapshot?.recoveryId;
        if (!recoveryId || offeredRecovery.current === recoveryId) return;
        offeredRecovery.current = recoveryId;
        useToastStore.getState().addRichToast({
          definition: 'unsaved-draft-recovery-available',
          message: userMessage(
            'notice.this-file-has-an-unsaved-native-working-copy-from-a-previous-session'
          ),
          actions: [
            {
              label: 'Restore',
              onClick: async () => {
                await document.execute({ kind: 'restore-recovery', recoveryId });
              },
            },
            { label: 'Discard', onClick: () => document.execute({ kind: 'discard' }) },
          ],
        });
      },
      publish(afterPublish: () => Promise<void>) {
        const assertSessionCurrent = isHostedBrowserRuntime()
          ? captureWorkspaceSessionIntent()
          : () => {};
        return document.save(
          async (input) => {
            assertSessionCurrent();
            await platform().fs.writeTextFileAtomic(input);
            assertSessionCurrent();
          },
          () => {
            if (!isCurrent())
              throw new Error(
                view === 'text' ? 'That file editor has closed.' : 'That table editor has closed.'
              );
          },
          () => (isCurrent() ? afterPublish() : Promise.resolve())
        );
      },
      reportFailure(filePath: string, tabId: string | undefined, error: unknown) {
        reportSaveFailure(
          view === 'text' ? '[TextViewerTab] Save failed:' : '[TabularFileViewerTab] Save failed:',
          {
            filePath,
            tabId,
            ...(document instanceof FileDocumentClient
              ? { documentId: document.snapshot?.documentId }
              : {}),
          },
          error
        );
      },
      lifecycle(
        filePath: string,
        tabId: string | undefined,
        readOnly: boolean,
        save: () => Promise<boolean>,
        snapshotOnly = false
      ) {
        return {
          target: { kind: 'file', filePath },
          tabId,
          readRevision: () => document.revision,
          isDirty: () => !readOnly && document.dirty,
          save: () =>
            readOnly ? Promise.resolve(true) : saveCurrentFileEdits(document, save, isCurrent),
          discard: () => {
            if (!snapshotOnly) document.discard();
          },
        } satisfies DocumentLifecycleOwner;
      },
    };
  }, [document, view]);
}

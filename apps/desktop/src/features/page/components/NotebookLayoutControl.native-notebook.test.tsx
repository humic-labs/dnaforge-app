import { afterEach, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { act, cleanup, render, screen } from '@testing-library/react';
import { NotebookColumn, NotebookColumns } from '../editor/extensions/notebook-layout';
import { NativeNotebookDocumentClient } from '../notebook-document-client';
import type { NotebookDocumentSnapshot } from '../../../shared/notebook-document';
import { NotebookLayoutControl } from './NotebookLayoutControl';

vi.mock('../../../platform', () => ({ platform: () => ({ notebook: {} }) }));
vi.mock('../../workspace/file-document-client', () => ({
  registerNativeDocumentClientFlush() {},
  waitForNativeFileDocumentReadiness: async () => {},
}));
vi.mock('../../../lib/unsaved-draft-recovery', () => ({
  readAllUnsavedDrafts: async () => [],
  deleteUnsavedDraft: async () => {},
}));
vi.mock('../../../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addRichToast() {} }) },
}));

const editors: Editor[] = [];

afterEach(() => {
  cleanup();
  editors.splice(0).forEach((editor) => editor.destroy());
});

it('enables the layout control as soon as an opened notebook becomes editable', () => {
  const editor = new Editor({
    extensions: [StarterKit.configure({ trailingNode: false }), NotebookColumns, NotebookColumn],
    content: '<p>Incubate for 30 minutes.</p>',
    editable: false,
  });
  editors.push(editor);
  const snapshot: NotebookDocumentSnapshot = {
    documentId: 'notebook',
    pageId: 'notebook',
    path: '/project/Notebook',
    workspaceRoot: '/project',
    title: 'Notebook',
    revision: 'owner:0:notebook',
    persistedRevision: 'owner:0:notebook',
    canonicalFingerprint: 'saved-source',
    version: 0,
    ready: true,
    readOnly: false,
    dirty: false,
    saving: false,
    canUndo: false,
    canRedo: false,
    blockCount: 1,
    blocks: [],
    nextOffset: null,
    copy: { title: 'Notebook', content: editor.getJSON() },
  };
  const client = new NativeNotebookDocumentClient('notebook');
  render(<NotebookLayoutControl editor={editor} />);
  const selector = screen.getByRole('button', { name: 'Notebook layout', exact: true });
  let detach = () => {};
  act(() => {
    detach = client.attach(editor);
  });
  expect(selector).toBeDisabled();

  act(() => client.observe(snapshot));
  expect(editor.isEditable).toBe(true);
  expect(selector).toBeEnabled();

  act(() => client.observe({ ...snapshot, readOnly: true }));
  expect(selector).toBeDisabled();
  detach();
});

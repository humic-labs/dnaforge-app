import type { Editor } from '@tiptap/core';
import { getNotebookEditorControl } from './notebook-editor-control';

void (getNotebookEditorControl satisfies (pageId: string) => {
  editor: Editor;
  save(): Promise<boolean>;
} | null);

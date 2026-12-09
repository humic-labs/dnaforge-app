// @vitest-environment jsdom

import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { expect, it } from 'vitest';
import { getNotebookEditorControl, registerNotebookEditorControl } from './notebook-editor-control';

it('exposes the single live notebook editor as other views close', () => {
  const open = () => {
    const control = { editor: new Editor({ extensions: [StarterKit] }), save: async () => true };
    return { control, close: registerNotebookEditorControl('notebook', control) };
  };
  const first = open();
  const second = open();
  try {
    expect(() => getNotebookEditorControl('notebook')).toThrow('multiple editing views');
    second.control.editor.destroy();
    expect(getNotebookEditorControl('notebook')).toBe(first.control);
    first.close();
    expect(getNotebookEditorControl('notebook')).toBeNull();
  } finally {
    first.close();
    second.close();
    first.control.editor.destroy();
    if (!second.control.editor.isDestroyed) second.control.editor.destroy();
  }
});

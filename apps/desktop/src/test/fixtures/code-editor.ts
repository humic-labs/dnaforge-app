import { EditorView } from '@codemirror/view';
import { act } from '@testing-library/react';

export function editorView(textbox: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error('The textbox has no CodeMirror view');
  return view;
}

export function editText(textbox: HTMLElement, text: string) {
  const view = editorView(textbox);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}

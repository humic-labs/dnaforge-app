import { zodSchema } from 'ai';
import { notebookDocumentSchema } from '../../../shared/notebook-document';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { resultTool, toolFailure } from '../../agent-bridge/tool-result';

export { notebookDocumentSchema } from '../../../shared/notebook-document';
export { nativeNotebookDocumentOutputSchema as notebookDocumentOutputSchema } from './native-document-output-schemas';
export const notebookInputSchemaOptions = { useReferences: true } as const;

export function createNotebookDocumentTool(_folders: readonly WorkspaceFolder[]) {
  return resultTool({
    description:
      'Read and edit native notebooks through their document owner. schema discovers native document nodes, marks and embeds. search finds exact entity targets in the notebook project. One insert operation accepts an entity reference, an inspected project file (image or molecular structure), or a table; native constructors supply identity and content. Inspect first for expectedRevision and exact block indexes. splice-blocks edits formatted document blocks and embed properties through native undo history. table edits existing native table cells; insert-table remains a compatibility shortcut. Save confirms native package persistence; undo/redo preserve human edits.',
    inputSchema: zodSchema(notebookDocumentSchema, notebookInputSchemaOptions),
    execute: async ({ operation }) =>
      toolFailure({
        code: 'NOTEBOOK_NATIVE_ROUTE_REQUIRED',
        error:
          operation.kind === 'inspect-conflict' || operation.kind === 'resolve-conflict'
            ? 'Notebook version recovery requires the native document owner.'
            : 'The desktop notebook command must use its native document owner.',
        retriable: false,
        stateChanged: false,
        partialEffects: [],
      }),
  });
}

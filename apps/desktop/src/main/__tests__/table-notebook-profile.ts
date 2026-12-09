import { join } from 'node:path';
import { NativeDocumentDispatcher } from '../native-document-dispatcher';
import { nativeNotebookDocumentAdapter } from '../native-notebook-document-adapter';
import { createNativeNotebookWorkingCopies } from '../native-notebook-working-copies';
import { NativeTableDocumentCommands } from '../table-document-commands';
import { createWorkspaceFileRelocator } from '../workspace-file-relocation';
import type { tableCommandFixture } from './table-command-fixture';

export function nativeTableNotebookProfile(
  fixture: Awaited<ReturnType<typeof tableCommandFixture>>
) {
  const relocation = createWorkspaceFileRelocator({
    db: fixture.options.db,
    fileDocuments: () => documents,
  });
  const notebooks = createNativeNotebookWorkingCopies({
    db: fixture.options.db,
    workspaceRoots: fixture.options.workspaceRoots,
    writableWorkspaceRoots: fixture.options.writableWorkspaceRoots,
    captureWorkspace: fixture.options.captureWorkspace,
    profileDirectory: () => join(fixture.userData, 'native-notebooks'),
    tableDocuments: () => tables,
    relocateEntityFile: (input) => relocation.relocateEntityFile(input),
  });
  const documents: NativeDocumentDispatcher = new NativeDocumentDispatcher({
    db: fixture.options.db,
    workspaceRoots: fixture.options.workspaceRoots,
    ordinary: fixture.files,
    adapters: [nativeNotebookDocumentAdapter(notebooks)],
  });
  fixture.options.notebookTables = notebooks.tableTransitions;
  const tables: NativeTableDocumentCommands = new NativeTableDocumentCommands(fixture.options);
  return { notebooks, tables };
}

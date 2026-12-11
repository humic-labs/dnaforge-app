import { waitForNativeFileDocumentReadiness } from '../features/workspace/file-document-client';
import { captureProjectLifecycle } from '../features/workspace-loader/workspace-telemetry';
import type { WorkspaceCreationContext } from '../components/FileBrowser';
import type { UseWorkspaceReturn } from './useWorkspace';
import type { OpenWorkspaceOptions, WorkspaceSource } from '../features/workspace-loader/types';
import { openSequenceFile } from '../features/document-opening/compat';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { waitForWorkspaceReconcileIdle } from '../services/workspace-reconcile-lifecycle';
import { reconcileMountedWorkspaceRoot } from '../services/mounted-workspace-reconcile';

type WorkspaceTestActions = {
  readonly setWorkspacePath: UseWorkspaceReturn['setWorkspacePath'];
  readonly openWorkspaceSource: (
    source: WorkspaceSource,
    options?: OpenWorkspaceOptions
  ) => Promise<unknown>;
  readonly importFolderWithProgress: (
    path: string,
    options?: { inPlace?: boolean }
  ) => Promise<unknown>;
  readonly resolveImportRoot: () => string | null;
  readonly runSingleFileImport: (
    root: string,
    sourcePath: string
  ) => Promise<{ ok: boolean; destPath?: string }>;
  readonly handleNewPage: (context: WorkspaceCreationContext) => void;
  readonly handleNewDesign: (context: WorkspaceCreationContext) => void;
};

export function createShellTestUtilities(
  setWorkspacePath: WorkspaceTestActions['setWorkspacePath'],
  e2eFixturesPath: string
) {
  return {
    openFile: (path: string) => {
      const fileName = path.split('/').pop() || 'Untitled';
      console.log('[E2E] Opening file:', path);
      return openSequenceFile({
        filePath: path,
        label: fileName,
        strategy: { kind: 'focused' },
        sourceSurface: 'file_tree',
      });
    },
    setWorkspace: (path: string) => {
      console.log('[E2E] Setting workspace to:', path);
      return setWorkspacePath(path);
    },
    getFixturesPath: () => e2eFixturesPath,
  };
}

export function createWorkspaceTestMethods({
  openWorkspaceSource,
  importFolderWithProgress,
  resolveImportRoot,
  runSingleFileImport,
  handleNewPage,
  handleNewDesign,
  setWorkspacePath,
}: WorkspaceTestActions) {
  return {
    projectLifecycleOperationForTest: (root: string) => captureProjectLifecycle(root)?.operationId,
    openProjectSourceForTest: (source: WorkspaceSource, options: OpenWorkspaceOptions) =>
      openWorkspaceSource(source, options),
    openWorkspaceFolder: (path: string) =>
      openWorkspaceSource({ kind: 'local-folder', path }, { telemetrySource: 'e2e' }),
    importFolderWithProgress: (path: string) => importFolderWithProgress(path),
    mountFolderInPlace: async (path: string) => {
      await importFolderWithProgress(path, { inPlace: true });
      await waitForNativeFileDocumentReadiness();
    },
    createEmptyWorkspace: async () => {
      await openWorkspaceSource(
        { kind: 'empty' },
        { replaceCurrent: false, telemetrySource: 'folder_picker' }
      );
    },
    getWorkspaceRootPaths: () => useWorkspaceStore.getState().folders.map((folder) => folder.path),
    waitForWorkspaceReconcileIdle: (workspaceRoot: string) =>
      waitForWorkspaceReconcileIdle(workspaceRoot),
    reconcileWorkspaceRootForTest: (workspaceRoot: string) =>
      reconcileMountedWorkspaceRoot(workspaceRoot, {
        strict: true,
        waitForMutationAvailability: true,
      }),
    setCompatibilityWorkspacePathForTest: (path: string) =>
      setWorkspacePath(path, { addToRecents: false }),
    importFileIntoActiveWorkspace: async (sourcePath: string) => {
      const targetRoot = resolveImportRoot();
      if (!targetRoot) return { ok: false as const };
      const result = await runSingleFileImport(targetRoot, sourcePath);
      return { ...result, targetRoot };
    },
    createNotebookArtifact: (context: WorkspaceCreationContext) => handleNewPage(context),
    createAssemblyArtifact: (context: WorkspaceCreationContext) => handleNewDesign(context),
  };
}

import { waitForNativeFileDocumentReadiness } from '../features/workspace/file-document-client';
import { captureProjectLifecycle } from '../features/workspace-loader/workspace-telemetry';
import { useEffect, type MutableRefObject } from 'react';
import type { WorkspaceCreationContext } from '../components/FileBrowser';
import type { UseWorkspaceReturn } from './useWorkspace';
import type { OpenWorkspaceOptions, WorkspaceSource } from '../features/workspace-loader/types';
import { openSequenceFile } from '../features/document-opening/compat';
import { shouldEnableTestBridge } from '../lib/test-bridge-gate';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { waitForWorkspaceReconcileIdle } from '../services/workspace-reconcile-lifecycle';
import { reconcileMountedWorkspaceRoot } from '../services/mounted-workspace-reconcile';

type DevTestWindow = Window & {
  __test?: Record<string, unknown>;
};

type E2EParams = {
  workspace?: string;
  openFile?: string;
  e2e?: boolean;
};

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

type AppTestBridgesOptions = WorkspaceTestActions & {
  readonly shellPrepared: boolean;
  readonly workspacePath: string | null;
  readonly workspaceLoading: boolean;
  readonly e2eHasInitializedRef: MutableRefObject<boolean>;
  readonly getE2EParams: () => E2EParams;
  readonly getDevTestWindow: () => DevTestWindow | null;
  readonly isDev: boolean;
  readonly e2eFixturesPath: string;
};

export type ShellTestUtilities = ReturnType<typeof createShellTestUtilities>;
export type WorkspaceTestMethods = ReturnType<typeof createWorkspaceTestMethods>;

function createShellTestUtilities(
  setWorkspacePath: AppTestBridgesOptions['setWorkspacePath'],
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

function createWorkspaceTestMethods({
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

export function useAppTestBridges({
  shellPrepared,
  workspacePath,
  workspaceLoading,
  setWorkspacePath,
  e2eHasInitializedRef,
  openWorkspaceSource,
  importFolderWithProgress,
  resolveImportRoot,
  runSingleFileImport,
  handleNewPage,
  handleNewDesign,
  getE2EParams,
  getDevTestWindow,
  isDev,
  e2eFixturesPath,
}: AppTestBridgesOptions): void {
  useEffect(() => {
    const e2eParams = getE2EParams();
    if (workspacePath) e2eHasInitializedRef.current = true;

    if (e2eParams.workspace && !workspacePath && !workspaceLoading && shellPrepared) {
      console.log('[App] Setting workspace from URL:', e2eParams.workspace);
      setWorkspacePath(e2eParams.workspace);
    }

    if (!isDev || !e2eParams.e2e || !shellPrepared) return;
    console.log('[E2E] Test mode enabled');

    if (
      e2eParams.workspace &&
      !workspacePath &&
      !workspaceLoading &&
      !e2eHasInitializedRef.current
    ) {
      console.log('[E2E] Setting workspace to:', e2eParams.workspace);
      setWorkspacePath(e2eParams.workspace);
    }

    const testUtils = createShellTestUtilities(setWorkspacePath, e2eFixturesPath);
    const target = window as Window & { __e2eTestUtils?: ShellTestUtilities };
    target.__e2eTestUtils = testUtils;
    if (e2eParams.openFile) void testUtils.openFile(e2eParams.openFile);

    return () => {
      delete target.__e2eTestUtils;
    };
  }, [
    e2eFixturesPath,
    e2eHasInitializedRef,
    getE2EParams,
    isDev,
    setWorkspacePath,
    shellPrepared,
    workspaceLoading,
    workspacePath,
  ]);

  useEffect(() => {
    if (!shouldEnableTestBridge(import.meta.env)) return;
    const bridge = getDevTestWindow()?.__test;
    if (!bridge) return;

    const methods = createWorkspaceTestMethods({
      openWorkspaceSource,
      importFolderWithProgress,
      resolveImportRoot,
      runSingleFileImport,
      handleNewPage,
      handleNewDesign,
      setWorkspacePath,
    });
    Object.assign(bridge, methods);
    return () => {
      for (const key of Object.keys(methods)) delete bridge[key];
    };
  }, [
    getDevTestWindow,
    handleNewDesign,
    handleNewPage,
    importFolderWithProgress,
    openWorkspaceSource,
    resolveImportRoot,
    runSingleFileImport,
    setWorkspacePath,
  ]);
}

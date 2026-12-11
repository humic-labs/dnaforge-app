import { useEffect, type MutableRefObject } from 'react';
import { shouldEnableTestBridge } from '../lib/test-bridge-gate';
import { createShellTestUtilities, createWorkspaceTestMethods } from './app-test-methods';

type DevTestWindow = Window & {
  __test?: Record<string, unknown>;
};

type E2EParams = {
  workspace?: string;
  openFile?: string;
  e2e?: boolean;
};

type AppTestBridgesOptions = Parameters<typeof createWorkspaceTestMethods>[0] & {
  readonly shellPrepared: boolean;
  readonly workspacePath: string | null;
  readonly workspaceLoading: boolean;
  readonly e2eHasInitializedRef: MutableRefObject<boolean>;
  readonly getE2EParams: () => E2EParams;
  readonly getDevTestWindow: () => DevTestWindow | null;
  readonly isDev: boolean;
  readonly e2eFixturesPath: string;
};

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
    const target = window as Window & { __e2eTestUtils?: typeof testUtils };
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

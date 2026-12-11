import { useEffect } from 'react';
import { getLaunchParameters } from '../startup/launch-parameters';
import { shouldEnableTestBridge } from '../lib/test-bridge-gate';
import { createShellTestUtilities, createWorkspaceTestMethods } from './app-test-methods';

type DevTestWindow = Window & {
  __test?: Record<string, unknown>;
};

type AppTestBridgesOptions = Parameters<typeof createWorkspaceTestMethods>[0] & {
  readonly shellPrepared: boolean;
  readonly workspacePath: string | null;
  readonly workspaceLoading: boolean;
  readonly getDevTestWindow: () => DevTestWindow | null;
  readonly isDev: boolean;
  readonly e2eFixturesPath: string;
};

export function useAppTestBridges({
  shellPrepared,
  workspacePath,
  workspaceLoading,
  setWorkspacePath,
  openWorkspaceSource,
  importFolderWithProgress,
  resolveImportRoot,
  runSingleFileImport,
  handleNewPage,
  handleNewDesign,
  getDevTestWindow,
  isDev,
  e2eFixturesPath,
}: AppTestBridgesOptions): void {
  useEffect(() => {
    const e2eParams = getLaunchParameters();

    if (e2eParams.workspace && !workspacePath && !workspaceLoading && shellPrepared) {
      console.log('[App] Setting workspace from URL:', e2eParams.workspace);
      setWorkspacePath(e2eParams.workspace);
    }

    if (!isDev || !e2eParams.e2e || !shellPrepared) return;
    console.log('[E2E] Test mode enabled');

    const testUtils = createShellTestUtilities(setWorkspacePath, e2eFixturesPath);
    const target = window as Window & { __e2eTestUtils?: typeof testUtils };
    target.__e2eTestUtils = testUtils;
    if (e2eParams.openFile) void testUtils.openFile(e2eParams.openFile);

    return () => {
      delete target.__e2eTestUtils;
    };
  }, [e2eFixturesPath, isDev, setWorkspacePath, shellPrepared, workspaceLoading, workspacePath]);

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

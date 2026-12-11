// @electron-lane macos-gpu

import type { ElectronApplication } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { getLastDialogOpts, interceptDialog, restoreDialog } from './helpers/dialog-intercept';

test.use({ startupMode: 'production-empty' });

function run<T>(app: ElectronApplication, source: string): Promise<T> {
  return app.evaluate(
    ({ BrowserWindow }, script) =>
      BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(script),
    source
  ) as Promise<T>;
}

test('existing project records and writes recover after the Not Responding reload', async ({
  electronApp,
  workspace,
}) => {
  const page = await electronApp.firstWindow();
  await expect(page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => typeof window.__test?.openWorkspaceFolder === 'function');
  const root = await page.evaluate(async (sourcePath) => {
    const bridge = window.__test;
    if (!bridge) throw new Error('The real renderer test bridge is unavailable');
    const project = await window.electronAPI.workspace.importManaged({ sourcePath });
    await bridge.openWorkspaceFolder(project.repoPath);
    await bridge.createEmptyWorkspace();
    await bridge.waitForWorkspaceReconcileIdle(project.repoPath);
    return project.repoPath;
  }, workspace.dir);
  const before = await page.evaluate(async (rootPath) => {
    const bridge = window.__test;
    if (!bridge) throw new Error('The real renderer test bridge is unavailable');
    const records = await window.electronAPI.db.select<Array<{ path: string }>>(
      "SELECT path FROM catalog_entity_files WHERE path LIKE ? AND status = 'current' ORDER BY path",
      [`${rootPath}/%`]
    );
    return { roots: bridge.getWorkspaceRootPaths(), records };
  }, root);
  expect(before.roots).toContain(root);
  expect(before.roots).not.toContain(workspace.dir);
  expect(before.roots.length).toBeGreaterThanOrEqual(2);
  expect(before.records.length).toBeGreaterThan(0);
  await expect(page.getByTestId('project-index-error')).toHaveCount(0);

  // The Not Responding prompt waits until the window has focus, as it would after the user clicks it.
  await electronApp.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true });
    BrowserWindow.getAllWindows()[0].focus();
  });
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);

  await interceptDialog(electronApp, 1);
  const previousTestMode = await electronApp.evaluate(() => process.env.WAYPOINT_TEST);
  try {
    const crashed = page.waitForEvent('crash');
    await electronApp.evaluate(({ BrowserWindow }) => {
      const state = globalThis as unknown as { projectRecoveryErrors: string[] };
      state.projectRecoveryErrors = [];
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      contents.on('console-message', (_event, _level, message) => {
        if (message.includes('Failed to reconcile workspace on mount'))
          state.projectRecoveryErrors.push(message);
      });
      setImmediate(() => {
        const previousMode = process.env.WAYPOINT_TEST;
        process.env.WAYPOINT_TEST = '0';
        try {
          contents.emit('unresponsive');
        } finally {
          if (previousMode === undefined) delete process.env.WAYPOINT_TEST;
          else process.env.WAYPOINT_TEST = previousMode;
        }
      });
    });
    await crashed;
    await expect
      .poll(async () => (await getLastDialogOpts(electronApp))?.title)
      .toBe('Not Responding');
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) => {
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          return !contents.isCrashed() && !contents.isLoadingMainFrame();
        })
      )
      .toBe(true);
    await expect
      .poll(() =>
        run<boolean>(electronApp, 'Boolean(window.__test?.getWorkspaceRootPaths)').catch(
          () => false
        )
      )
      .toBe(true);
    await expect
      .poll(() => run<string[]>(electronApp, 'window.__test.getWorkspaceRootPaths()'))
      .toEqual(expect.arrayContaining(before.roots));

    const recovered = await run<{
      admissionErrors: string[];
      records: Array<{ path: string }>;
      badges: number;
    }>(
      electronApp,
      `(async () => {
        const roots = ${JSON.stringify(before.roots)};
        await Promise.all(roots.map(root => window.__test.waitForWorkspaceReconcileIdle(root)));
        const admissionErrors = [];
        for (const root of roots) {
          try {
            const token = await window.electronAPI.fs.beginWorkspaceMutation(root, undefined, false);
            await window.electronAPI.fs.endWorkspaceMutation(token);
          } catch (error) { admissionErrors.push(error.message); }
        }
        return {
          admissionErrors,
          records: await window.electronAPI.db.select(
            "SELECT path FROM catalog_entity_files WHERE path LIKE ? AND status = 'current' ORDER BY path",
            [${JSON.stringify(`${root}/%`)}]
          ),
          badges: document.querySelectorAll('[data-testid=project-index-error]').length
        };
      })()`
    );
    expect(recovered.admissionErrors).toEqual([]);
    expect(recovered.records).toEqual(before.records);
    expect(recovered.badges).toBe(0);
    expect(
      await electronApp.evaluate(
        () => (globalThis as unknown as { projectRecoveryErrors: string[] }).projectRecoveryErrors
      )
    ).toEqual([]);

    await run(electronApp, `window.__test.reconcileWorkspaceRootForTest(${JSON.stringify(root)})`);
  } finally {
    await electronApp.evaluate((_electron, mode) => {
      if (mode === undefined) delete process.env.WAYPOINT_TEST;
      else process.env.WAYPOINT_TEST = mode;
    }, previousTestMode);
    await restoreDialog(electronApp);
  }
});

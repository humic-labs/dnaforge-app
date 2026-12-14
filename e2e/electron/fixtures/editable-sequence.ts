import { expect, type Page } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export async function enterSequenceEditMode(page: Page): Promise<void> {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
}

export async function openEditableSequenceFixture(page: Page, sourcePath: string): Promise<void> {
  await page.waitForFunction(() => {
    const w = window as unknown as DesktopTestWindow;
    return (
      !!w.electronAPI?.workspace?.importSequenceFromContent &&
      typeof w.__test?.mountFolderInPlace === 'function'
    );
  });
  const opened = await page.evaluate(async (path) => {
    const w = window as unknown as DesktopTestWindow;
    const api = w.electronAPI!;
    const project = await api.workspace.createEmptyWorkspace({ name: 'Wrap primer acceptance' });
    await w.__test.mountFolderInPlace(project.rootPath);
    if (!w.__test.getWorkspaceRootPaths().includes(project.rootPath)) {
      throw new Error('The product loader did not mount the created project.');
    }
    const content = new TextDecoder().decode(await api.fs.readFile(path));
    const imported = await api.workspace.importSequenceFromContent({
      targetRoot: project.rootPath,
      relativePath: path.split(/[\\/]/).pop(),
      content,
      collisionPolicy: 'refuse',
    });
    if (imported.kind !== 'imported' || imported.packageProductPaths.length !== 1) {
      throw new Error(`Native fixture import failed: ${JSON.stringify(imported)}`);
    }
    await w.__test.waitForWorkspaceReconcileIdle(project.rootPath);
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
        window.clearTimeout(timeout);
      };
      const onReconciled = (event: Event) => {
        if ((event as CustomEvent).detail?.workspaceRoot !== project.rootPath) return;
        cleanup();
        resolve();
      };
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Workspace reconcile did not complete for ${project.rootPath}`));
      }, 30_000);
      window.addEventListener('waypoint:workspace-reconciled', onReconciled);
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot: project.rootPath },
        })
      );
    });
    const productPath = imported.packageProductPaths[0];
    const tabId = await w.__test.openSequenceTab(productPath);
    return { tabId, productPath, projectRoot: project.rootPath };
  }, sourcePath);
  expect(opened.tabId, 'native managed sequence must open').toBeTruthy();
  await expect(page.getByTestId('sequence-viewer-container').first()).toBeVisible();
  await expect(page.getByText('Read Only', { exact: true })).toHaveCount(0);
}

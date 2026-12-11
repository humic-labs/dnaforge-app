import { expect, type Page } from '@playwright/test';

type WorkspaceTestWindow = Window & {
  __test: {
    mountFolderInPlace(path: string): Promise<void>;
    waitForWorkspaceReconcileIdle(path: string): Promise<void>;
    getWorkspaceRootPaths(): string[];
  };
};

export function isWorkspaceMountReady(): boolean {
  return typeof (window as WorkspaceTestWindow).__test?.mountFolderInPlace === 'function';
}

export function mountWorkspaceFolder(path: string): Promise<void> {
  return (window as WorkspaceTestWindow).__test.mountFolderInPlace(path);
}

export function waitForWorkspaceReconciliation(path: string): Promise<void> {
  return (window as WorkspaceTestWindow).__test.waitForWorkspaceReconcileIdle(path);
}

export function readWorkspaceRoots(): string[] {
  return (window as WorkspaceTestWindow).__test.getWorkspaceRootPaths();
}

export function isWorkspaceRootMounted(path: string): boolean {
  return (window as WorkspaceTestWindow).__test?.getWorkspaceRootPaths?.().includes(path) ?? false;
}

export async function mountAndReconcileWorkspace(path: string): Promise<void> {
  const bridge = (window as WorkspaceTestWindow).__test;
  await bridge.mountFolderInPlace(path);
  await bridge.waitForWorkspaceReconcileIdle(path);
}

export async function mountRendererWorkspace(page: Page, workspacePath: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return await page.evaluate(async (path) => {
            const bridge = (window as WorkspaceTestWindow).__test;
            if (bridge?.getWorkspaceRootPaths?.().includes(path)) return true;
            if (!bridge?.getWorkspaceRootPaths || !bridge.mountFolderInPlace) return false;
            await bridge.mountFolderInPlace(path);
            return true;
          }, workspacePath);
        } catch (error) {
          if (
            error instanceof Error &&
            error.message.startsWith('page.evaluate: Execution context was destroyed')
          ) {
            return false;
          }
          throw error;
        }
      },
      { timeout: 30_000, message: 'mount the fixture workspace in the active renderer' }
    )
    .toBe(true);
}

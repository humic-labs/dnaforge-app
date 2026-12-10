import { expect, type Page } from '@playwright/test';

type WorkspaceBridge = {
  getWorkspaceRootPaths?: () => string[];
  mountFolderInPlace?: (path: string) => Promise<void>;
};

export async function mountRendererWorkspace(page: Page, workspacePath: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return await page.evaluate(async (path) => {
            const bridge = (window as unknown as { __test?: WorkspaceBridge }).__test;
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

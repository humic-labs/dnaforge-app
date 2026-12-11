import { expect, type Page } from '@playwright/test';
import { isWorkspaceMountReady, mountWorkspaceFolder } from './renderer-workspace-mount';

export async function waitForAgentCallerReady(page: Page): Promise<void> {
  let consecutiveReady = 0;
  await expect
    .poll(
      async () => {
        try {
          const ready = await page.evaluate(async () => {
            const baseUrl = await window.electronAPI.config.getApiUrl();
            const response = await fetch(`${baseUrl}/mcp/caller`, { cache: 'no-store' });
            if (!response.ok) return false;
            const body = await response.json();
            return body?.ok === true && typeof body.caller?.agentIdentityId === 'string';
          });
          consecutiveReady = ready ? Math.min(consecutiveReady + 1, 2) : 0;
        } catch {
          consecutiveReady = 0;
        }
        return consecutiveReady;
      },
      {
        message: 'waiting for a stable renderer and agent caller authority',
        intervals: [100, 200, 500],
        timeout: 30_000,
      }
    )
    .toBe(2);
}

export async function prepareAgentWorkspace(page: Page, workspaceRoot: string): Promise<void> {
  await waitForAgentCallerReady(page);
  await page.waitForFunction(isWorkspaceMountReady, null, {
    timeout: 30_000,
  });
  await page.evaluate(mountWorkspaceFolder, workspaceRoot);
  await page.waitForFunction(
    (root) => window.__test?.getWorkspaceRootPaths().includes(root),
    workspaceRoot,
    { timeout: 30_000 }
  );
  await waitForAgentCallerReady(page);
}

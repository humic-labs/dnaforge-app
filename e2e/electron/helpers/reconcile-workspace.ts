import type { Page } from '@playwright/test';

export async function reconcileWorkspaceAndWait(
  page: Page,
  workspaceRoot: string,
  timeoutMs = 30_000
): Promise<void> {
  await page.evaluate(
    ({ root, timeoutMs }) =>
      new Promise<void>((resolve, reject) => {
        function cleanup() {
          window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
          window.clearTimeout(timer);
        }
        function onReconciled(event: Event) {
          if (!(event instanceof CustomEvent) || event.detail?.workspaceRoot !== root) return;
          cleanup();
          resolve();
        }
        const timer = window.setTimeout(() => {
          cleanup();
          reject(new Error(`Workspace reconcile did not complete for ${root}`));
        }, timeoutMs);
        window.addEventListener('waypoint:workspace-reconciled', onReconciled);
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
        );
      }),
    { root: workspaceRoot, timeoutMs }
  );
}

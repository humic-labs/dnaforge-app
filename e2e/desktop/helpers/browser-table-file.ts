import { expect, type Page } from '@playwright/test';
import { applyScenarioInPage } from '../scenario-fixtures';

export async function openBrowserTableFixture(page: Page, name: string, content: string) {
  const root = '/mock/test/table-fixtures';
  const path = `${root}/${name}`;
  await page.evaluate(
    ({ root, name, content }) => {
      window.__mockUtils!.setFileTree(root, [{ name, isDirectory: false, content }]);
    },
    { root, name, content }
  );
  await applyScenarioInPage(page, {
    workspace: { folders: [{ path: root, name: 'Table fixtures' }] },
  });
  const folder = page.locator(`[role="treeitem"][data-entry-path="${root}"]`).first();
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  const row = page.locator(`[data-testid="file-tree-item"][data-entry-path="${path}"]`);
  await expect(row).toBeVisible();
  await row.dblclick();
  return path;
}

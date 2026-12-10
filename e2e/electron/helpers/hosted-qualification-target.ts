import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { waitForPackagedSequence } from './workspace-file-tree-readiness';

export async function openQualificationMutationTarget(
  page: Page,
  workspacePath: string
): Promise<void> {
  const { packageRoot: targetPath } = await waitForPackagedSequence(
    workspacePath,
    join(workspacePath, 'pUC19.gb'),
    60_000
  );
  const escapedPath = targetPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const fileRow = page.locator(`[data-testid="file-tree-item"][data-entry-path="${escapedPath}"]`);
  const filesSidebar = page.getByTestId('files-sidebar');
  if ((await filesSidebar.getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await expect(fileRow).toHaveCount(1, { timeout: 60_000 });
  await expect(fileRow).toBeVisible({ timeout: 60_000 });
  await fileRow.dblclick();
  const bindings = await page.evaluate(
    async (path) =>
      window.electronAPI.db.select<Array<{ entity_id: string }>>(
        `SELECT binding.entity_id FROM catalog_entity_files binding
       JOIN catalog_entities entity ON entity.id = binding.entity_id
      WHERE binding.path = ? AND binding.status = 'current' AND entity.type = 'sequence'`,
        [path]
      ),
    targetPath
  );
  expect(bindings, 'Explorer must open the exact cataloged fixture').toHaveLength(1);
  const documentId = bindings[0].entity_id;
  expect(documentId).not.toBe(targetPath);
  const exactTabContent = page.getByTestId(`tab-content-container-${documentId}`);
  await expect(exactTabContent).toBeVisible({ timeout: 30_000 });
  await expect(exactTabContent.getByTestId('sequence-viewer-container')).toBeVisible({
    timeout: 30_000,
  });
}

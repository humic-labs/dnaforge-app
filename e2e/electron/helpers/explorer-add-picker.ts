import { expect, type Locator, type Page } from '@playwright/test';

export async function openRootAddPicker(page: Page, workspaceRoot?: string): Promise<Locator> {
  const tree = page.getByRole('tree', { name: 'Project files' });
  if (!(await tree.isVisible())) await page.getByTestId('files-button').click();
  const root = workspaceRoot
    ? tree
        .locator(`[data-entry-path="${workspaceRoot.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`)
        .first()
    : tree.locator('[data-entry-path]').first();
  await expect(root).toBeVisible();
  await root.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New…' }).hover();
  const picker = page.getByTestId('explorer-add-picker');
  await expect(picker).toBeVisible();
  if (workspaceRoot) await expect(picker).toHaveAttribute('data-destination-path', workspaceRoot);
  return picker;
}

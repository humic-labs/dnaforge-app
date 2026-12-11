import { basename } from 'node:path';
import { expect, type Page } from '@playwright/test';

export async function createNotebookFromRootMenu(
  page: Page,
  workspaceRoot: string,
  title: string
): Promise<void> {
  const root = page.locator(
    `button[role="treeitem"][data-entry-path=${JSON.stringify(workspaceRoot)}]`
  );
  await expect(root).toBeVisible({ timeout: 15_000 });
  await root.click({ button: 'right' });
  const menu = page.getByRole('menu', {
    name: new RegExp(`File actions for ${basename(workspaceRoot)}`),
  });
  await menu.getByRole('menuitem', { name: 'New…' }).click();
  const picker = page.getByTestId('explorer-add-picker');
  await picker.getByRole('menuitem', { name: 'Notebook Entry' }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions' })
    .getByRole('menuitem', { name: 'Create' })
    .click();

  const nameInput = page.locator('[data-testid="file-tree-item"] input');
  await expect(nameInput).toHaveValue('Untitled');
  await nameInput.fill(title);
  await nameInput.press('Enter');
}

export async function createNotebookFromRootButton(
  page: Page,
  workspaceRoot: string,
  title: string
) {
  await page
    .getByRole('button', { name: `Create in ${basename(workspaceRoot)}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const name = page.getByTestId('file-tree-rename-input');
  await name.fill(title);
  await name.press('Enter');
  await expect(name).toHaveCount(0);
}

// @electron-lane linux
import { basename, join } from 'node:path';
import { expect, test } from './electron-fixtures';

test('create, save, close, search for, and reopen a notebook by its exact title', async ({
  page,
  workspace,
}) => {
  const title = 'Docs notebook search 02';
  const witness = 'Notebook title search witness 02: amber river cedar.';
  const root = page.locator(
    `button[role="treeitem"][data-entry-path=${JSON.stringify(workspace.dir)}]`
  );
  await expect(root).toBeVisible({ timeout: 15_000 });

  await root.click({ button: 'right' });
  const rootMenu = page.getByRole('menu', {
    name: new RegExp(`File actions for ${basename(workspace.dir)}`),
  });
  await rootMenu.getByRole('menuitem', { name: 'New…' }).click();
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
  await expect(
    page.locator(`[role="treeitem"][data-entry-path=${JSON.stringify(join(workspace.dir, title))}]`)
  ).toBeVisible({ timeout: 30_000 });
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.fill(witness);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+S' : 'Control+S');
  await expect(page.getByText(/^Saved /)).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: `Close ${title}` }).click();
  await expect(page.locator('[role="tab"][data-tab-type="page"]')).toHaveCount(0);
  await page.getByTestId('search-button').click();
  await page.getByPlaceholder('Search pages, sequences, primers...').fill(title);

  const searchPanel = page.getByRole('heading', { name: 'Search' }).locator('..').locator('..');
  const notebooks = searchPanel.getByRole('region', { name: 'Notebooks', exact: true });
  await expect(notebooks).toBeVisible();
  const result = notebooks.getByRole('button', {
    name: `Open ${title} (Notebook)`,
    exact: true,
  });
  await expect(result).toBeVisible({ timeout: 15_000 });
  await result.click();

  await expect(page.locator('[role="tab"][data-tab-type="page"]')).toContainText(title);
  await expect(page.locator('.ProseMirror')).toContainText(witness);
});

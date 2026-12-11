// @electron-lane linux
import { createNotebookFromRootMenu } from './helpers/notebook-creation';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';

test('create, save, close, search for, and reopen a notebook by its exact title', async ({
  page,
  workspace,
}) => {
  const title = 'Docs notebook search 02';
  const witness = 'Notebook title search witness 02: amber river cedar.';
  await createNotebookFromRootMenu(page, workspace.dir, title);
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

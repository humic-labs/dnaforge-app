// @electron-lane linux
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { expect, test } from './electron-fixtures';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

test('Explorer Enter rename uses the notebook owner and preserves saved content and identity', async ({
  page,
  workspace,
}) => {
  const originalTitle = 'Explorer rename notebook';
  const nextTitle = 'Notebook renamed with Enter';
  const content = 'Saved notebook content survives an Explorer rename.';
  await page
    .getByRole('button', { name: `Create in ${basename(workspace.dir)}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const input = page.getByTestId('file-tree-rename-input');
  await input.fill(originalTitle);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await editor.fill(content);
  await editor.press('ControlOrMeta+s');
  const originalPaths = notebookPackagePaths(join(workspace.dir, originalTitle));
  await expect.poll(() => readFile(originalPaths.markdownPath, 'utf8')).toContain(content);
  const original = JSON.parse(await readFile(originalPaths.metaPath, 'utf8'));

  await page.getByRole('treeitem', { name: originalTitle, exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await input.fill(nextTitle);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
  await expect(page.getByTestId('notebook-title')).toHaveText(nextTitle);
  await expect(editor).toContainText(content);
  await expect(page.getByTestId('notebook-external-reload-error')).toHaveCount(0);

  const renamedPaths = notebookPackagePaths(join(workspace.dir, nextTitle));
  await expect.poll(() => readFile(renamedPaths.markdownPath, 'utf8')).toContain(content);
  const renamed = JSON.parse(await readFile(renamedPaths.metaPath, 'utf8'));
  expect(renamed.id).toBe(original.id);
  expect(renamed.title).toBe(nextTitle);
  await page.reload();
  await openVerifiedFileTreeDocument(page.getByRole('treeitem', { name: nextTitle, exact: true }));
  await expect(page.getByTestId('notebook-title')).toHaveText(nextTitle);
  await expect(editor).toContainText(content);
  await expect(page.getByTestId('notebook-external-reload-error')).toHaveCount(0);
});

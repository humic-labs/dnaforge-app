// @electron-lane linux
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { expect, test } from './electron-fixtures';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

test('native Save closes the notebook and reload failures use structured recovery', async ({
  page,
  workspace,
}) => {
  const title = 'Notebook save and close probe';
  const content = 'This exact notebook content survives Save and Close.';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page
    .getByRole('button', { name: `Create in ${basename(workspace.dir)}`, exact: true })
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
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await expect(editor).toBeVisible();
  await editor.fill(content);
  const close = page.getByRole('button', { name: `Close ${title}`, exact: true });
  await close.click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await test
    .info()
    .attach('before-save-close', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  try {
    await expect(close).toHaveCount(0);
  } finally {
    await test
      .info()
      .attach('after-save-close', { body: await page.screenshot(), contentType: 'image/png' });
  }
  const paths = notebookPackagePaths(join(workspace.dir, title));
  await expect.poll(() => readFile(paths.markdownPath, 'utf8')).toContain(content);
  await openVerifiedFileTreeDocument(page.getByRole('treeitem', { name: title, exact: true }));
  await expect(editor).toContainText(content);
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  const original = await readFile(paths.markdownPath, 'utf8');
  await writeFile(paths.markdownPath, original.replace('"codecVersion":1', '"codecVersion":999'));
  try {
    const status = page.getByTestId('notebook-sync-status');
    await expect(status).toBeVisible();
    await expect(page.getByTestId('notebook-external-reload-error')).toHaveCount(0);
    await expect(page.getByTestId('notebook-external-change-conflict')).toHaveCount(0);
    await expect(editor).toContainText(content);
    await status.click();
    const recovery = page.getByRole('dialog', { name: 'Notebook changes' });
    await expect(recovery).toBeVisible();
    await expect(recovery.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await test.info().attach('structured-reload-recovery', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await writeFile(paths.markdownPath, original);
    await recovery.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(status).toHaveCount(0);
    await expect(editor).toContainText(content);
  } finally {
    await writeFile(paths.markdownPath, original);
  }
  await page.reload();
  await expect(editor).toContainText(content);
  expect(errors).toEqual([]);
  await test.info().attach('saved-native-markdown', {
    body: Buffer.from(await readFile(paths.markdownPath, 'utf8')),
    contentType: 'text/plain',
  });
});

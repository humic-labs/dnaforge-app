// @electron-lane linux
import { basename, join } from 'node:path';
import { existsSync } from 'node:fs';
import type { Page } from '@playwright/test';

import { expect, test } from './electron-fixtures';

async function createNotebook(page: Page, workspaceRoot: string, title: string): Promise<void> {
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
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 15_000,
  });
}

async function reopenNotebook(page: Page, title: string): Promise<void> {
  const item = page.locator('[data-testid="file-tree-item"]', { hasText: title }).first();
  await expect(item).toBeVisible({ timeout: 30_000 });
  await item.dblclick();
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 20_000,
  });
}

test('create, apply all 13 toolbar formats, save, restart, and reopen', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(180_000);
  const title = 'Release formatting 03';
  const samples = [
    ['Bold sample', 'Bold'],
    ['Italic sample', 'Italic'],
    ['Underline sample', 'Underline'],
    ['Strike sample', 'Strikethrough'],
    ['Inline sample', 'Inline Code'],
    ['Heading one', 'Heading 1'],
    ['Heading two', 'Heading 2'],
    ['Heading three', 'Heading 3'],
    ['Bullet sample', 'Bullet List'],
    ['Number sample', 'Numbered List'],
    ['Task sample', 'Task List'],
    ['Quote sample', 'Quote'],
    ['Block sample', 'Code Block'],
  ] as const;

  await createNotebook(page, workspace.dir, title);
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.click();
  for (const [index, [text]] of samples.entries()) {
    await page.keyboard.insertText(text);
    if (index < samples.length - 1) await page.keyboard.press('Enter');
  }

  for (const [text, control] of samples) {
    await editor.getByText(text, { exact: true }).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home');
    await page.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Shift+ArrowRight' : 'Shift+End'
    );
    await page.getByRole('button', { name: control, exact: true }).click();
  }

  await expect(editor.locator('strong')).toContainText('Bold sample');
  await expect(editor.locator('em')).toContainText('Italic sample');
  await expect(editor.locator('u')).toContainText('Underline sample');
  await expect(editor.locator('s')).toContainText('Strike sample');
  await expect(editor.locator('code').filter({ hasText: 'Inline sample' })).toBeVisible();
  await expect(editor.locator('h1')).toContainText('Heading one');
  await expect(editor.locator('h2')).toContainText('Heading two');
  await expect(editor.locator('h3')).toContainText('Heading three');
  await expect(editor.locator('ul').filter({ hasText: 'Bullet sample' })).toBeVisible();
  await expect(editor.locator('ol').filter({ hasText: 'Number sample' })).toBeVisible();
  await expect(editor.locator('ul[data-type="taskList"]')).toContainText('Task sample');
  await expect(editor.locator('blockquote')).toContainText('Quote sample');
  await expect(editor.locator('pre')).toContainText('Block sample');

  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText(/^Saved /)).toBeVisible({ timeout: 15_000 });
  const relaunched = await relaunchElectron();
  await reopenNotebook(relaunched, title);
  const reopened = relaunched.locator('.ProseMirror');
  await expect(reopened.locator('strong')).toContainText('Bold sample');
  await expect(reopened.locator('h1')).toContainText('Heading one');
  await expect(reopened.locator('ul[data-type="taskList"]')).toContainText('Task sample');
  await expect(reopened.locator('pre')).toContainText('Block sample');
});

test('insert a local PNG, save, restart, and reopen it from Files', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(150_000);
  const title = 'Release image 01';
  const imageName = 'release-guide-pixel.png';
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );

  await createNotebook(page, workspace.dir, title);
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.click();
  await page.keyboard.insertText('/image');
  await page
    .getByRole('listbox', { name: 'Notebook commands', exact: true })
    .getByRole('option', { name: /Image$/ })
    .click();
  await expect(page.getByText('Drop image or click to browse', { exact: true })).toBeVisible();
  await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
    name: imageName,
    mimeType: 'image/png',
    buffer: png,
  });
  const image = page.locator('[data-embed-type="image"] img');
  await expect(image).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-embed-type="image"]')).toContainText(imageName);
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText(/^Saved /)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => existsSync(join(workspace.dir, title))).toBe(true);

  const relaunched = await relaunchElectron();
  await reopenNotebook(relaunched, title);
  await expect(relaunched.locator('[data-embed-type="image"] img')).toBeVisible({
    timeout: 15_000,
  });
  await expect(relaunched.locator('[data-embed-type="image"]')).toContainText(imageName);
});

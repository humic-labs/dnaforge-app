import { test, expect, Page, ensureWorkspaceSelected } from './base-fixtures';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';
import { CloseConfirmationDialog } from '../page-objects/components/CloseConfirmationDialog';

async function openTextFile(page: Page): Promise<void> {
  const textFile = page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: /\.(ts|js|txt|md)$/ })
    .first();

  await expect(textFile).toBeVisible({ timeout: 5000 });
  await textFile.dblclick();
  await page.waitForSelector('[data-testid="text-editor"] .cm-content', { timeout: 5000 });
}

async function openFileByName(page: Page, name: string): Promise<void> {
  const file = page.locator('[data-testid="file-tree-item"]').filter({ hasText: name }).first();
  await expect(file).toBeVisible({ timeout: 5000 });
  await file.dblclick();
  await page.waitForSelector('[data-testid="text-editor"] .cm-content', { timeout: 5000 });
}

async function clickActiveTabClose(page: Page): Promise<void> {
  const activeTab = page.locator('[role="tab"][aria-selected="true"]');
  const closeButton = activeTab.locator('button[aria-label^="Close"]');

  const hasCloseInTab = await closeButton.isVisible({ timeout: 1000 }).catch(() => false);
  if (hasCloseInTab) {
    await closeButton.click();
  } else {
    await page.locator('[aria-label^="Close"]').first().click();
  }
}

test.describe('Desktop Text Editor', () => {
  let textEditor: TextEditorTab;

  test.beforeEach(async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    textEditor = new TextEditorTab(desktopPage);
  });

  test('text editor shows filename and language type', async ({ desktopPage }) => {
    const mdFile = desktopPage
      .locator('[data-testid="file-tree-item"]')
      .filter({ hasText: 'README.md' });
    await expect(mdFile).toBeVisible({ timeout: 5000 });
    await mdFile.dblclick();

    await desktopPage.waitForSelector('text=markdown', { timeout: 5000 });

    const readmeTab = desktopPage.locator('[role="tab"][data-tab-label="README.md"]');
    await expect(readmeTab).toBeVisible();
    await expect(readmeTab).toContainText('README');
    await expect(readmeTab).not.toContainText('README.md');
  });

  test('shows Modified indicator when editing content', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Modified content for testing');
    await textEditor.expectModified();
  });

  test('shows Save and Discard buttons when content is modified', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Modified content');

    await expect(textEditor.saveButton).toBeVisible({ timeout: 2000 });
    await expect(textEditor.discardButton).toBeVisible({ timeout: 2000 });
  });

  test('Discard button reverts content to original', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    const originalContent = await textEditor.getContent();

    await textEditor.setContent('Modified content that should be discarded');
    await textEditor.expectModified();

    await textEditor.clickDiscard();

    await textEditor.expectContent(originalContent);
    await textEditor.expectNotModified();
  });

  test('Save button saves content and clears dirty state', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Saved content');
    await textEditor.clickSave();

    await textEditor.expectSaveSuccess();
    await textEditor.expectNotModified();
  });

  test('Cmd+S keyboard shortcut saves content', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Content saved via keyboard');
    await textEditor.saveWithKeyboard();

    await textEditor.expectSaveSuccess();
  });

  test('status bar shows line count and UTF-8', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.expectUtf8();
    await textEditor.expectLineCount();
  });

  test('status bar shows Unsaved when content is modified', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Unsaved content');

    await expect(textEditor.unsavedIndicator).toBeVisible({ timeout: 2000 });
  });
});

test.describe('Desktop Text Editor - Language-Aware Surface', () => {
  let textEditor: TextEditorTab;

  test.beforeEach(async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    textEditor = new TextEditorTab(desktopPage);
  });

  test('Python file opens in a CodeMirror language-aware surface', async ({ desktopPage }) => {
    await openFileByName(desktopPage, 'example.py');

    await textEditor.expectCodeMirrorSurface();
    await textEditor.expectFilename('example.py');
    await textEditor.expectLanguageType('python');
  });

  test('TypeScript file opens with the TypeScript language mode', async ({ desktopPage }) => {
    await openFileByName(desktopPage, 'example.ts');

    await textEditor.expectCodeMirrorSurface();
    await textEditor.expectFilename('example.ts');
    await textEditor.expectLanguageType('typescript');
  });

  test('plaintext file uses the explicit plaintext fallback (still editable)', async ({
    desktopPage,
  }) => {
    await openFileByName(desktopPage, 'notes.txt');

    await textEditor.expectCodeMirrorSurface();
    await textEditor.expectLanguageType('plaintext');

    await textEditor.setContent('plaintext is still editable');
    await textEditor.expectModified();
    await textEditor.expectContent('plaintext is still editable');
  });

  test('editing and Cmd/Ctrl+S save still work on the code surface', async ({ desktopPage }) => {
    await openFileByName(desktopPage, 'example.py');

    await textEditor.setContent('print("E2E-191")');
    await textEditor.expectModified();

    await textEditor.saveWithKeyboard();

    await textEditor.expectSaveSuccess();
    await textEditor.expectNotModified();
  });

  test('line-number and word-wrap toggles work without losing content', async ({ desktopPage }) => {
    await openFileByName(desktopPage, 'example.ts');

    await textEditor.setContent('const wrapped = true;');
    const before = await textEditor.getContent();

    await textEditor.toggleLineNumbers();
    await textEditor.toggleWordWrap();

    await textEditor.expectCodeMirrorSurface();
    await textEditor.expectContent(before);
  });
});

test.describe('Desktop Text Editor - Close Confirmation', () => {
  let textEditor: TextEditorTab;
  let confirmDialog: CloseConfirmationDialog;

  test.beforeEach(async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    textEditor = new TextEditorTab(desktopPage);
    confirmDialog = new CloseConfirmationDialog(desktopPage);
  });

  test('shows confirmation dialog when closing dirty tab', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Dirty content');
    await textEditor.expectModified();

    await clickActiveTabClose(desktopPage);

    await confirmDialog.expectVisible();
  });

  test("Don't Save button closes tab without saving", async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Should be discarded');
    await textEditor.expectModified();

    await clickActiveTabClose(desktopPage);

    await confirmDialog.clickDontSave();

    await confirmDialog.expectNotVisible();
    await textEditor.expectNotVisible();
  });

  test('Cancel button keeps tab open', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Should remain open');
    await textEditor.expectModified();

    await clickActiveTabClose(desktopPage);

    await confirmDialog.clickCancel();

    await confirmDialog.expectNotVisible();
    await textEditor.expectVisible();
    await textEditor.expectContent('Should remain open');
  });

  test('Save button in dialog saves and closes tab', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await textEditor.setContent('Should be saved before closing');
    await textEditor.expectModified();

    await clickActiveTabClose(desktopPage);

    await confirmDialog.clickSave();

    await confirmDialog.expectNotVisible();
    await textEditor.expectNotVisible();
  });

  test('closes clean tab without confirmation', async ({ desktopPage }) => {
    await openTextFile(desktopPage);

    await clickActiveTabClose(desktopPage);

    await expect(confirmDialog.dialog).toHaveCount(0);
    await textEditor.expectNotVisible();
  });
});

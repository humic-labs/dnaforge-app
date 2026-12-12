import { expect, type Page } from './base-fixtures';
import { editorTest as test, registerCodeEditorWorkflows } from './helpers/code-editor-workflows';
import { CloseConfirmationDialog } from '../page-objects/components/CloseConfirmationDialog';

async function closeActiveFile(page: Page) {
  await page.locator('[role="tab"][aria-selected="true"]').getByTitle('Close tab').click();
}

test.describe('Desktop Text Editor', () => {
  registerCodeEditorWorkflows();

  test('Markdown shows its filename and language and omits the extension in the tab', async ({
    desktopPage,
    openEditor,
  }) => {
    const editor = await openEditor('README.md');
    await expect(editor.filename).toHaveText('README.md');
    await expect(editor.languageType).toHaveText('markdown');
    const tab = desktopPage.locator('[role="tab"][data-tab-label="README.md"]');
    await expect(tab).toBeVisible();
    await expect(tab).toContainText('README');
    await expect(tab).not.toContainText('README.md');
  });

  test('discard restores the original text, clean status, line count and encoding', async ({
    openEditor,
  }) => {
    const editor = await openEditor('notes.txt');
    const original = await editor.getContent();
    await editor.expectLineCount();
    await editor.expectUtf8();
    await editor.setContent('Discard this change');
    await editor.expectModified();
    await editor.clickDiscard();
    await editor.expectContent(original);
    await editor.expectNotModified();
  });

  test('the Save button saves the edited file and clears the dirty indicators', async ({
    openEditor,
  }) => {
    const editor = await openEditor('notes.txt');
    await editor.setContent('Save this change');
    await editor.expectModified();
    await editor.clickSave();
    await editor.expectSaveSuccess();
    await editor.expectNotModified();
  });

  test('line-number and word-wrap toggles work without losing content', async ({ openEditor }) => {
    const editor = await openEditor('example.ts');
    await editor.setContent('const wrapped = true;');
    for (const toggle of [editor.lineNumbersToggle, editor.wordWrapToggle]) {
      const previous = await toggle.getAttribute('data-selected');
      expect(['true', 'false']).toContain(previous);
      await toggle.click();
      await expect(toggle).toHaveAttribute('data-selected', String(previous === 'false'));
    }
    await editor.expectCodeMirrorSurface();
    await editor.expectContent('const wrapped = true;');
  });

  for (const choice of ['Cancel', "Don't Save", 'Save'] as const) {
    test(`${choice} when closing a modified file`, async ({ desktopPage, openEditor }) => {
      const editor = await openEditor('notes.txt');
      const original = await editor.getContent();
      const edit = 'Unsaved text for the close dialog';
      await editor.setContent(edit);
      await editor.expectModified();
      await closeActiveFile(desktopPage);
      const dialog = new CloseConfirmationDialog(desktopPage);
      await dialog.expectVisible();
      await dialog.dialog.getByRole('button', { name: choice, exact: true }).click();
      await dialog.expectNotVisible();
      if (choice === 'Cancel') {
        await editor.expectVisible();
        await editor.expectContent(edit);
        await editor.expectModified();
      } else {
        await editor.expectNotVisible();
        const reopened = await openEditor('notes.txt');
        await reopened.expectContent(choice === 'Save' ? edit : original);
      }
    });
  }

  test('closing a clean file needs no confirmation', async ({ desktopPage, openEditor }) => {
    const editor = await openEditor('notes.txt');
    await closeActiveFile(desktopPage);
    await expect(new CloseConfirmationDialog(desktopPage).dialog).toHaveCount(0);
    await editor.expectNotVisible();
  });
});

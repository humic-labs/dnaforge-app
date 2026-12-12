import { test, expect, ensureWorkspaceSelected, type Page } from '../base-fixtures';
import { TextEditorTab } from '../../page-objects/components/TextEditorTab';

function workspaceFile(page: Page, filename: string) {
  return page.locator(`[data-testid="file-tree-item"][data-entry-path$="/${filename}"]`);
}

export const editorTest = test.extend<{ openEditor: (filename: string) => Promise<TextEditorTab> }>(
  {
    openEditor: async ({ desktopPage }, use) => {
      await ensureWorkspaceSelected(desktopPage);
      await use((filename) => TextEditorTab.open(workspaceFile(desktopPage, filename)));
    },
  }
);

export function registerCodeEditorWorkflows() {
  for (const [file, language] of [
    ['example.py', 'python'],
    ['example.ts', 'typescript'],
    ['notes.txt', 'plaintext'],
  ]) {
    editorTest(
      `${file} opens an editable ${language} CodeMirror surface`,
      async ({ openEditor }) => {
        const editor = await openEditor(file);
        await expect(editor.filename).toHaveText(file);
        await expect(editor.languageType).toHaveText(language);
        await editor.expectCodeMirrorSurface();
        await expect(editor.container.locator('.cm-editor')).toHaveCount(1);
        await expect(editor.container.locator('.cm-content')).toHaveCount(1);
        await editor.expectUtf8();
        if (language === 'typescript') {
          expect((await editor.getContent()).length).toBeGreaterThan(0);
          await expect(editor.statusBar).toContainText('lines');
        }
        if (language === 'plaintext') {
          await editor.setContent('plaintext fallback is still editable');
          await editor.expectContent('plaintext fallback is still editable');
          await editor.expectModified();
        }
      }
    );
  }

  editorTest('keyboard save writes the edited Python file', async ({ openEditor }) => {
    const editor = await openEditor('example.py');
    await editor.replaceAndSaveWithKeyboard('print("saved browser edit")');
  });

  editorTest('a .gb document opens in the sequence viewer', async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    await workspaceFile(desktopPage, 'plasmid.gb').dblclick();
    await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible();
    await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
    await expect(desktopPage.getByTestId('text-editor-language')).toHaveCount(0);
    await expect(desktopPage.getByText(/File too large to display/i)).toHaveCount(0);
    await expect(desktopPage.getByRole('tablist')).toContainText('plasmid');
    await expect(desktopPage.locator('[role="tab"][data-tab-type="sequence"]')).toHaveCount(1);
  });
}

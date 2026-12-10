import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';

test.beforeEach(async ({ desktopPage }) => {
  await ensureWorkspaceSelected(desktopPage);
});

test('@evidence Python file opens a language-aware CodeMirror surface', async ({ desktopPage }) => {
  const editor = new TextEditorTab(desktopPage);
  await desktopPage
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'example.py' })
    .dblclick();
  await editor.waitForLoad();

  await expect(desktopPage.getByTestId('text-editor-language')).toHaveText('python');
  await expect(desktopPage.getByTestId('text-editor-filename')).toHaveText('example.py');
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(1);
  await expect(desktopPage.getByTestId('text-editor-textarea')).toHaveCount(0);
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-content')).toHaveCount(1);
  await expect(desktopPage.getByTestId('text-editor-status')).toContainText('UTF-8');
});

test('@evidence TypeScript resolves the typescript id from the single source of truth', async ({
  desktopPage,
}) => {
  const editor = new TextEditorTab(desktopPage);
  await desktopPage
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'example.ts' })
    .dblclick();
  await editor.waitForLoad();

  await expect(desktopPage.getByTestId('text-editor-language')).toHaveText('typescript');
  await expect(desktopPage.getByTestId('text-editor-filename')).toHaveText('example.ts');
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(1);
  await expect(desktopPage.getByTestId('text-editor-textarea')).toHaveCount(0);
  const content = await editor.getContent();
  expect(content.length).toBeGreaterThan(0);
  await expect(desktopPage.getByTestId('text-editor-status')).toContainText('lines');
});

test('@evidence edit → dirty → save → clean is a real state transition', async ({
  desktopPage,
}) => {
  const editor = new TextEditorTab(desktopPage);
  await desktopPage
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'example.py' })
    .dblclick();
  await editor.waitForLoad();

  await expect(desktopPage.locator('span.text-warning:has-text("Modified")')).toHaveCount(0);

  await editor.setContent('print("E2E-191 evidence state transition")');

  await expect(desktopPage.locator('span.text-warning:has-text("Modified")')).toHaveCount(1);
  await expect(editor.unsavedIndicator).toHaveCount(1);
  await editor.expectContent('print("E2E-191 evidence state transition")');

  await editor.saveWithKeyboard();
  await expect(desktopPage.locator('text=Saved!')).toHaveCount(1);
  await expect(desktopPage.locator('span.text-warning:has-text("Modified")')).toHaveCount(0);
});

test('@evidence plaintext uses the explicit no-grammar fallback, still editable', async ({
  desktopPage,
}) => {
  const editor = new TextEditorTab(desktopPage);
  await desktopPage
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'notes.txt' })
    .dblclick();
  await editor.waitForLoad();

  await expect(desktopPage.getByTestId('text-editor-language')).toHaveText('plaintext');
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(1);
  await expect(desktopPage.getByTestId('text-editor-textarea')).toHaveCount(0);
  await editor.setContent('plaintext fallback is still editable');
  await editor.expectContent('plaintext fallback is still editable');
  await expect(desktopPage.locator('span.text-warning:has-text("Modified")')).toHaveCount(1);
});

test('@evidence edge case: .gb still routes to the sequence viewer (no regression)', async ({
  desktopPage,
}) => {
  await desktopPage
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'plasmid.gb' })
    .dblclick();

  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
  await expect(desktopPage.getByTestId('text-editor-language')).toHaveCount(0);
  await expect(desktopPage.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(desktopPage.locator('[role="tablist"]')).toContainText('plasmid');
  await expect(desktopPage.locator('[role="tab"][data-tab-type="sequence"]')).toHaveCount(1);
});

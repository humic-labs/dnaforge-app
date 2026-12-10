// @electron-lane linux
import { readFileSync } from 'fs';
import { join } from 'path';

import { expect, fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'lang-code-editor',
      fixture: 'codePython',
      additionalFiles: [
        'codeTypeScript',
        'codePlaintext',
        'codeBinary',
        'codePythonLarge',
        'smallCircular',
      ],
    });
    await use(ws);
    ws.cleanup();
  },
});

async function openFromTree(page: import('@playwright/test').Page, name: string) {
  await fileTreeItemByName(page, name).dblclick();
}

test('real .py file: CodeMirror python surface rendering real disk content', async ({
  page,
  workspace,
}) => {
  const editor = new TextEditorTab(page);
  await openFromTree(page, 'example.py');
  await editor.waitForLoad();

  await editor.expectCodeMirrorSurface();
  await editor.expectLanguageType('python');

  const onDisk = readFileSync(join(workspace.dir, 'example.py'), 'utf-8');
  expect(onDisk).toContain('def translate');
  await editor.expectContentContains('def translate');
  await editor.expectContentContains('class Codon');
});

test('real .ts file: TypeScript language mode + real content', async ({ page, workspace }) => {
  const editor = new TextEditorTab(page);
  await openFromTree(page, 'example.ts');
  await editor.waitForLoad();

  await editor.expectCodeMirrorSurface();
  await editor.expectLanguageType('typescript');
  const onDisk = readFileSync(join(workspace.dir, 'example.ts'), 'utf-8');
  expect(onDisk).toContain('export interface Codon');
  await editor.expectContentContains('export interface Codon');
});

test('edit + Cmd/Ctrl+S writes through to the real file on disk', async ({ page, workspace }) => {
  const editor = new TextEditorTab(page);
  const filePath = join(workspace.dir, 'example.py');
  await openFromTree(page, 'example.py');
  await editor.waitForLoad();

  const marker = `# E2E-191 L3 wrote this at ${Date.now()}\n`;
  const next = marker + readFileSync(filePath, 'utf-8');
  await editor.setContent(next);
  await editor.expectModified();

  await editor.saveWithKeyboard();
  await editor.expectSaveSuccess();
  await editor.expectNotModified();

  await expect
    .poll(() => readFileSync(filePath, 'utf-8'), { timeout: 5000 })
    .toContain('E2E-191 L3 wrote this at');
});

test('plaintext file uses the explicit plaintext fallback, still editable', async ({ page }) => {
  const editor = new TextEditorTab(page);
  await openFromTree(page, 'notes.txt');
  await editor.waitForLoad();

  await editor.expectCodeMirrorSurface();
  await editor.expectLanguageType('plaintext');
  await editor.setContent('plaintext edited in real electron');
  await editor.expectModified();
  await editor.expectContent('plaintext edited in real electron');
});

test('binary file shows the binary-file notice, not a code surface', async ({ page }) => {
  await openFromTree(page, 'binary.bin');

  await expect(page.getByText('Binary File')).toBeVisible({ timeout: 5000 });
  await expect(page.getByText(/binary data and cannot be displayed/i)).toBeVisible();
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
});

test('large (~1.44 MB) code file opens in the editor without the size guard', async ({ page }) => {
  const editor = new TextEditorTab(page);
  await openFromTree(page, 'large-module.py');
  await editor.waitForLoad(20000);

  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
  await editor.expectCodeMirrorSurface();
  await editor.expectLanguageType('python');
});

test('biological .gb still routes to the sequence viewer (no routing regression)', async ({
  page,
}) => {
  await openFromTree(page, 'pUC19.gb');

  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
});

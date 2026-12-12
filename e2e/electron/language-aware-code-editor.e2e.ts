// @electron-lane linux
import { readFileSync } from 'fs';
import { join } from 'path';

import { expect, fileTreeItemByName, testWithWorkspace } from './electron-fixtures';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';

const test = testWithWorkspace({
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

for (const { filename, language, retained } of [
  { filename: 'example.py', language: 'python', retained: ['def translate', 'class Codon'] },
  { filename: 'example.ts', language: 'typescript', retained: ['export interface Codon'] },
]) {
  test(`real ${filename} displays its saved contents in ${language} mode`, async ({
    page,
    workspace,
  }) => {
    const editor = await TextEditorTab.open(fileTreeItemByName(page, filename));
    await editor.expectCodeMirrorSurface();
    await editor.expectLanguageType(language);
    const onDisk = readFileSync(join(workspace.dir, filename), 'utf-8');
    for (const text of retained) {
      expect(onDisk).toContain(text);
      await editor.expectContentContains(text);
    }
  });
}

test('edit + Cmd/Ctrl+S writes through to the real file on disk', async ({ page, workspace }) => {
  const filePath = join(workspace.dir, 'example.py');
  const editor = await TextEditorTab.open(fileTreeItemByName(page, 'example.py'));
  const marker = `# E2E-191 L3 wrote this at ${Date.now()}\n`;
  const next = marker + readFileSync(filePath, 'utf-8');
  await editor.replaceAndSaveWithKeyboard(next);

  await expect.poll(() => readFileSync(filePath, 'utf-8'), { timeout: 5000 }).toBe(next);
});

test('plaintext file uses the explicit plaintext fallback, still editable', async ({ page }) => {
  const editor = await TextEditorTab.open(fileTreeItemByName(page, 'notes.txt'));

  await editor.expectCodeMirrorSurface();
  await editor.expectLanguageType('plaintext');
  await editor.setContent('plaintext edited in real electron');
  await editor.expectModified();
  await editor.expectContent('plaintext edited in real electron');
});

test('binary file shows the binary-file notice, not a code surface', async ({ page }) => {
  await fileTreeItemByName(page, 'binary.bin').dblclick();

  await expect(page.getByText('Binary File')).toBeVisible({ timeout: 5000 });
  await expect(page.getByText(/binary data and cannot be displayed/i)).toBeVisible();
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
});

test('large (~1.44 MB) code file opens in the editor without the size guard', async ({ page }) => {
  const editor = await TextEditorTab.open(fileTreeItemByName(page, 'large-module.py'), 20000);

  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
  await editor.expectCodeMirrorSurface();
  await editor.expectLanguageType('python');
});

test('biological .gb still routes to the sequence viewer (no routing regression)', async ({
  page,
}) => {
  await fileTreeItemByName(page, 'pUC19.gb').dblclick();

  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
});

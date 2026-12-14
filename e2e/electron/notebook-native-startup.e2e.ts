// @electron-lane linux

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';

const title = 'Structure Drop Regression';
const baseline = 'Notebook save overlap baseline';
const edited = `${baseline} edited`;
const id = 'e2e-1415-structure-drop-regression';
const legacyNotebook = JSON.stringify({
  schema: 'waypoint.notebook.v1',
  kind: 'notebook',
  id,
  title,
  content: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: baseline }] },
      {
        type: 'embed',
        attrs: { type: 'structure3d', refId: 'e2e-1415-local-multichain-drop', data: {} },
      },
    ],
  },
  updatedAt: '2026-07-15T00:00:00.000Z',
  storage: { type: 'database', table: 'pages', id },
});

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'notebook-native-startup' });
    try {
      writeFileSync(join(workspace.dir, `${title}.wpnote.json`), legacyNotebook);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('a legacy notebook with an empty structure block opens writable and saves the first edit', async ({
  page,
  workspace,
}) => {
  const file = page.getByTestId('file-tree-item').filter({ hasText: title }).first();
  await expect(file).toBeVisible({ timeout: 30_000 });
  await file.dblclick();

  const notebook = page.locator('[data-page-id]').filter({ hasText: baseline });
  const editor = notebook.locator('.ProseMirror');
  const source = join(workspace.dir, `${title}.wpnote.json`);
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await expect(editor.locator('[data-embed-type="3d"] input').first()).toBeVisible();
  const markdown = join(workspace.dir, title, `${title}.md`);
  await expect
    .poll(() => (existsSync(markdown) ? readFileSync(markdown, 'utf8') : ''), { timeout: 20_000 })
    .toContain(baseline);
  await expect.poll(() => existsSync(`${source}.legacy`)).toBe(true);
  expect(readFileSync(`${source}.legacy`, 'utf8')).toBe(legacyNotebook);
  expect(existsSync(source)).toBe(false);

  await editor.getByText(baseline, { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' edited');
  await expect(editor.getByText(edited, { exact: true })).toBeVisible();

  await expect.poll(() => readFileSync(markdown, 'utf8'), { timeout: 20_000 }).toContain(edited);
  expect(readFileSync(`${source}.legacy`, 'utf8')).toBe(legacyNotebook);
  expect(existsSync(source)).toBe(false);
  await expect(notebook.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
});

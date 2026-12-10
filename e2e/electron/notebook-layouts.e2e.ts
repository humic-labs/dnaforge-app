// @electron-lane linux

import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import type { Page } from '@playwright/test';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import { expect, test } from './electron-fixtures';

async function createNotebook(page: Page, workspaceRoot: string, title: string) {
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
  const name = page.locator('[data-testid="file-tree-item"] input');
  await expect(name).toHaveValue('Untitled');
  await name.fill(title);
  await name.press('Enter');
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 15_000,
  });
}

function savedNotebook(workspaceRoot: string, title: string): JSONContent | null {
  const packageRoot = join(workspaceRoot, title);
  const path = join(packageRoot, `${title}.md`);
  if (!existsSync(path)) return null;
  const markdown = readFileSync(path, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((payload) => [
      payload,
      readFileSync(join(packageRoot, payload), 'utf8'),
    ])
  );
  return parseNotebookMarkdown({ markdown, payloads }).content;
}

function collectErrors(page: Page, errors: string[]) {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /notebook|\[Page|table|unhandled/i.test(message.text())) {
      errors.push(message.text());
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && /localhost|127\.0\.0\.1/.test(response.url())) {
      errors.push(`${response.status()} ${response.url()}`);
    }
  });
}

test('arrange text and a table, resize columns, save, restart, reopen, and return to one column', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  collectErrors(page, errors);
  const window = await electronApp.browserWindow(page);
  await window.evaluate((native) => native.setSize(1440, 1000));
  const title = 'Notebook layout acceptance';
  await createNotebook(page, workspace.dir, title);
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.insertText('Method');
  await page.keyboard.press('ControlOrMeta+b');
  const layout = page.getByRole('button', { name: 'Notebook layout', exact: true });
  await layout.click();
  await page.getByRole('menuitemradio', { name: 'Two columns', exact: true }).click();
  const columns = editor.locator('[data-type="notebookColumn"]');
  await expect(columns).toHaveCount(2);
  await expect(columns.first().locator('strong')).toHaveText('Method');
  await columns.nth(1).locator('p').click();
  await page.keyboard.insertText('Observation');
  await layout.click();
  await page.getByRole('menuitemradio', { name: 'Three columns', exact: true }).click();
  await expect(columns).toHaveCount(3);
  await columns.nth(2).locator('p').click();
  await page.keyboard.insertText('Conclusion');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('/table');
  await page.getByRole('option', { name: /Table$/ }).click();
  await page.getByRole('textbox', { name: 'rows', exact: true }).fill('2');
  const cols = page.getByRole('textbox', { name: 'cols', exact: true });
  await cols.fill('2');
  await cols.press('Enter');
  const cell = page.getByTestId('table-grid').locator('[data-cell-position="0,0"]');
  await expect(cell).toBeVisible();
  await cell.dblclick();
  const cellEditor = cell.getByRole('textbox');
  await expect(cellEditor).toBeFocused();
  await cellEditor.fill('Sample A');
  await expect(cellEditor).toHaveValue('Sample A');
  await cellEditor.press('Enter');
  await expect(cell).toHaveText('Sample A');

  await columns.nth(2).getByText('Conclusion', { exact: true }).click();
  await layout.click();
  await page.getByRole('menuitemradio', { name: 'Wider left', exact: true }).click();
  await expect(columns).toHaveCount(2);
  await expect(columns.nth(1)).toContainText('Observation');
  await expect(columns.nth(1)).toContainText('Conclusion');
  await expect(columns.nth(1).getByTestId('table-grid')).toContainText('Sample A');
  const widths = await columns.evaluateAll((elements) =>
    elements.map((element) => element.getBoundingClientRect().width)
  );
  expect(widths[0]).toBeGreaterThan(widths[1] * 1.5);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(columns).toHaveCount(3);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(columns).toHaveCount(2);
  await expect(layout).toHaveAttribute('data-value', 'wide-left');
  await test.info().attach('two-column-section', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await window.evaluate((native) => native.setSize(780, 900));
  await expect
    .poll(async () => {
      const rectangles = await columns.evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, bottom: rect.bottom };
        })
      );
      return (
        Math.abs(rectangles[0].x - rectangles[1].x) < 1 && rectangles[1].y >= rectangles[0].bottom
      );
    })
    .toBe(true);
  const body = page.getByTestId('notebook-editor-body');
  expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true
  );
  await window.evaluate((native) => native.setSize(1440, 1000));
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText(/^Saved /)).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => savedNotebook(workspace.dir, title)?.content?.[0].attrs?.layout)
    .toBe('wide-left');
  const saved = savedNotebook(workspace.dir, title);
  if (!saved) throw new Error('The native notebook save did not publish its Markdown');
  await test.info().attach('saved-layout-document', {
    body: JSON.stringify(saved),
    contentType: 'application/json',
  });

  const reopened = await relaunchElectron();
  collectErrors(reopened, errors);
  await reopened.locator(`[data-testid="file-tree-item"][data-entry-name="${title}"]`).dblclick();
  const reopenedEditor = reopened.locator('.ProseMirror[contenteditable="true"]');
  const reopenedColumns = reopenedEditor.locator('[data-type="notebookColumn"]');
  await expect(reopenedColumns).toHaveCount(2);
  await expect(reopenedColumns.first().locator('strong')).toHaveText('Method');
  await expect(reopenedColumns.nth(1)).toContainText('Observation');
  await expect(reopenedColumns.nth(1)).toContainText('Conclusion');
  await expect(reopenedColumns.nth(1).getByTestId('table-grid')).toContainText('Sample A');
  await reopenedColumns.first().getByText('Method', { exact: true }).click();
  const reopenedLayout = reopened.getByRole('button', { name: 'Notebook layout', exact: true });
  await expect(reopenedLayout).toHaveAttribute('data-value', 'wide-left');
  await reopenedLayout.click();
  await reopened.getByRole('menuitemradio', { name: 'One column', exact: true }).click();
  await expect(reopenedColumns).toHaveCount(0);
  await expect(reopenedEditor.locator('strong')).toHaveText('Method');
  await expect(reopenedEditor).toContainText('Observation');
  await expect(reopenedEditor).toContainText('Conclusion');
  await expect(reopenedEditor.getByTestId('table-grid')).toContainText('Sample A');
  await reopened.keyboard.press('ControlOrMeta+s');
  await expect(reopened.getByText(/^Saved /)).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() =>
      savedNotebook(workspace.dir, title)?.content?.some((node) => node.type === 'notebookColumns')
    )
    .toBe(false);
  expect(
    savedNotebook(workspace.dir, title)?.content?.filter((node) => node.type === 'embed')
  ).toHaveLength(1);
  await test.info().attach('single-column-section', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
  expect(errors).toEqual([]);
});

test('insert columns with a slash command and continue writing after the layout with the keyboard', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  collectErrors(page, errors);
  await createNotebook(page, workspace.dir, 'Notebook slash layout');
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.click();
  await page.keyboard.insertText('/two-columns');
  await page.getByRole('option', { name: /Two columns$/ }).click();
  await expect(editor.locator('[data-type="notebookColumn"]')).toHaveCount(2);
  await page.keyboard.insertText('Method');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.keyboard.insertText('Next section');
  await expect(editor.locator(':scope > p').last()).toHaveText('Next section');
  await expect(editor.locator('[data-type="notebookColumns"]')).toHaveText('Method');
  await expect(page.getByRole('button', { name: 'Notebook layout', exact: true })).toHaveAttribute(
    'data-value',
    'single-column'
  );
  expect(errors).toEqual([]);
});

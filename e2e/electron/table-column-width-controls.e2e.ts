// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
  serializeNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import type { TableData } from '../../apps/desktop/src/features/page/embeds/table/types';

const TITLE = 'Column width regression';
const VALUE = 'A sample description that requires a wider table column';
const test = base.extend<{
  presentation: 'spreadsheet' | 'document';
  labels: string[];
  workspace: TestWorkspace & { markdownPath: string };
}>({
  presentation: ['document', { option: true }],
  labels: [[], { option: true }],
  workspace: async ({ presentation, labels }, use) => {
    const workspace = createTestWorkspace({ name: 'table-column-width-controls' });
    const root = join(workspace.dir, TITLE);
    mkdirSync(join(root, '.forge'), { recursive: true });
    const markdownFileName = `${TITLE}.md`;
    const markdownPath = join(root, markdownFileName);
    const data: TableData = {
      id: 'width-regression',
      name: 'Samples',
      rows: 1,
      cols: 2,
      presentation,
      columnLabels: labels,
      columnWidths: { 0: 120, 1: 180 },
      cells: [
        [
          { value: VALUE, type: 'text' },
          { value: '10', type: 'number' },
        ],
      ],
    };
    const serialized = serializeNotebookMarkdown({
      identity: { id: 'width-regression-notebook', title: TITLE, formatVersion: 2 },
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Notebook content stays intact.' }],
          },
          { type: 'embed', attrs: { type: 'table', version: 1, refId: data.id, data } },
        ],
      },
    });
    writeFileSync(
      join(root, '.forge', 'notebook.json'),
      serializeNotebookPackageMetadata(
        buildNotebookPackageMetadata({
          id: 'width-regression-notebook',
          title: TITLE,
          markdownFileName,
        })
      )
    );
    writeFileSync(markdownPath, serialized.markdown);
    for (const payload of serialized.payloads) {
      const path = join(root, payload.relativePath);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, payload.content);
    }
    workspace.git('add .');
    workspace.git('commit -m "Seed table width regression"');
    try {
      await use({ ...workspace, markdownPath });
    } finally {
      workspace.cleanup();
    }
  },
});

function savedTable(markdownPath: string): TableData {
  const markdown = readFileSync(markdownPath, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((path) => [
      path,
      readFileSync(join(dirname(markdownPath), path), 'utf8'),
    ])
  );
  const notebook = parseNotebookMarkdown({ markdown, payloads });
  const table = notebook.content.content?.find((node) => node.attrs?.refId === 'width-regression');
  if (!table?.attrs?.data) throw new Error('Saved notebook lost its table');
  return table.attrs.data as TableData;
}

for (const presentation of ['document', 'spreadsheet'] as const) {
  for (const labels of [[], ['Sample', 'Count']]) {
    test.describe(`${presentation} ${labels.length ? 'with labels' : 'without labels'}`, () => {
      test.use({ presentation, labels });
      test('@tripwire column width controls drag, fit, save and survive Electron restart', async ({
        page,
        workspace,
        relaunchElectron,
      }) => {
        const errors: string[] = [];
        const watch = (window: typeof page) => {
          window.on('pageerror', (error) => errors.push(error.message));
          window.on('console', (message) => {
            if (message.type() === 'error' && /table|notebook|unhandled/i.test(message.text()))
              errors.push(message.text());
          });
          window.on('response', (response) => {
            if (response.status() >= 400 && /localhost|127\.0\.0\.1/.test(response.url()))
              errors.push(`${response.status()} ${response.url()}`);
          });
        };
        watch(page);
        await page.locator(`[data-testid="file-tree-item"][data-entry-name="${TITLE}"]`).dblclick();
        const grid = page.getByTestId('table-grid');
        const header = grid.getByTestId('table-column-header-A');
        const handle = header.locator('[data-column-resize-handle]');
        await expect(handle).toBeVisible();
        await expect(grid.locator('[data-column-resize-handle]')).toHaveCount(2);
        await test.info().attach('width-controls-before', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        const box = await handle.boundingBox();
        if (!box) throw new Error('Resize handle is not laid out');
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        await grid.locator('[data-cell-position="0,0"]').click();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
        await expect
          .poll(async () => Math.round((await header.boundingBox())?.width ?? 0))
          .toBe(200);
        await expect.poll(() => savedTable(workspace.markdownPath).columnWidths?.[0]).toBe(200);
        await handle.dblclick();
        await grid.locator('[data-cell-position="0,0"]').click();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
        await expect
          .poll(() => savedTable(workspace.markdownPath).columnWidths?.[0] ?? 0)
          .toBeGreaterThan(200);
        const saved = savedTable(workspace.markdownPath);
        expect(saved.columnWidths?.[1]).toBe(180);
        expect(saved.cells?.[0].map((cell) => cell.value)).toEqual([VALUE, '10']);
        await test.info().attach('width-controls-after-fit', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        const notebookStatus = page.locator('[data-page-id]');
        await expect(notebookStatus.getByText('Saving...', { exact: true })).toHaveCount(0);
        await expect(notebookStatus.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
        const reopened = await relaunchElectron();
        watch(reopened);
        await reopened
          .locator(`[data-testid="file-tree-item"][data-entry-name="${TITLE}"]`)
          .dblclick();
        const restored = reopened.getByTestId('table-grid');
        await expect(
          restored.getByTestId('table-column-header-A').locator('[data-column-resize-handle]')
        ).toBeVisible();
        await expect
          .poll(async () =>
            Math.round(
              (await restored.getByTestId('table-column-header-A').boundingBox())?.width ?? 0
            )
          )
          .toBe(Math.round(saved.columnWidths![0]));
        await expect(restored.locator('[data-cell-position="0,0"]')).toHaveText(VALUE);
        await expect(reopened.locator('.ProseMirror')).toContainText(
          'Notebook content stays intact.'
        );
        await test.info().attach('width-controls-reopened', {
          body: await reopened.screenshot(),
          contentType: 'image/png',
        });
        await test.info().attach('saved-table-widths', {
          body: JSON.stringify(saved),
          contentType: 'application/json',
        });
        expect(errors).toEqual([]);
      });
    });
  }
}

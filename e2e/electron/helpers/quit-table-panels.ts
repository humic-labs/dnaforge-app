import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
  serializeNotebookMarkdown,
} from '../../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../../apps/desktop/src/db/notebook-package';
import { expect, fileTreeItemByName } from '../electron-fixtures';
import { holdWorkspaceWrite } from './quit-and-relaunch';

const note = 'Measurements notebook';
const tableFile = 'Stored measurements';
const blockId = 'measurements-table';
const original = 'Initial label';
const updated = 'Edited table value';
const tableData = {
  id: blockId,
  name: 'Measurements',
  rows: 1,
  cols: 1,
  presentation: 'spreadsheet',
  columnLabels: ['Measurements'],
  cells: [[{ type: 'text', value: original }]],
};

export function seedQuitTableNotebook(root: string) {
  const dir = join(root, note);
  const id = 'measurements-notebook';
  const filename = note + '.md';
  const serialized = serializeNotebookMarkdown({
    identity: { id, title: note, formatVersion: 2 },
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Table owner fixture' }] },
        { type: 'embed', attrs: { type: 'table', version: 1, refId: blockId, data: tableData } },
        { type: 'paragraph' },
      ],
    },
  });
  mkdirSync(join(dir, '.forge'), { recursive: true });
  writeFileSync(
    join(dir, '.forge', 'notebook.json'),
    serializeNotebookPackageMetadata(
      buildNotebookPackageMetadata({ id, title: note, markdownFileName: filename })
    )
  );
  writeFileSync(join(dir, filename), serialized.markdown);
  for (const payload of serialized.payloads) {
    const path = join(dir, payload.relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, payload.content);
  }
}

function persistedCell(root: string, kind: 'notebook-inline' | 'rich-file'): string {
  if (kind === 'rich-file') {
    return JSON.parse(readFileSync(join(root, tableFile, '.forge', 'table.json'), 'utf8')).snapshot
      .data.cells[0][0].value;
  }
  const dir = join(root, note);
  const markdown = readFileSync(join(dir, note + '.md'), 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((path) => [
      path,
      readFileSync(join(dir, path), 'utf8'),
    ])
  );
  const document = parseNotebookMarkdown({ markdown, payloads });
  const data = document.content.content?.find((node) => node.attrs?.refId === blockId)?.attrs?.data;
  if (!data) throw new Error('The embedded measurements table is missing from its notebook');
  return data.cells[0][0].value;
}

function notebookTablePanel(page: Page) {
  return page.getByTestId(/^tab-content-container-notebook-table:/).filter({ visible: true });
}

async function openNotebookPanel(page: Page) {
  const tableTab = page.locator(
    `[role="tab"][data-tab-type="table"][data-tab-label="${tableData.name}"]`
  );
  if (!(await tableTab.isVisible())) {
    await fileTreeItemByName(page, note).dblclick();
    const embed = page.locator('[data-embed-type="table"]:visible');
    await embed.getByRole('button', { name: 'Open in panel' }).click();
  }
  await tableTab.click();
  await expect(notebookTablePanel(page).getByTestId('table-save')).toBeVisible();
}

export function tablePanelJourney(kind: 'notebook-inline' | 'rich-file') {
  return async ({
    page,
    electronApp,
    workspace,
  }: {
    page: Page;
    electronApp: ElectronApplication;
    workspace: { dir: string };
  }) => {
    await openNotebookPanel(page);
    if (kind === 'rich-file') {
      await notebookTablePanel(page)
        .getByRole('button', { name: 'Save as table file…', exact: true })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Save as table file' });
      await dialog.getByRole('textbox').fill(tableFile);
      await dialog.getByRole('button', { name: 'Save as table file' }).click();
      await expect(dialog).toHaveCount(0);
    }
    const cell = (p: Page) => {
      const panel =
        kind === 'rich-file'
          ? p.locator('[data-testid^="tab-content-container-rich-table:"]:visible')
          : notebookTablePanel(p);
      return panel.getByTestId('table-grid').locator('[data-cell-position="0,0"]');
    };
    await expect(cell(page)).toHaveText(original);
    await holdWorkspaceWrite(electronApp, workspace.dir);
    await cell(page).dblclick();
    await cell(page).locator('input').fill(updated);
    await cell(page).locator('input').press('Enter');
    await expect(cell(page)).toHaveText(updated);
    expect(persistedCell(workspace.dir, kind)).toBe(original);
    return {
      reopen: async (next: Page) => {
        expect(persistedCell(workspace.dir, kind)).toBe(updated);
        if (kind === 'rich-file') await fileTreeItemByName(next, tableFile).dblclick();
        else await openNotebookPanel(next);
        await expect(cell(next)).toHaveText(updated);
      },
    };
  };
}

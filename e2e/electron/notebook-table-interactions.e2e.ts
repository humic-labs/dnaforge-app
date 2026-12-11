// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';

import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
  serializeNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';
import type { Cell, TableData } from '../../apps/desktop/src/features/page/embeds/table/types';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

const NOTEBOOK = 'Table interactions';

const WRAPPED_PROTOCOL = [
  'Thaw on ice',
  'Mix 1:1 with buffer',
  'Spin 5 min at 4 C',
  'Wash the pellet twice',
  'Elute in 30 uL',
  'Store at -20 C',
  'Label the tube',
  'Log the run',
].join('\n');
const VALUES = [
  ['sample-1', '10', 'control', ''],
  ['sample-2', '20', 'treated', ''],
  ['sample-3', '30', 'replicate', ''],
  ['sample-4', '40', 'last', ''],
  ['sample-5', '50', 'wrapped', WRAPPED_PROTOCOL],
];
const LABELS = ['Sample', 'Count', 'Notes', 'Result'];

const WRAPPED_ROW = VALUES.length - 1;
const WRAPPED_COL = LABELS.length - 1;
const MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

type TableWorkspace = TestWorkspace & { markdownPath: string };

const test = base.extend<{
  workspace: TableWorkspace;
  nativeCopy: (expected: string) => Promise<void>;
  nativePaste: (text: string, html?: string) => Promise<void>;
  clipboardCustody: Awaited<ReturnType<typeof preserveDigestClipboard>>;
  workflowErrors: string[];
}>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'notebook-table-interactions' });
    const root = join(workspace.dir, NOTEBOOK);
    const data: TableData = {
      id: 'interaction-table',
      name: 'Samples',
      rows: VALUES.length,
      cols: LABELS.length,
      presentation: 'spreadsheet',
      columnLabels: LABELS,
      cells: VALUES.map((row, rowIndex) =>
        row.map(
          (value, col): Cell => ({
            value,
            type: col === 1 ? 'number' : 'text',
            ...(rowIndex === WRAPPED_ROW && col === WRAPPED_COL ? { format: { wrap: true } } : {}),
          })
        )
      ),
    };
    const serialized = serializeNotebookMarkdown({
      identity: { id: 'table-interactions', title: NOTEBOOK, formatVersion: 2 },
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Notebook text stays intact.' }] },
          { type: 'embed', attrs: { type: 'table', version: 1, refId: 'interaction-table', data } },
          { type: 'paragraph' },
        ],
      },
    });
    const markdownFileName = `${NOTEBOOK}.md`;
    const markdownPath = join(root, markdownFileName);
    mkdirSync(join(root, '.forge'), { recursive: true });
    writeFileSync(
      join(root, '.forge', 'notebook.json'),
      serializeNotebookPackageMetadata(
        buildNotebookPackageMetadata({
          id: 'table-interactions',
          title: NOTEBOOK,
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
    workspace.git('commit -m "Seed current-format table notebook"');
    await use({
      ...workspace,
      markdownPath,
    });
    workspace.cleanup();
  },
  clipboardCustody: async ({ electronApp }, use, testInfo) => {
    void electronApp;
    const labels = LABELS.slice(0, 3).join('\t');
    const custody = await preserveDigestClipboard([
      'not copied',
      'sample-1',
      'plain fallback',
      '=CONCAT("B1",B1)\t=SUM(B1:B2)',
      VALUES.map((row) => row.slice(0, 3).join('\t')).join('\n'),
      labels,
      [labels, ...VALUES.slice(0, 2).map((row) => row.slice(0, 3).join('\t'))].join('\n'),
    ]);
    try {
      await use(custody);
    } finally {
      await custody();
      await testInfo.attach(
        'native-clipboard-custody',
        jsonAttachment(
          custody.result ?? {
            route: 'disposable-hosted-runner',
            platform: process.platform,
            snapshotRestoreClaimed: false,
          }
        )
      );
    }
  },
  nativeCopy: async ({ electronApp, page, clipboardCustody }, use) => {
    await use(async (expected) => {
      await expect(page.getByLabel('Table keyboard navigation')).toBeFocused();
      await electronApp.evaluate(({ clipboard }) => clipboard.writeText('not copied'));
      await clipboardCustody.claimSyntheticText('not copied');
      await page.keyboard.press(`${MODIFIER}+c`);
      await expect
        .poll(() =>
          electronApp.evaluate(
            async ({ clipboard }, value) => (await clipboard.readText()) === value,
            expected
          )
        )
        .toBe(true);
      await clipboardCustody.claimSyntheticText(expected);
    });
  },
  nativePaste: async ({ electronApp, page, clipboardCustody }, use) => {
    await use(async (text, html) => {
      await electronApp.evaluate(
        ({ clipboard, ClipboardItem }, value) =>
          clipboard.write([
            new ClipboardItem({
              'text/plain': value.text,
              ...(value.html ? { 'text/html': value.html } : {}),
            }),
          ]),
        { text, html }
      );
      await clipboardCustody.claimSyntheticText(text);
      await page.keyboard.press(`${MODIFIER}+v`);
    });
  },
  workflowErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error' && /table|notebook|\[Page|unhandled/i.test(message.text())) {
          errors.push(message.text());
        }
      });
      page.on('response', (response) => {
        if (response.status() >= 400 && /localhost|127\.0\.0\.1/.test(response.url())) {
          errors.push(`${response.status()} ${response.url()}`);
        }
      });
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function openNotebook(page: Page) {
  await openVerifiedFileTreeDocument(
    page.locator(`[data-testid="file-tree-item"][data-entry-name="${NOTEBOOK}"]`)
  );
  await expect(page.getByTestId('table-grid')).toBeVisible();
  await expect(page.locator('.ProseMirror')).toContainText('Notebook text stays intact.');
  return page.getByTestId('table-grid');
}

function cell(page: Page, row: number, col: number) {
  return page.getByTestId('table-grid').locator(`[data-cell-position="${row},${col}"]`);
}

async function drag(page: Page, start: Locator, end: Locator) {
  await start.scrollIntoViewIfNeeded();
  const from = await start.boundingBox();
  const to = await end.boundingBox();
  if (!from || !to) throw new Error('Table drag targets must be laid out');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
}

function savedTable(workspace: TableWorkspace): TableData {
  const markdown = readFileSync(workspace.markdownPath, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((path) => [
      path,
      readFileSync(join(dirname(workspace.markdownPath), path), 'utf8'),
    ])
  );
  const notebook = parseNotebookMarkdown({ markdown, payloads });
  const table = notebook.content.content?.find((node) => node.attrs?.refId === 'interaction-table');
  if (!table?.attrs?.data) throw new Error('Saved notebook must contain the table');
  return table.attrs.data as TableData;
}

test('@tripwire column letters select complete columns and copy through the native clipboard', async ({
  page,
  nativeCopy,
}) => {
  const grid = await openNotebook(page);
  await drag(
    page,
    grid.getByTestId('table-column-header-A'),
    grid.getByTestId('table-column-header-C')
  );
  for (const letter of ['A', 'B', 'C']) {
    await expect(grid.getByTestId(`table-column-header-${letter}`)).toHaveAttribute(
      'aria-selected',
      'true'
    );
  }
  await expect(grid.getByTestId('table-column-header-D')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.locator('[data-cell-position][data-table-selected="true"]')).toHaveCount(
    VALUES.length * 3
  );
  await nativeCopy(VALUES.map((row) => row.slice(0, 3).join('\t')).join('\n'));
});

test('label drags include only the touched labels and body rows in either direction', async ({
  page,
  nativeCopy,
}) => {
  const grid = await openNotebook(page);
  const firstLabel = grid.getByTestId('table-column-label-0');
  const thirdLabel = grid.getByTestId('table-column-label-2');
  const labels = LABELS.slice(0, 3).join('\t');

  await drag(page, thirdLabel, firstLabel);
  await nativeCopy(labels);
  await expect(grid.locator('[data-cell-position][data-table-selected="true"]')).toHaveCount(0);
  for (const col of [0, 1, 2]) {
    await expect(grid.getByTestId(`table-column-label-cell-${col}`)).toHaveAttribute(
      'aria-selected',
      'true'
    );
  }
  for (const letter of ['A', 'B', 'C', 'D']) {
    await expect(grid.getByTestId(`table-column-header-${letter}`)).not.toHaveAttribute(
      'aria-selected',
      'true'
    );
  }

  await drag(page, firstLabel, cell(page, 1, 2));
  await expect(grid.locator('[data-cell-position][data-table-selected="true"]')).toHaveCount(6);
  const labelsAndRows = [
    labels,
    ...VALUES.slice(0, 2).map((row) => row.slice(0, 3).join('\t')),
  ].join('\n');
  await nativeCopy(labelsAndRows);

  await drag(page, cell(page, 1, 2), firstLabel);
  await expect(grid.locator('[data-cell-position][data-table-selected="true"]')).toHaveCount(6);
  await nativeCopy(labelsAndRows);
});

async function expectFocus(page: Page, row: number, col: number) {
  await expect(cell(page, row, col).getByTestId('cell-focus-ring')).toHaveCount(1);
  await expect(page.getByLabel('Table keyboard navigation')).toBeFocused();
}

test('keyboard navigation, Enter, F2, typing and Escape preserve the notebook and saved values', async ({
  page,
  workspace,
}) => {
  await openNotebook(page);
  await cell(page, 0, 0).click();
  for (const [key, row, col] of [
    ['ArrowDown', 1, 0],
    ['ArrowRight', 1, 1],
    ['ArrowUp', 0, 1],
    ['ArrowLeft', 0, 0],
    ['Tab', 0, 1],
    ['Shift+Tab', 0, 0],
  ] as const) {
    await page.keyboard.press(key);
    await expectFocus(page, row, col);
  }

  for (const key of ['Enter', 'F2']) {
    await page.keyboard.press(key);
    const editor = cell(page, 0, 0).locator('input');
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('sample-1');
    await editor.fill(`cancelled-${key}`);
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(cell(page, 0, 0)).toHaveText('sample-1');
    await expectFocus(page, 0, 0);
  }

  await page.keyboard.type('replacement');
  await expect(cell(page, 0, 0).locator('input')).toHaveValue('replacement');
  await page.keyboard.press('Enter');
  await expect(cell(page, 0, 0)).toHaveText('replacement');
  await expect.poll(() => savedTable(workspace).cells?.[0][0].value).toBe('replacement');
  await expect(page.locator('.ProseMirror')).toContainText('Notebook text stays intact.');
  await expect(page.locator('.ProseMirror')).not.toContainText('cancelled-');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cell-focus-ring')).toHaveCount(0);
});

test('select-all, Delete, undo and redo change table cells without deleting notebook text', async ({
  page,
  workspace,
}) => {
  const grid = await openNotebook(page);
  await cell(page, 0, 0).click();
  await page.keyboard.press(`${MODIFIER}+a`);
  await expect(grid.locator('[data-cell-position][data-table-selected="true"]')).toHaveCount(
    VALUES.length * LABELS.length
  );
  await page.keyboard.press('Delete');
  await expect(cell(page, 0, 0)).toHaveText('');
  await expect(cell(page, 3, 1)).toHaveText('');
  await expect(page.locator('.ProseMirror')).toContainText('Notebook text stays intact.');
  await expect
    .poll(() =>
      savedTable(workspace)
        .cells?.flat()
        .every((item) => item.value === '')
    )
    .toBe(true);

  await page.keyboard.press(`${MODIFIER}+z`);
  await expect(cell(page, 0, 0)).toHaveText('sample-1');
  await expect(cell(page, 3, 1)).toHaveText('40');
  await expect
    .poll(() => savedTable(workspace).cells?.map((row) => row.map((item) => item.value)))
    .toEqual(VALUES);

  await page.keyboard.press(`${MODIFIER}+Shift+z`);
  await expect(cell(page, 0, 0)).toHaveText('');
  await expect(cell(page, 3, 1)).toHaveText('');
  await expect
    .poll(() =>
      savedTable(workspace)
        .cells?.flat()
        .every((item) => item.value === '')
    )
    .toBe(true);
  await page.keyboard.press(`${MODIFIER}+z`);
  await expect(cell(page, 3, 1)).toHaveText('40');
});

for (const acceptKey of ['Tab', 'Enter']) {
  test(`formula autocomplete accepts ${acceptKey}, picks cells and ranges, and saves the computed result`, async ({
    page,
    workspace,
  }) => {
    await openNotebook(page);
    await cell(page, 0, 3).dblclick();
    const editor = cell(page, 0, 3).locator('input');
    await page.keyboard.type('=su');
    await expect(page.locator('.formula-autocomplete-dropdown')).toBeVisible();
    await page.keyboard.press(acceptKey);
    await expect(editor).toHaveValue('=SUM(');
    await expect(editor).toBeFocused();
    await cell(page, 0, 1).click();
    await expect(editor).toHaveValue('=SUM(B1');
    await expect(editor).toBeFocused();
    await page.keyboard.type(',');
    await cell(page, 1, 1).click();
    await expect(editor).toHaveValue('=SUM(B1,B2');
    await expect(editor).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cell(page, 0, 3)).toHaveText('30');

    await cell(page, 1, 3).dblclick();
    const rangeEditor = cell(page, 1, 3).locator('input');
    await page.keyboard.type('=SUM(');
    await drag(page, cell(page, 0, 1), cell(page, 2, 1));
    await expect(rangeEditor).toHaveValue('=SUM(B1:B3');
    await expect(rangeEditor).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cell(page, 1, 3)).toHaveText('60');
    await expect.poll(() => savedTable(workspace).cells?.[1][3].value).toBe('=SUM(B1:B3)');
    await cell(page, 1, 3).dblclick();
    await expect(rangeEditor).toHaveValue('=SUM(B1:B3)');
    await page.keyboard.press('Escape');
  });
}

test('arithmetic reference picking preserves the operator and computes the saved formula', async ({
  page,
  workspace,
}) => {
  await openNotebook(page);
  await cell(page, 2, 3).dblclick();
  const editor = cell(page, 2, 3).locator('input');
  await page.keyboard.type('=');
  await cell(page, 0, 1).click();
  await expect(editor).toHaveValue('=B1');
  await expect(editor).toBeFocused();
  await page.keyboard.type('+');
  await cell(page, 1, 1).click();
  await expect(editor).toHaveValue('=B1+B2');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(cell(page, 2, 3)).toHaveText('30');
  await expect.poll(() => savedTable(workspace).cells?.[2][3].value).toBe('=B1+B2');
});

test('quoted parentheses in formulas persist through a real Electron restart', async ({
  page,
  workspace,
  relaunchElectron,
  workflowErrors,
}) => {
  test.setTimeout(120_000);
  await openNotebook(page);
  for (const [row, formula, result] of [
    [0, '=LEN("a)b")', '3'],
    [1, '=CONCAT("Sample (A)","-1")', 'Sample (A)-1'],
  ] as const) {
    await cell(page, row, 3).dblclick();
    await page.keyboard.type(formula);
    await page.keyboard.press('Enter');
    await expect(cell(page, row, 3)).toHaveText(result);
    await expect.poll(() => savedTable(workspace).cells?.[row][3].value).toBe(formula);
  }
  await expect.poll(() => readFileSync(workspace.markdownPath, 'utf8')).toContain('=LEN("a)b")');
  const reopened = await relaunchElectron();
  reopened.on('pageerror', (error) => workflowErrors.push(error.message));
  await openNotebook(reopened);
  await expect(cell(reopened, 0, 3)).toHaveText('3');
  await expect(cell(reopened, 1, 3)).toHaveText('Sample (A)-1');
  await cell(reopened, 1, 3).dblclick();
  await expect(cell(reopened, 1, 3).locator('input')).toHaveValue('=CONCAT("Sample (A)","-1")');
  await reopened.keyboard.press('Escape');
});

test('double-clicking the column resize handle fits the visible text and saves the width', async ({
  page,
  workspace,
}) => {
  const grid = await openNotebook(page);
  const longValue = 'A sample description that needs a wider column';
  await cell(page, 0, 0).dblclick();
  await page.keyboard.type(longValue);
  await page.keyboard.press('Enter');
  const header = grid.getByTestId('table-column-header-A');
  const widthBefore = (await header.boundingBox())?.width;
  if (!widthBefore) throw new Error('Column must have a measurable width');
  await header.locator('[data-column-resize-handle]').dblclick();
  await expect
    .poll(async () => (await header.boundingBox())?.width ?? 0)
    .toBeGreaterThan(widthBefore);
  await expect
    .poll(() => savedTable(workspace).columnWidths?.[0] ?? 0)
    .toBeGreaterThan(widthBefore);
  await expect
    .poll(() =>
      cell(page, 0, 0)
        .locator('.truncate')
        .evaluate((element) => element.scrollWidth <= element.clientWidth)
    )
    .toBe(true);
  await expect(cell(page, 0, 0)).toHaveText(longValue);
});

async function layoutBox(locator: Locator) {
  const value = await locator.boundingBox();
  if (!value) throw new Error('Element must be laid out to measure it');
  return value;
}

function cellFrame(page: Page, row: number, col: number) {
  return cell(page, row, col).locator('xpath=ancestor::td[1]');
}

test('the selection outline traces the whole cell when a wrapped neighbour makes the row tall', async ({
  page,
}) => {
  await openNotebook(page);
  const wrapped = cell(page, WRAPPED_ROW, WRAPPED_COL);
  const shortCellInTallRow = cell(page, WRAPPED_ROW, 1);

  await expect(wrapped.locator('.whitespace-pre-wrap')).toHaveCount(1);
  await expect(wrapped).toContainText('Elute in 30 uL');

  await shortCellInTallRow.scrollIntoViewIfNeeded();
  const shortRow = await layoutBox(cellFrame(page, 0, 1));
  const tallRow = await layoutBox(cellFrame(page, WRAPPED_ROW, 1));

  expect(tallRow.height).toBeGreaterThan(shortRow.height * 3);

  await shortCellInTallRow.click();
  await expectFocus(page, WRAPPED_ROW, 1);
  const ring = await layoutBox(cell(page, WRAPPED_ROW, 1).getByTestId('cell-focus-ring'));
  const frame = await layoutBox(cellFrame(page, WRAPPED_ROW, 1));

  expect(ring.height).toBeGreaterThanOrEqual(frame.height);
  expect(ring.height).toBeLessThanOrEqual(frame.height + 6);
  expect(ring.y).toBeLessThanOrEqual(frame.y + 0.5);
  expect(ring.y + ring.height).toBeGreaterThanOrEqual(frame.y + frame.height - 0.5);

  await wrapped.click();
  await expectFocus(page, WRAPPED_ROW, WRAPPED_COL);
  const wrappedRing = await layoutBox(wrapped.getByTestId('cell-focus-ring'));
  const wrappedFrame = await layoutBox(cellFrame(page, WRAPPED_ROW, WRAPPED_COL));
  expect(wrappedRing.height).toBeGreaterThanOrEqual(wrappedFrame.height);

  await cell(page, 0, 1).click();
  await expectFocus(page, 0, 1);
  const shortRing = await layoutBox(cell(page, 0, 1).getByTestId('cell-focus-ring'));
  const shortFrame = await layoutBox(cellFrame(page, 0, 1));
  expect(shortRing.height).toBeGreaterThanOrEqual(shortFrame.height);
  expect(shortRing.height).toBeLessThanOrEqual(shortFrame.height + 6);
});

test('current native HTML paste wins retained copy and applies as one saved undo operation', async ({
  page,
  workspace,
  nativeCopy,
  nativePaste,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  await openNotebook(page);
  await cell(page, 0, 0).click();
  await nativeCopy('sample-1');
  await cell(page, 0, 2).click();
  await nativePaste(
    'plain fallback',
    '<table><tr><td>native HTML A</td><td>native HTML B</td></tr></table>'
  );
  await expect(cell(page, 0, 2)).toHaveText('native HTML A');
  await expect(cell(page, 0, 3)).toHaveText('native HTML B');
  await expect(cell(page, 0, 0)).toHaveText('sample-1');
  await expect
    .poll(() =>
      savedTable(workspace)
        .cells?.[0].slice(2)
        .map((entry) => entry.value)
    )
    .toEqual(['native HTML A', 'native HTML B']);
  await page.keyboard.press(`${MODIFIER}+z`);
  await expect(cell(page, 0, 2)).toHaveText('control');
  await expect(cell(page, 0, 3)).toBeEmpty();
  await page.keyboard.press(`${MODIFIER}+Shift+z`);
  await expect(cell(page, 0, 3)).toHaveText('native HTML B');
  await cell(page, 1, 2).click();
  await nativePaste('=CONCAT("B1",B1)\t=SUM(B1:B2)');
  await expect(cell(page, 1, 2)).toHaveText('B110');
  await expect(cell(page, 1, 3)).toHaveText('30');
  await expect
    .poll(() =>
      savedTable(workspace)
        .cells?.[1].slice(2)
        .map((entry) => entry.value)
    )
    .toEqual(['=CONCAT("B1",B1)', '=SUM(B1:B2)']);
  const reopened = await relaunchElectron();
  await openNotebook(reopened);
  await expect(cell(reopened, 0, 2)).toHaveText('native HTML A');
  await expect(cell(reopened, 1, 3)).toHaveText('30');
  await cell(reopened, 1, 2).dblclick();
  await expect(cell(reopened, 1, 2).locator('input')).toHaveValue('=CONCAT("B1",B1)');
  await reopened.keyboard.press('Escape');
});

test('native fill relocates mixed references and preserves quoted text through restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  await openNotebook(page);
  for (const [formula, expectedRaw, expectedValues] of [
    ['=$B1+B$1', ['=$B1+B$1', '=$B2+B$1', '=$B3+B$1'], ['20', '30', '40']],
    [
      '=CONCAT("B1",B1)',
      ['=CONCAT("B1",B1)', '=CONCAT("B1",B2)', '=CONCAT("B1",B3)'],
      ['B110', 'B120', 'B130'],
    ],
  ] as const) {
    await cell(page, 0, 3).dblclick();
    await expect(cell(page, 0, 3).locator('input')).toBeFocused();
    await page.keyboard.type(formula);
    await expect(cell(page, 0, 3).locator('input')).toHaveValue(formula);
    await page.keyboard.press('Enter');
    await expect(cell(page, 0, 3).locator('input')).toHaveCount(0);
    await expect(cell(page, 0, 3)).toHaveText(expectedValues[0]);
    await cell(page, 0, 3).click();
    await drag(
      page,
      cell(page, 0, 3).getByTitle('Drag to fill, double-click to auto-fill'),
      cell(page, 2, 3)
    );
    for (const [row, value] of expectedValues.entries())
      await expect(cell(page, row, 3)).toHaveText(value);
    await expect
      .poll(() =>
        savedTable(workspace)
          .cells?.slice(0, 3)
          .map((row) => row[3].value)
      )
      .toEqual(expectedRaw);
  }
  const reopened = await relaunchElectron();
  await openNotebook(reopened);
  await expect(cell(reopened, 2, 3)).toHaveText('B130');
  await cell(reopened, 2, 3).dblclick();
  await expect(cell(reopened, 2, 3).locator('input')).toHaveValue('=CONCAT("B1",B3)');
  await reopened.keyboard.press('Escape');
});

test('native row and column structure changes keep one-step history and saved labels', async ({
  page,
  workspace,
}) => {
  await openNotebook(page);
  await cell(page, 0, 0).click();
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await expect.poll(() => savedTable(workspace).cells?.length).toBe(6);
  await cell(page, 0, 0).click();
  await page.keyboard.press(`${MODIFIER}+z`);
  await expect.poll(() => savedTable(workspace).cells?.length).toBe(5);
  await page.getByRole('button', { name: 'Add column', exact: true }).click();
  await expect.poll(() => savedTable(workspace).cells?.[0].length).toBe(5);
  await cell(page, 0, 0).click();
  await page.keyboard.press(`${MODIFIER}+z`);
  await expect.poll(() => savedTable(workspace).cells?.[0].length).toBe(4);
  expect(savedTable(workspace).columnLabels).toEqual(LABELS);
  expect(savedTable(workspace).cells?.map((row) => row.map((entry) => entry.value))).toEqual(
    VALUES
  );
});

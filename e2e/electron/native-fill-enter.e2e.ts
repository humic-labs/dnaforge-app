// @electron-lane linux
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Page } from '@playwright/test';

import { serializeNotebookMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';
import type { Cell, TableData } from '../../apps/desktop/src/features/page/embeds/table/types';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { dblclickOpenableFileTreeRow } from './helpers/openable-workspace-sequence';

const NOTEBOOK = 'Table interactions';
const FORMULA = '=$B1+B$1';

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

const test = base.extend<{ workspace: TestWorkspace; workflowErrors: string[] }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'native-fill-enter' });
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
    writeFileSync(join(root, markdownFileName), serialized.markdown);
    for (const payload of serialized.payloads) {
      const payloadPath = join(root, payload.relativePath);
      mkdirSync(dirname(payloadPath), { recursive: true });
      writeFileSync(payloadPath, payload.content);
    }
    workspace.git('add .');
    workspace.git('commit -m "Seed current-format table notebook"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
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

function cell(page: Page, row: number, col: number) {
  return page.getByTestId('table-grid').locator(`[data-cell-position="${row},${col}"]`);
}

test('Enter commits a mixed-reference formula and closes the cell editor', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await dblclickOpenableFileTreeRow(
    page.locator(`[data-testid="file-tree-item"][data-entry-name="${NOTEBOOK}"]`)
  );
  await expect(page.getByTestId('table-grid')).toBeVisible();
  await expect(page.locator('.ProseMirror')).toContainText('Notebook text stays intact.');
  const editor = cell(page, 0, 3).locator('input');
  await cell(page, 0, 3).dblclick();
  await expect(editor).toBeFocused();
  await page.keyboard.type('=');
  await expect(page.locator('.formula-autocomplete-dropdown')).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter') return;
        const input = document.querySelector('[data-cell-position="0,3"] input');
        (window as Window & { __e2e5266EnterValue?: string | null }).__e2e5266EnterValue =
          input instanceof HTMLInputElement ? input.value : null;
      },
      true
    );
  });
  const session = await page.context().newCDPSession(page);
  const pending: Promise<unknown>[] = [];
  const sendKey = (event: Record<string, unknown>) => {
    pending.push(session.send('Input.dispatchKeyEvent', event));
  };
  for (const character of FORMULA.slice(1)) {
    sendKey({ type: 'keyDown', key: character, text: character, unmodifiedText: character });
    sendKey({ type: 'keyUp', key: character });
  }
  sendKey({
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  sendKey({
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  await Promise.all(pending);
  try {
    await expect(editor).toHaveCount(0);
  } catch (error) {
    await test.info().attach('after-enter', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await test.info().attach('cell-editor', {
      body: JSON.stringify({
        inputCount: await editor.count(),
        inputValue: (await editor.count()) > 0 ? await editor.inputValue() : null,
        valueAtEnter: await page.evaluate(
          () =>
            (window as Window & { __e2e5266EnterValue?: string | null }).__e2e5266EnterValue ?? null
        ),
        active: await page.evaluate(() => {
          const active = document.activeElement;
          return {
            tag: active?.tagName ?? null,
            className: active instanceof Element ? active.className : null,
            label: active?.getAttribute('aria-label') ?? null,
          };
        }),
      }),
      contentType: 'application/json',
    });
    throw error;
  }
  await expect(cell(page, 0, 3)).toHaveText('20');
});

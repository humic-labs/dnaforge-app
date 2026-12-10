// @electron-lane linux
import {
  openTableFind,
  expectLabelHeadersSelectableWithoutLetters,
  expectAllDataRowsBodyDragDoesNotSelectColumnLetters,
  expectCompactTableHeaderRows,
  expectToolbarActionsAlignedToTitleRow,
} from '../helpers/tabular-grid';
import { copyFileSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import type { Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { sweepSpreadsheetHover } from '../helpers/spreadsheet-hover';

const REPO_TABULAR_FIXTURES_DIR = resolve(__dirname, '../../test-fixtures/tabular');
const REPO_NCBI_GENE_FIXTURES_DIR = join(REPO_TABULAR_FIXTURES_DIR, 'ncbi-gene');

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'tabular-file-viewer' });
    writeFileSync(
      join(ws.dir, 'quoted-samples.csv'),
      'sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n',
      'utf-8'
    );
    writeFileSync(
      join(ws.dir, 'reads.tsv'),
      'read\tsequence\tnote\nr1\tACGT\tcomma, inside\nr2\tTGCA\tok\n',
      'utf-8'
    );
    writeFileSync(
      join(ws.dir, 'sample-metadata.csv'),
      readFileSync(join(REPO_TABULAR_FIXTURES_DIR, 'sample-metadata.csv'), 'utf-8'),
      'utf-8'
    );
    copyFileSync(
      join(REPO_NCBI_GENE_FIXTURES_DIR, 'homo_sapiens.gene_info.tsv'),
      join(ws.dir, 'homo_sapiens.gene_info.tsv')
    );
    writeFileSync(join(ws.dir, 'bad.csv'), 'sample,notes\nA1,"unterminated\nA2,ok\n', 'utf-8');
    ws.git('add quoted-samples.csv reads.tsv sample-metadata.csv bad.csv');
    ws.git('commit -m "Add tabular fixtures"');
    await use(ws);
    ws.cleanup();
  },
});

async function openFromTree(page: Page, filename: string) {
  const item = page.locator('[data-testid="file-tree-item"]').filter({ hasText: filename });
  await expect(item).toBeVisible({ timeout: 15000 });
  await item.dblclick();
}

test('rapid spreadsheet hover has one immediate paint owner', async ({ page }) => {
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /TabularFileViewer|TableGrid|Unhandled/i.test(message.text())
    ) {
      runtimeErrors.push(`console: ${message.text()}`);
    }
  });

  await openFromTree(page, 'quoted-samples.csv');
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible({ timeout: 15_000 });

  const snapshot = await sweepSpreadsheetHover(page, grid);

  expect(snapshot.changedCells).toEqual([snapshot.finalPosition]);
  expect(snapshot.changedRows).toEqual([]);
  expect(snapshot.hoveredCells).toEqual([snapshot.finalPosition]);
  expect(snapshot.finalTransitionProperty).toBe('none');
  expect(snapshot.transitionedCells).toEqual([]);
  expect(snapshot.animatedCells).toEqual([]);
  expect(runtimeErrors).toEqual([]);

  const finalCell = grid.locator(`[data-cell-position="${snapshot.finalPosition}"]`);
  await finalCell.click();
  await expect(finalCell).toHaveAttribute('data-table-selected', 'true');
});

test('CSV opens in a file-backed editable table tab and saves values', async ({
  page,
  workspace,
}) => {
  test.skip(
    true,
    'known issue: tabular-file-viewer CSV test crashes the Electron renderer (page/context closed) — E2E-1155. LINUX-ONLY, established 2026-07-30: it does NOT reproduce on macOS (5/5 clean automated runs on a current build, plus a hand-driven run through the tabularCsvCrashRepro DevPanel preset), but it still dies on the Linux CI runner (e2e-electron run 30588438953, all 3 attempts). The crash also moved EARLIER than the original report — it now dies on the first-row-headers toggle click at line ~321, not the cell click at ~330. Unskip when E2E-1155 fixes the Linux renderer crash; reproduce on Linux, not a Mac.'
  );
  const failures: string[] = [];
  page.on('pageerror', (err) => failures.push(`pageerror: ${err.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && /\[TabularFileViewerTab\]|Unhandled/i.test(message.text())) {
      failures.push(`${message.type()}: ${message.text()}`);
    }
  });

  await openFromTree(page, 'quoted-samples.csv');

  await expect(page.locator('[role="tab"][data-tab-type="table"]')).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('tabular-file-toolbar')).toHaveClass(/(^| )bg-bg( |$)/);
  await expect(page.getByTestId('tabular-file-toolbar')).not.toHaveClass(/(^| )bg-bg-subtle( |$)/);
  await expectToolbarActionsAlignedToTitleRow(page);
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible();
  const lettersRow = grid.getByTestId('table-column-letters-row');
  const labelsRow = grid.getByTestId('table-column-labels-row');
  const body = grid.locator('tbody');
  const firstRowHeadersToggle = page.getByRole('switch', { name: /first row/i });
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'true');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(lettersRow.getByText(/^B$/)).toBeVisible();
  await expect(labelsRow.getByText('sample')).toBeVisible();
  await expect(labelsRow.getByText('condition')).toBeVisible();
  await expectCompactTableHeaderRows(page);
  await expect(lettersRow.getByText('sample')).toHaveCount(0);
  await expect(body.getByText('sample')).toHaveCount(0);
  await expectLabelHeadersSelectableWithoutLetters(page);
  await expectAllDataRowsBodyDragDoesNotSelectColumnLetters(page);
  await grid.getByTestId('table-column-label-0').dblclick();
  const labelEditor = grid.getByTestId('table-column-label-input-0');
  await expect(labelEditor).toBeVisible();
  await labelEditor.fill('sample_id');
  await labelEditor.press('Enter');
  await expect(grid.getByTestId('table-column-labels-row').getByText('sample_id')).toBeVisible();
  await expect(page.getByText('unsaved')).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toBeVisible();
  await page.getByRole('button', { name: /^Save$/ }).click();
  await expect(page.getByText('saved')).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  expect(readFileSync(join(workspace.dir, 'quoted-samples.csv'), 'utf-8')).toContain(
    'sample_id,condition,notes'
  );
  await expect(grid.getByText('alpha, beta')).toBeVisible();
  await expect(page.getByText('editable values')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Save$/ })).toBeDisabled();

  const searchInput = await openTableFind(page);
  await searchInput.fill('treated');
  await expect(grid.getByText('treated')).toBeVisible();
  await expect(grid.getByText('control')).toHaveCount(0);
  await expect(page.getByTestId('table-search-count')).toContainText('1/2');
  await searchInput.fill('');
  await page.getByRole('button', { name: 'Close find' }).click();
  await expect(page.getByTestId('table-search-popover')).toHaveCount(0);

  await firstRowHeadersToggle.click();
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'false');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row')).toHaveCount(0);
  await expect(body.getByText('sample_id')).toBeVisible();
  await expect(page.getByText(/3 rows/)).toBeVisible();
  await expect(page.getByText('unsaved')).toHaveCount(0);

  await firstRowHeadersToggle.click();
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'true');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row').getByText('sample_id')).toBeVisible();
  await expect(body.getByText('sample_id')).toHaveCount(0);
  await expect(page.getByText(/2 data rows/)).toBeVisible();

  const conditionCell = grid.locator('[data-cell-position="0,1"]');
  await expect(conditionCell).toContainText('control');
  await conditionCell.click();
  await expect(page.locator('.table-focus-sink')).toBeFocused();
  await page.keyboard.press('Enter');
  const editor = page.locator(
    '[data-testid="tabular-file-grid"] input[type="text"]:not(.table-focus-sink)'
  );
  await expect(editor).toBeVisible();
  await editor.fill('edited');
  await editor.press('Enter');
  await expect(page.getByText('unsaved')).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toBeVisible();
  await page.getByRole('button', { name: /^Save$/ }).click();
  await expect(page.getByText('saved')).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  const savedCsv = readFileSync(join(workspace.dir, 'quoted-samples.csv'), 'utf-8');
  expect(savedCsv).toContain('sample_id,condition,notes');
  expect(savedCsv).toContain('A1,edited,"alpha, beta"');
  expect(failures).toEqual([]);
});

test('oversized NCBI Gene TSV opens as a streamed read-only table', async ({ page }) => {
  await openFromTree(page, 'homo_sapiens.gene_info.tsv');

  const viewer = page.getByTestId('tabular-file-viewer');
  await expect(viewer).toBeVisible({ timeout: 30000 });
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible();
  await expect(page.getByTestId('tabular-file-fallback')).toHaveCount(0);
  await expect(grid).toHaveAttribute('data-virtualized', 'true');
  await expect(viewer.getByText('read-only', { exact: true })).toBeVisible();
  await expect(viewer.getByText(/193,875 data rows x \d+ cols/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/showing first 1,000 rows/i)).toHaveCount(0);
  await expect(grid.getByTestId('table-column-letters-row').getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row').getByText('#tax_id')).toBeVisible();
  await expect(grid.getByText('A1BG').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Save$/ })).toHaveCount(0);
});

test('TSV uses tab delimiters and preserves commas inside cells', async ({ page }) => {
  await openFromTree(page, 'reads.tsv');

  await expect(page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 15000 });
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible();
  await expect(grid.getByText('read')).toBeVisible();
  await expect(grid.getByText('comma, inside')).toBeVisible();
  await expect(grid.getByText(/^comma$/)).toHaveCount(0);
});

test('malformed CSV offers raw text fallback instead of a misleading table', async ({ page }) => {
  await openFromTree(page, 'bad.csv');

  await expect(page.getByTestId('tabular-file-fallback')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/could not be parsed as a CSV table/i)).toBeVisible();

  await page.getByRole('button', { name: /open as text/i }).click();

  await expect(page.locator('[role="tab"][data-tab-type="text"]')).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByTestId('text-viewer-tab')).toBeVisible({ timeout: 15000 });
});

test('repository tabular fixture opens as a valid editable grid', async ({ page }) => {
  await openFromTree(page, 'sample-metadata.csv');

  await expect(page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('tabular-file-toolbar')).toHaveClass(/(^| )bg-bg( |$)/);
  await expect(page.getByTestId('tabular-file-toolbar')).not.toHaveClass(/(^| )bg-bg-subtle( |$)/);
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible();
  await expect(grid.getByText('sample_id')).toBeVisible();
  await expect(grid.getByText('SYN-001')).toBeVisible();
  await expect(page.getByText('editable values')).toHaveCount(0);
});

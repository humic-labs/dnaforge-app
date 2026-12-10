import {
  openTableFind,
  expectLabelHeadersSelectableWithoutLetters,
  expectAllDataRowsBodyDragDoesNotSelectColumnLetters,
  expectCompactTableHeaderRows,
  expectToolbarActionsAlignedToTitleRow,
} from '../helpers/tabular-grid';
import { test, expect, ensureWorkspaceSelected, type Page } from './base-fixtures';

type FileBackedTabType = 'table' | 'text';

const WORKSPACE = '/mock/test/workspace';

async function openMockFileBackedTab(
  page: Page,
  options: {
    path: string;
    content: string;
    type: FileBackedTabType;
    label?: string;
  }
): Promise<void> {
  await ensureWorkspaceSelected(page);
  await page.evaluate(({ path, content, type, label }) => {
    const mockUtils = window.__mockUtils;
    if (!mockUtils?.setMockFileContent) throw new Error('__mockUtils.setMockFileContent missing');
    mockUtils.setMockFileContent(path, content);

    const store = window.__canvasStore as
      | {
          setState: (state: unknown) => void;
        }
      | undefined;
    if (!store) throw new Error('__canvasStore missing');

    const tabId = `e2e-1080-${type}-${path.split('/').pop() ?? 'file'}`;
    store.setState({
      panels: {
        main: {
          id: 'main',
          tabs: [
            {
              id: tabId,
              type,
              entityId: path,
              label: label ?? path.split('/').pop() ?? 'file',
              loadStatus: 'loaded',
            },
          ],
          activeTabId: tabId,
        },
      },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
      oversizeScanComplete: true,
    });
  }, options);
}

function makeLargeFastqPreviewSource(targetBytes: number): string {
  const sequence = 'ACGT'.repeat(25);
  const quality = 'I'.repeat(sequence.length);
  const chunks: string[] = [];
  let size = 0;

  for (let i = 0; size < targetBytes; i++) {
    const record = `@read_${String(i).padStart(6, '0')}\n${sequence}\n+\n${quality}\n`;
    chunks.push(record);
    size += record.length;
  }

  return chunks.join('');
}

test('@evidence CSV file-backed table edits and saves cell values', async ({ desktopPage }) => {
  const path = `${WORKSPACE}/e2e-1079-quoted-samples.csv`;
  await openMockFileBackedTab(desktopPage, {
    path,
    type: 'table',
    content: 'sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n',
  });

  await expect(desktopPage.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 10_000 });
  await expect(desktopPage.getByTestId('tabular-file-toolbar')).toHaveClass(/(^| )bg-bg( |$)/);
  await expect(desktopPage.getByTestId('tabular-file-toolbar')).not.toHaveClass(
    /(^| )bg-bg-subtle( |$)/
  );
  await expectToolbarActionsAlignedToTitleRow(desktopPage);
  const grid = desktopPage.getByTestId('table-grid');
  await expect(grid).toBeVisible();
  const lettersRow = grid.getByTestId('table-column-letters-row');
  const labelsRow = grid.getByTestId('table-column-labels-row');
  const body = grid.locator('tbody');
  const firstRowHeadersToggle = desktopPage.getByRole('switch', { name: /first row/i });
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'true');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(lettersRow.getByText(/^B$/)).toBeVisible();
  await expect(labelsRow.getByText('sample')).toBeVisible();
  await expect(labelsRow.getByText('condition')).toBeVisible();
  await expectCompactTableHeaderRows(desktopPage);
  await expect(lettersRow.getByText('sample')).toHaveCount(0);
  await expect(body.getByText('sample')).toHaveCount(0);
  await expectLabelHeadersSelectableWithoutLetters(desktopPage);
  await expectAllDataRowsBodyDragDoesNotSelectColumnLetters(desktopPage);
  await grid.getByTestId('table-column-label-0').dblclick();
  const labelEditor = grid.getByTestId('table-column-label-input-0');
  await expect(labelEditor).toBeVisible();
  await labelEditor.fill('sample_id');
  await labelEditor.press('Enter');
  await expect(grid.getByTestId('table-column-labels-row').getByText('sample_id')).toBeVisible();
  await expect(desktopPage.getByText('unsaved')).toBeVisible();
  await expect(desktopPage.locator('[data-tab-dirty="true"]')).toBeVisible();
  await desktopPage.getByRole('button', { name: /^Save$/ }).click();
  await expect(desktopPage.getByText('saved')).toBeVisible();
  await expect(desktopPage.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  await expect
    .poll(() =>
      desktopPage.evaluate((p) => window.__mockUtils?.getMockFileContent(p) ?? null, path)
    )
    .toContain('sample_id,condition,notes');
  await expect(grid.getByText('alpha, beta')).toBeVisible();
  await expect(desktopPage.getByText('editable values')).toHaveCount(0);
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);

  const searchInput = await openTableFind(desktopPage);
  await searchInput.fill('treated');
  await expect(grid.getByText('treated')).toBeVisible();
  await expect(grid.getByText('control')).toHaveCount(0);
  await expect(desktopPage.getByTestId('table-search-count')).toContainText('1/2');
  await searchInput.fill('');

  await firstRowHeadersToggle.click();
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'false');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row')).toHaveCount(0);
  await expect(body.getByText('sample_id')).toBeVisible();
  await expect(desktopPage.getByText(/3 rows/)).toBeVisible();
  await firstRowHeadersToggle.click();
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'true');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row').getByText('sample_id')).toBeVisible();
  await expect(body.getByText('sample_id')).toHaveCount(0);

  await grid.getByText('control').dblclick();
  const editor = desktopPage.locator(
    '[data-testid="tabular-file-grid"] input[type="text"]:not(.table-focus-sink)'
  );
  await expect(editor).toBeVisible();
  await editor.fill('edited');
  await editor.press('Enter');
  await expect(desktopPage.getByText('unsaved')).toBeVisible();
  await expect(desktopPage.locator('[data-tab-dirty="true"]')).toBeVisible();
  await desktopPage.getByRole('button', { name: /^Save$/ }).click();
  await expect(desktopPage.getByText('saved')).toBeVisible();
  await expect(desktopPage.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  await expect
    .poll(() =>
      desktopPage.evaluate((p) => window.__mockUtils?.getMockFileContent(p) ?? null, path)
    )
    .toContain('sample_id,condition,notes\nA1,edited,"alpha, beta"');
});

test('@evidence malformed CSV exposes raw text fallback', async ({ desktopPage }) => {
  await openMockFileBackedTab(desktopPage, {
    path: `${WORKSPACE}/e2e-1079-bad.csv`,
    type: 'table',
    content: 'sample,notes\nA1,"unterminated\nA2,ok\n',
  });

  await expect(desktopPage.getByTestId('tabular-file-fallback')).toBeVisible({ timeout: 10_000 });
  await expect(desktopPage.getByText(/could not be parsed as a CSV table/i)).toBeVisible();

  await desktopPage.getByRole('button', { name: /open as text/i }).click();

  await expect(desktopPage.getByTestId('text-viewer-tab')).toBeVisible({ timeout: 10_000 });
  await expect(desktopPage.locator('[role="tab"][data-tab-type="text"]')).toBeVisible();
});

test('@evidence large text-like file renders bounded preview without CodeMirror', async ({
  desktopPage,
}) => {
  await openMockFileBackedTab(desktopPage, {
    path: `${WORKSPACE}/e2e-1080-reads.fastq`,
    type: 'text',
    content: makeLargeFastqPreviewSource(3 * 1024 * 1024),
  });

  const preview = desktopPage.getByTestId('large-text-preview');
  await expect(preview).toBeVisible({ timeout: 10_000 });
  await expect(preview.getByText('e2e-1080-reads.fastq')).toBeVisible();
  await expect(desktopPage.getByText(/@read_000000/)).toBeVisible();
  await expect(desktopPage.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
});

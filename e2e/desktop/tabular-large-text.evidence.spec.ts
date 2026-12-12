import { editableCsv, editAndSaveCsv } from '../helpers/tabular-grid';
import { test, expect } from './base-fixtures';
import { openBrowserTableFixture } from './helpers/browser-table-file';

test('@evidence CSV file-backed table edits and saves cell values', async ({ desktopPage }) => {
  const path = await openBrowserTableFixture(desktopPage, 'quoted-samples.csv', editableCsv);
  await editAndSaveCsv(
    desktopPage,
    () =>
      desktopPage.evaluate((path) => window.__mockUtils!.getMockFileContent(path) ?? null, path),
    'double-click'
  );
});

test('@evidence malformed CSV exposes raw text fallback', async ({ desktopPage }) => {
  await openBrowserTableFixture(desktopPage, 'bad.csv', 'sample,notes\nA1,"unterminated\nA2,ok\n');

  await expect(desktopPage.getByTestId('tabular-file-fallback')).toBeVisible({ timeout: 10_000 });
  await expect(desktopPage.getByText(/could not be parsed as a CSV table/i)).toBeVisible();

  await desktopPage.getByRole('button', { name: /open as text/i }).click();

  await expect(desktopPage.getByTestId('text-viewer-tab')).toBeVisible({ timeout: 10_000 });
  await expect(desktopPage.locator('[role="tab"][data-tab-type="text"]')).toBeVisible();
});

test('@evidence large text-like file renders bounded preview without CodeMirror', async ({
  desktopPage,
}) => {
  const line = 'Text preview fixture line.\n';
  await openBrowserTableFixture(
    desktopPage,
    'large-notes.txt',
    line.repeat(Math.ceil((3 * 1024 * 1024) / line.length))
  );

  const preview = desktopPage.getByTestId('large-text-preview');
  await expect(preview).toBeVisible({ timeout: 10_000 });
  await expect(preview.getByText('large-notes.txt')).toBeVisible();
  await expect(desktopPage.getByText(/Text preview fixture line/)).toBeVisible();
  await expect(desktopPage.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(desktopPage.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
});

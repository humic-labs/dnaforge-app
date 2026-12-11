// @electron-lane linux
import { test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const QUERY_SEQUENCE =
  'ATGACCATGATTACGGATTCACTGGCCGTCGTTTTACAACGTCGTGACTGGGAAAACCCTGGCGTTACCCAACTTAATCGCC';

test('a manifest-declared loose FASTA opens from the file tree as a sequence', async ({ page }) => {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
  );
  await page.evaluate(async (sequence) => {
    await (window as unknown as DesktopTestWindow).__scenarios.applyScenarioDev({
      workspace: {
        folders: [{ path: '/mock/declared-loose-open', name: 'Declared loose open' }],
      },
      files: {
        '/mock/declared-loose-open/query.fasta': `>query\n${sequence}\n`,
      },
    });
  }, QUERY_SEQUENCE);

  const row = page
    .locator('[data-testid="file-tree-item"][data-entry-path$="/query.fasta"]')
    .first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.dblclick();

  await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('no longer available in this project')).toHaveCount(0);
});

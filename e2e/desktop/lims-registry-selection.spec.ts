import { limsPrimerCsvImportScenario } from '../../apps/desktop/src/test/scenarios/lims';
import { test, expect } from './scenario-fixtures';

test('Registry marks the row represented by the open detail pane with the green accent state', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario(limsPrimerCsvImportScenario());
  await desktopPage.getByTestId('lims-button').click();
  await desktopPage.getByTestId('lims-registry-expand').click();

  const rows = desktopPage.locator('[data-testid^="lims-registry-row-"]');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(1);
  const selectedRow = rows.first();
  await selectedRow.click();
  await expect(desktopPage.getByTestId('lims-registry-preview')).toBeVisible();

  await expect(selectedRow).toHaveAttribute('aria-current', 'true');
  await expect(selectedRow).toHaveClass(/bg-accent\/15/);
  await expect(selectedRow).not.toHaveClass(/hover:bg-bg-muted/);
  await expect(rows.nth(1)).not.toHaveAttribute('aria-current');
});

test('@evidence Registry row selection keeps opening separate from Details', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario(limsPrimerCsvImportScenario());
  await desktopPage.getByTestId('lims-button').click();
  const compact = desktopPage.locator('[data-testid^="lims-registry-compact-row-"]').first();
  const rowId = (await compact.getAttribute('data-testid'))!.replace(
    'lims-registry-compact-row-',
    ''
  );
  await expect(compact.getByRole('button', { name: /^Open / })).toBeVisible();
  const before = await desktopPage.evaluate(() =>
    Object.values(window.__canvasStore.getState().panels)
      .flatMap((panel) => panel.tabs)
      .map((tab) => tab.id)
  );
  await compact.getByRole('button', { name: /^Show details for / }).click();
  const row = desktopPage.getByTestId(`lims-registry-row-${rowId}`);
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(desktopPage.getByTestId('lims-registry-preview')).toBeVisible();
  await expect(row.getByRole('button', { name: /^Open / })).toBeVisible();
  expect(
    await desktopPage.evaluate(() =>
      Object.values(window.__canvasStore.getState().panels)
        .flatMap((panel) => panel.tabs)
        .map((tab) => tab.id)
    )
  ).toEqual(before);
});

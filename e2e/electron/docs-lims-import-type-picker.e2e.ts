// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { openLimsRegistry } from './lims-shared';

test('Registry import chooser shows the four primary record types', async ({ page }) => {
  await openLimsRegistry(page);

  const addButton = page.getByTestId('lims-registry-add-button');
  await addButton.click();
  const picker = page.getByTestId('explorer-add-picker');
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitem', { name: 'More Registry types…', exact: true }).click();
  await page
    .getByRole('menu', { name: 'More Registry types… actions', exact: true })
    .getByRole('menuitem', { name: 'Import', exact: true })
    .click();

  const typeStep = page.getByTestId('lims-import-type-step');
  await expect(typeStep).toBeVisible();
  for (const [testId, label] of [
    ['lims-import-type-oligo', 'DNA oligos'],
    ['lims-import-type-rna_oligo', 'RNA oligos'],
    ['lims-import-type-strain', 'Strains'],
    ['lims-import-type-sequences', 'Sequences'],
  ] as const) {
    const choice = page.getByTestId(testId);
    await expect(choice).toBeVisible();
    await expect(choice).toContainText(label);
  }

  for (const unsupportedSubtype of ['genome', 'plasmid', 'chromosome']) {
    await expect(page.getByTestId(`lims-import-type-${unsupportedSubtype}`)).toHaveCount(0);
  }
});

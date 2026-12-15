import { expect, type Locator, type Page } from '@playwright/test';

export async function showStructureSequence(viewer: Locator): Promise<void> {
  await expect(viewer.getByTestId('structure-sequence-viewer')).toBeVisible();
}

export async function openStructureSettings(
  page: Page,
  viewer: Page | Locator = page
): Promise<Locator> {
  const settings = page.getByRole('dialog', { name: 'Advanced structure settings', exact: true });
  if (!(await settings.isVisible())) {
    await viewer.getByRole('button', { name: 'Advanced settings', exact: true }).click();
  }
  await expect(settings).toBeVisible();
  return settings;
}

export async function showStructureSequences(scope: Page | Locator): Promise<void> {
  await expect(
    scope.getByTestId('structure-sequence-viewer').filter({ visible: true }).first()
  ).toBeVisible({ timeout: 60_000 });
}

export async function closeStructureSettings(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Advanced structure settings', exact: true });
  if (await dialog.isVisible())
    await dialog.getByRole('button', { name: 'Close advanced settings', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

export async function openMolecularDataControls(page: Page): Promise<Locator> {
  const dialog = await openStructureSettings(
    page,
    page.getByTestId('structure-3d-panel').filter({ visible: true })
  );
  const controls = dialog.getByTestId('molecular-data-controls');
  await expect(controls).toBeVisible();
  return controls;
}

export async function openStructureAdvancedSettings(host: Locator): Promise<Locator> {
  return openStructureSettings(host.page(), host);
}

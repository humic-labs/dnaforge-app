import { expect, test } from './scenario-fixtures';

const VARIANT_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;

const CONFIRMED_TYPE_ICONS = ['dna-sequences', 'primers', 'strains'] as const;

test.describe('Import picker React comparison route @scenario', () => {
  test('renders ten interactive variants with confirmed types and canonical glyphs', async ({
    desktopPage,
  }) => {
    const runtimeErrors: string[] = [];
    desktopPage.on('pageerror', (error) => runtimeErrors.push(error.message));
    desktopPage.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(message.text());
    });

    await desktopPage.goto('/?design=import-picker&variant=A');
    await expect(desktopPage.getByTestId('import-picker-comparison')).toBeVisible();

    for (const variantId of VARIANT_IDS) {
      await desktopPage.getByRole('button', { name: variantId, exact: true }).click();
      await expect(desktopPage).toHaveURL(new RegExp(`variant=${variantId}`));
      await expect(desktopPage.getByText('DNA sequences', { exact: true }).first()).toBeVisible();
      await expect(desktopPage.getByText('Primers', { exact: true }).first()).toBeVisible();
      await expect(desktopPage.getByText('Strains', { exact: true }).first()).toBeVisible();
      await expect(desktopPage.getByText('Project-scale actions', { exact: true })).toBeVisible();

      for (const typeId of CONFIRMED_TYPE_ICONS) {
        await expect(
          desktopPage.locator(`[data-entity-icon="${typeId}"] svg`).first()
        ).toBeVisible();
      }

      const frameBox = await desktopPage.getByTestId('import-picker-prototype-frame').boundingBox();
      const pickerBox = await desktopPage.getByRole('dialog').boundingBox();
      expect(frameBox).not.toBeNull();
      expect(pickerBox).not.toBeNull();
      expect(pickerBox!.x).toBeGreaterThanOrEqual(frameBox!.x);
      expect(pickerBox!.y).toBeGreaterThanOrEqual(frameBox!.y);
      expect(pickerBox!.x + pickerBox!.width).toBeLessThanOrEqual(frameBox!.x + frameBox!.width);
      expect(pickerBox!.y + pickerBox!.height).toBeLessThanOrEqual(frameBox!.y + frameBox!.height);

      let actionButton = desktopPage.getByRole('button', { name: /Import$/ }).first();
      if (variantId === 'B') {
        actionButton = desktopPage.getByRole('button', {
          name: 'Import DNA sequences',
          exact: true,
        });
      } else if (variantId === 'D') {
        await desktopPage.getByRole('button', { name: 'DNA sequences', exact: true }).click();
        actionButton = desktopPage.getByRole('button', { name: 'Import', exact: true });
      } else if (variantId === 'E') {
        actionButton = desktopPage
          .locator('section[aria-label="Import"]')
          .getByRole('button')
          .filter({ hasText: 'DNA sequences' })
          .first();
      } else if (variantId === 'H') {
        actionButton = desktopPage.getByRole('button', {
          name: 'Import DNA sequence',
          exact: true,
        });
      }

      await actionButton.click();
      await expect(actionButton).toHaveAttribute('aria-pressed', 'true');
    }

    await expect(
      desktopPage.getByText(/proteins|organisms|guide rnas|external references/i)
    ).toHaveCount(0);
    await expect(desktopPage.getByText('Files', { exact: true })).toHaveCount(0);

    const addButton = desktopPage.getByRole('button', { name: 'New…', exact: true });
    await expect(addButton).toHaveAttribute('aria-expanded', 'true');
    await addButton.click();
    await expect(addButton).toHaveAttribute('aria-expanded', 'false');
    await expect(desktopPage.getByText('Project-scale actions', { exact: true })).toHaveCount(0);
    await addButton.click();
    await expect(desktopPage.getByText('Project-scale actions', { exact: true })).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  });
});

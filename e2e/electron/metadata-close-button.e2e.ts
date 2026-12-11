// @electron-lane linux
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';

test.describe('metadata close button', () => {
  test('entity metadata close button is square', async ({ page }) => {
    await fileTreeItemByName(page, 'pUC19.gb').dblclick();
    await page.getByTestId('toolbar-metadata').click();
    const drawer = page.getByTestId('sequence-metadata-drawer');
    await expect(drawer).toBeVisible();
    const close = drawer.getByRole('button', { name: 'Close metadata', exact: true });
    await expect(close).toBeVisible();
    const dimensions = await close.evaluate((button) => {
      const { width, height } = button.getBoundingClientRect();
      return { width, height, difference: Math.abs(width - height) };
    });
    await test.info().attach('metadata-drawer', pngAttachment(await drawer.screenshot()));
    await test.info().attach('metadata-close-button-dimensions', jsonAttachment(dimensions, 2));
    expect(dimensions.width).toBeGreaterThan(0);
    expect(dimensions.height).toBeGreaterThan(0);
    expect(dimensions.difference).toBeLessThanOrEqual(0.5);
  });
});

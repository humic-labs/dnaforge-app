import { expect, test } from './base-fixtures';

test('@evidence renderer shell exposes #root', async ({ desktopPage }) => {
  await expect(desktopPage.locator('#root')).toBeVisible();
});

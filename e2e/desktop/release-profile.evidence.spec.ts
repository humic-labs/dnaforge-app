import { expect, test } from './base-fixtures';

test('@evidence browser runtime never claims a native database profile', async ({
  desktopPage,
}) => {
  await expect(desktopPage.getByTestId('appbar-right-controls')).toBeVisible();
  await expect(desktopPage.getByTestId('appbar-non-release-profile')).toHaveCount(0);

  const body = desktopPage.locator('body');
  await expect(body).not.toContainText('Database migration failed');
  await expect(body).not.toContainText('Database upgrade blocked');
  await expect(body).not.toContainText('Update required');
});

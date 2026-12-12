import { expect, test } from './base-fixtures';

test('@evidence Settings Privacy only links to the policy', async ({ desktopPage }) => {
  await desktopPage.getByTestId('settings-button').click();
  await desktopPage.getByTestId('settings-nav-about').click();
  const privacySection = desktopPage.getByTestId('settings-section-privacy');
  await privacySection.scrollIntoViewIfNeeded();
  await expect(privacySection).toBeVisible();
  await expect(
    privacySection.getByRole('link', { name: 'Read our Privacy Policy' })
  ).toHaveAttribute('href', 'https://dnaforge.com/privacy');
  await expect(privacySection.getByRole('switch')).toHaveCount(0);
  await expect(privacySection.getByTestId('bind-earlier-activity')).toHaveCount(0);
  await expect(privacySection).not.toContainText('Analytics and data controls.');
  await expect(privacySection).not.toContainText('Optional Product Analytics');
  await expect(privacySection).not.toContainText('semantic workflow events');
});

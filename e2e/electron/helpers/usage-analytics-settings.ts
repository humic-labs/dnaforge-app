import { expect, type Page } from '@playwright/test';

export async function enableUsageAnalyticsInSettings(page: Page) {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-about').click();
  const privacy = page.getByTestId('settings-section-privacy');
  await privacy.scrollIntoViewIfNeeded();
  const consent = privacy.getByRole('switch', { name: 'Share usage analytics and crash reports' });
  if (!(await consent.isChecked())) await consent.click();
  await expect(consent).toBeChecked();
}

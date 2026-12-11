import type { Page } from '../base-fixtures';
import { expect } from '../base-fixtures';

export async function ensureAssemblyDrawerOpen(page: Page): Promise<void> {
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('design-drawer')).toBeVisible();
}

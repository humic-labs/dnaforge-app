import { test, expect } from './base-fixtures';

test('@evidence intentional browser startup retains usable Files across reload', async ({
  desktopPage: page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (let load = 0; load < 2; load += 1) {
    if (load > 0) await page.reload();
    await page.getByTestId('files-button').click();
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    await expect(page.getByTestId('files-sidebar')).toHaveAttribute('aria-hidden', 'false');
    await expect(page.getByTestId('startup-surface')).toHaveCount(0);
    expect(await page.evaluate(() => 'electronAPI' in window)).toBe(false);
  }
  expect(errors).toEqual([]);
});

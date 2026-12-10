// @electron-lane linux
import { expect, test } from './electron-fixtures';

test('Tab from the genetic-code search focuses Edit Description', async ({ page }) => {
  await page.waitForFunction(
    () => typeof window.__scenarios?.applyDevScenarioPreset === 'function'
  );
  await page.evaluate(() => window.__scenarios.applyDevScenarioPreset('sequence-package-metadata'));
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Edit Genetic code', exact: true }).click();
  const codeSearch = page.getByRole('searchbox', { name: 'Search genetic codes', exact: true });
  await expect(codeSearch).toBeFocused();
  await test.info().attach('genetic-code-search-focused', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await codeSearch.press('Tab');
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? null,
      role: active?.getAttribute('role') ?? null,
      label: active?.getAttribute('aria-label') ?? null,
    };
  });
  await test.info().attach('after-tab-focus', {
    body: Buffer.from(JSON.stringify(focus)),
    contentType: 'application/json',
  });
  await test.info().attach('after-tab', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(drawer.getByRole('button', { name: 'Edit Description', exact: true })).toBeFocused();
  await expect(page.getByTestId('sequence-metadata-genetic-code-menu')).toHaveCount(0);
});

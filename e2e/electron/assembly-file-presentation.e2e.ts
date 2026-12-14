// @electron-lane linux
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';

async function assertPresentation(page: Page, fileName: string, title: string) {
  const row = fileTreeItemByName(page, fileName);
  const tab = page.locator(`[role="tab"][data-tab-type="design"][data-tab-label="${title}"]`);
  await expect(row).toBeVisible();
  await expect(tab).toBeVisible();
  const tabGlyph = await tab.locator('svg.tab-icon').evaluate((svg) => svg.innerHTML);
  await expect.poll(() => row.locator('svg').evaluate((svg) => svg.innerHTML)).toBe(tabGlyph);
  await row.hover();
  await expect(row).toHaveAttribute('title', title);
  await expect(row.locator('[title]').filter({ hasText: title })).toHaveAttribute('title', title);
  await expect(row).toHaveText(title);
  await row.click();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toHaveAttribute('title', title);
  await expect(row.locator('.sr-only')).toHaveCount(0);
  return { title, fileName, tabGlyph, rowGlyph: await row.locator('svg').innerHTML() };
}

test('saved draft assembly keeps its tab icon and plain hover name through file opening and restart', async ({
  page,
  workspace,
  relaunchElectron,
}, testInfo) => {
  const errors: string[] = [];
  const observeErrors = (target: Page) => {
    target.on('pageerror', (error) => errors.push(error.message));
    target.on('console', (message) => {
      if (message.type() === 'error' && /assembly|design|file.?tree/i.test(message.text()))
        errors.push(message.text());
    });
    target.on('response', (response) => {
      if (response.status() >= 400 && /assembly|design/i.test(response.url()))
        errors.push(`${response.status()} ${response.url()}`);
    });
  };
  observeErrors(page);
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Assembly', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Assembly actions', exact: true })
    .getByRole('menuitem', { name: 'Blank assembly', exact: true })
    .click();
  const fileName = 'Untitled Assembly.wpdesign.json';
  const title = 'Untitled Assembly';
  await expect(page.getByTestId('design-rename-button')).toBeVisible();
  await page.getByTestId('design-rename-button').focus();
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+s`);
  await expect.poll(() => existsSync(join(workspace.dir, fileName))).toBe(true);
  await expect
    .poll(() => JSON.parse(readFileSync(join(workspace.dir, fileName), 'utf8')).design.name)
    .toBe(title);
  await testInfo.attach('created-draft.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const states = [await assertPresentation(page, fileName, title)];
  await page
    .locator(`[role="tab"][data-tab-type="design"][data-tab-label="${title}"]`)
    .getByRole('button', { name: /Close/ })
    .click();
  await fileTreeItemByName(page, fileName).dblclick();
  states.push(await assertPresentation(page, fileName, title));
  const restarted = await relaunchElectron();
  observeErrors(restarted);
  states.push(await assertPresentation(restarted, fileName, title));
  await testInfo.attach('restarted-draft.png', {
    body: await restarted.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('draft-presentation.json', {
    body: JSON.stringify({ states, errors }),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});

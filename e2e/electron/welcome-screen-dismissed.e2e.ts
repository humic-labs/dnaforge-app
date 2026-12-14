// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { writeFileSync } from 'fs';
import { basename, join } from 'path';

test('Files with no tabs shows Home beside the file tree', async ({ page }) => {
  const homeView = page.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();
  await expect(page.locator('[data-testid="welcome-screen"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Welcome to DNAForge' })).toHaveCount(0);
  await expect(page.getByText('Your Projects')).toHaveCount(0);
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
  await expect(homeView.getByTestId('home-ask-ai-footer')).toBeVisible();
});

test('opening a file from empty Files replaces Home with the canvas', async ({
  page,
  workspace,
}) => {
  await expect(page.locator('[data-testid="home-panel"]')).toBeVisible();
  const fileName = basename(workspace.gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="home-panel"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
});

test('Recently edited survives Home ↔ Files switches with no tabs', async ({
  page,
  workspace,
}) => {
  const fileName = 'e2e-switch-recent.txt';
  writeFileSync(join(workspace.dir, fileName), 'keep me across view switches');
  workspace.git('add -A');
  workspace.git('commit -m "e2e: recently edited must survive Home/Files switches"');

  const homeView = page.locator('[data-testid="home-panel"]');
  const sidebar = page.locator('[data-testid="files-sidebar"]');
  const homeButton = page.locator('[data-testid="home-button"]');
  const filesButton = page.locator('[data-testid="files-button"]');
  const recentItem = homeView
    .getByTestId('home-recently-edited-list')
    .getByText('e2e-switch-recent', { exact: true });

  await homeButton.click();
  await expect(homeView).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(recentItem).toBeVisible();

  await filesButton.click();
  await expect(sidebar).toBeVisible();
  await expect(recentItem).toBeVisible();
  await expect(fileTreeItemByName(page, basename(workspace.gbFile))).toBeVisible();

  await homeButton.click();
  await expect(sidebar).toBeHidden();
  await expect(recentItem).toBeVisible();
});

test('Recently edited survives Search, Settings, LIMS, and a file tab', async ({
  page,
  workspace,
}) => {
  const fileName = 'e2e-switch-recent.txt';
  writeFileSync(join(workspace.dir, fileName), 'keep me across other views');
  workspace.git('add -A');
  workspace.git('commit -m "e2e: recently edited must survive other activity views"');

  const homeView = page.locator('[data-testid="home-panel"]');
  const homeButton = page.locator('[data-testid="home-button"]');
  const recentItem = homeView
    .getByTestId('home-recently-edited-list')
    .getByText('e2e-switch-recent', { exact: true });

  await homeButton.click();
  await expect(recentItem).toBeVisible();

  const roundTrip = async (testId: string) => {
    const button = page.locator(`[data-testid="${testId}"]`);
    if ((await button.count()) === 0) return;
    await button.click();
    await homeButton.click();
    await expect(recentItem).toBeVisible();
  };

  await roundTrip('search-button');
  await roundTrip('settings-button');
  await roundTrip('lims-button');
  await roundTrip('toolbox-button');

  await page.locator('[data-testid="files-button"]').click();
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });
  await expect(homeView).toHaveCount(0);
  await homeButton.click();
  await expect(recentItem).toBeVisible();
});

test('closing the last tab restores Home in Files', async ({ page, workspace }) => {
  const fileName = basename(workspace.gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="home-panel"]')).toHaveCount(0);

  await page.locator('[data-testid^="tab-close-"]').first().click();

  await expect(page.locator('[data-testid="home-panel"]')).toBeVisible();
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
});

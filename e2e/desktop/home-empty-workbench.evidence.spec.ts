import { test, expect, ensureWorkspaceSelected } from './base-fixtures';

test('@evidence empty Files shows Home beside the file tree and drops WelcomeScreen', async ({
  desktopPage,
}) => {
  await ensureWorkspaceSelected(desktopPage);
  const filesButton = desktopPage.locator('[data-testid="files-button"]');
  const filesSidebar = desktopPage.locator('[data-testid="files-sidebar"]');
  if (!(await filesSidebar.isVisible())) {
    await filesButton.click();
  }
  await expect(filesSidebar).toBeVisible();

  const tabClose = desktopPage.locator('[data-testid^="tab-close-"]');
  for (let i = 0; i < 8 && (await tabClose.count()) > 0; i += 1) {
    await tabClose.first().click();
  }
  if (!(await filesSidebar.isVisible())) {
    await filesButton.click();
  }
  await expect(filesSidebar).toBeVisible();

  const homeView = desktopPage.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();
  await expect(desktopPage.locator('[data-testid="welcome-screen"]')).toHaveCount(0);
  await expect(desktopPage.getByRole('heading', { name: 'Welcome to DNAForge' })).toHaveCount(0);
  await expect(desktopPage.getByText('Your Projects')).toHaveCount(0);
  await expect(homeView.getByTestId('home-ask-ai-footer')).toBeVisible();

  await desktopPage.locator('[data-testid="home-button"]').click();
  await expect(homeView).toBeVisible();
  await expect(desktopPage.locator('[data-testid="files-sidebar"]')).toBeHidden();
  await expect(homeView.getByTestId('home-ask-ai-footer')).toBeVisible();
});

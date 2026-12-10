import { test, expect } from './base-fixtures';

test('@evidence AppBar does not strand users on sidecar startup state', async ({ desktopPage }) => {
  await expect(desktopPage.locator('[data-testid="ai-tools-button"]')).toBeVisible();
  await expect(desktopPage.getByText('Starting analysis engine...')).toHaveCount(0);
  await expect(desktopPage.getByText('Restarting analysis engine...')).toHaveCount(0);
  await expect(desktopPage.getByText('Analysis engine offline')).toHaveCount(0);
});

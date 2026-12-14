import { test, expect } from './base-fixtures';

test('ISSUE-002: no stale spinner on initial load @live-smoke', async ({ desktopPage }) => {
  const spinner = desktopPage.locator('text=Starting analysis engine...');
  await expect(spinner).not.toBeVisible();
});

test('ISSUE-003: applyScenarioDev does not inject workspace in Electron mode @live-smoke', async ({
  desktopPage,
}) => {
  const ipcErrors: string[] = [];

  desktopPage.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (
        text.includes('assertSafePath') ||
        text.includes('safe root') ||
        text.includes('unsafe path')
      ) {
        ipcErrors.push(text);
      }
    }
  });

  await desktopPage.waitForLoadState('networkidle');

  expect(ipcErrors).toHaveLength(0);
});

test('AppBar renders with branding and no errors @live-smoke', async ({ desktopPage }) => {
  const consoleErrors: string[] = [];
  desktopPage.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const branding = desktopPage
    .locator('text=Waypoint')
    .or(desktopPage.locator('text=DNAForge'))
    .first();
  await expect(branding).toBeVisible();

  const askButton = desktopPage.locator('[data-testid="ai-tools-button"]');
  await expect(askButton).toBeVisible();

  const reactErrors = consoleErrors.filter((e) => e.includes('React') || e.includes('Warning'));
  expect(reactErrors).toHaveLength(0);
});

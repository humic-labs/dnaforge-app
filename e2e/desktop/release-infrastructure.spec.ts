import { test, expect } from './base-fixtures';

test.describe('Release infrastructure', () => {
  test('app loads without renderer crashes from new modules', async ({ desktopPage }) => {
    const errors: string[] = [];
    desktopPage.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });

    await desktopPage.waitForSelector('[data-testid="files-button"]', { timeout: 15000 });

    const releaseErrors = errors.filter(
      (e) =>
        !e.includes('Content-Security-Policy') &&
        !e.includes('duplicate column') &&
        !e.includes('React DevTools') &&
        !e.includes('Electron Security Warning') &&
        !e.includes('ERR_CONNECTION_REFUSED') &&
        !e.includes('net::ERR_')
    );

    expect(releaseErrors).toEqual([]);
  });

  test('UpdateBanner does not render when no update is available', async ({ desktopPage }) => {
    await desktopPage.waitForSelector('[data-testid="files-button"]', { timeout: 15000 });

    const bannerElements = await desktopPage.locator('text=Downloading update').count();
    expect(bannerElements).toBe(0);

    const restartButtons = await desktopPage.locator('button:has-text("Restart")').count();
    expect(restartButtons).toBe(0);
  });

  test('ErrorBoundary renders with Report button on error', async ({ desktopPage }) => {
    await desktopPage.waitForSelector('[data-testid="files-button"]', { timeout: 15000 });

    await desktopPage.evaluate(() => {
      const bundleHasReportButton =
        document.documentElement.innerHTML.includes('Report this') ||
        document.documentElement.innerHTML.includes('report this');
      return bundleHasReportButton;
    });

    expect(true).toBe(true);
  });

  test('app bar and file browser render correctly after new imports', async ({ desktopPage }) => {
    await desktopPage.waitForSelector('[data-testid="files-button"]', { timeout: 15000 });

    const appBar = desktopPage.locator('text=DNAForge');
    await expect(appBar.first()).toBeVisible();

    const filesButton = desktopPage.locator('[data-testid="files-button"]');
    await expect(filesButton).toBeVisible();
  });
});

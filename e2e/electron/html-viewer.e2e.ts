// @electron-lane linux
import { test as electronTest, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import type { Page } from '@playwright/test';

const test = electronTest.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'html-viewer', additionalFiles: ['codeHtml'] });
    await use(ws);
    ws.cleanup();
  },
});

async function openReport(page: Page) {
  const htmlItem = page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'report.html' });
  await expect(htmlItem).toBeVisible({ timeout: 15000 });
  await htmlItem.dblclick();

  await expect(page.locator('[role="tab"][data-tab-type="html"]')).toBeVisible({ timeout: 15000 });

  const iframe = page.locator('[data-testid="html-viewer-iframe"]');
  await expect(iframe).toBeVisible({ timeout: 15000 });
  return iframe;
}

test('opens an .html file in a sandboxed viewer and RENDERS its content', async ({ page }) => {
  const iframe = await openReport(page);

  await expect(iframe).toHaveAttribute('sandbox', '');

  const frame = page.frameLocator('[data-testid="html-viewer-iframe"]');
  await expect(frame.locator('#report-title')).toHaveText('DNAForge QC Report', { timeout: 15000 });
  await expect(frame.locator('#qc-badge')).toHaveText('All checks passed');

  await expect(frame.locator('#script-status')).toHaveText('scripts-did-not-run');
});

test('enabling scripts runs page JS only after the explicit opt-in', async ({ page }) => {
  await openReport(page);

  let frame = page.frameLocator('[data-testid="html-viewer-iframe"]');
  await expect(frame.locator('#script-status')).toHaveText('scripts-did-not-run');

  await page.locator('[data-testid="html-viewer-enable-scripts"]').check();
  await expect(page.locator('[data-testid="html-viewer-iframe"]')).toHaveAttribute(
    'sandbox',
    'allow-scripts'
  );

  frame = page.frameLocator('[data-testid="html-viewer-iframe"]');
  await expect(frame.locator('#script-status')).toHaveText('scripts-ran', { timeout: 15000 });
});

test('source mode shows the raw HTML instead of the rendered frame', async ({ page }) => {
  await openReport(page);

  await page.locator('[data-testid="html-viewer-mode-source"]').click();

  const source = page.locator('[data-testid="html-viewer-source"]');
  await expect(source).toBeVisible();
  await expect(source).toContainText('<h1 id="report-title">');
  await expect(page.locator('[data-testid="html-viewer-iframe"]')).toHaveCount(0);
});

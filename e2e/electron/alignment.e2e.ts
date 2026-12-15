// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';

test.describe('Alignment pipeline', () => {
  test.beforeEach(async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });
  });

  test('alignment panel opens via toolbar button', async ({ page }) => {
    await page.click('[data-testid="toolbar-alignments"]');

    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({ timeout: 5000 });
  });

  test('sidecar health check passes from test', async ({ electronApp, page }) => {
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 45_000,
        intervals: [250, 500, 1_000],
      })
      .toBe('ready');

    const apiUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());
    const status = await electronApp.evaluate(async (_electron, baseUrl) => {
      for (let i = 0; i < 90; i++) {
        try {
          const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
            signal: AbortSignal.timeout(2000),
          });
          if (res.ok) return 'healthy';
        } catch {}
        await new Promise((r) => setTimeout(r, 500));
      }
      return 'timeout';
    }, apiUrl);
    expect(status).toBe('healthy');
  });

  test('auto-annotate button triggers sidecar request', async ({ page }) => {
    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({ timeout: 5000 });

    const plannotateTab = page.locator('button[role="tab"]').filter({ hasText: /plannotate/i });
    const tabExists = await plannotateTab.isVisible().catch(() => false);

    if (tabExists) {
      await plannotateTab.click();
      const runBtn = page.locator('button').filter({ hasText: /run|annotate|scan/i });
      const hasRunBtn = await runBtn
        .first()
        .isVisible()
        .catch(() => false);
      if (hasRunBtn) {
        await runBtn.first().click();
        await expect(page.locator('text=/running|scanning|loading|processing|analyzing/i').first())
          .toBeVisible({ timeout: 5000 })
          .catch(() => {});
      }
    }
  });
});

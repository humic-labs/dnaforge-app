import { test, expect } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.describe('Boot smoke test', () => {
  test('app renders, platform bridge initializes, and database is reachable', async ({
    desktopPage,
  }) => {
    await expect(desktopPage.locator('[data-testid="files-button"]')).toBeVisible({
      timeout: 15000,
    });

    await expect(desktopPage.locator('[data-testid="activity-bar"]')).toBeVisible({
      timeout: 5000,
    });

    const isElectron = await desktopPage.evaluate(() => 'electronAPI' in window);

    if (isElectron) {
      const rows = await desktopPage.evaluate(async () => {
        const api = (window as unknown as DesktopTestWindow).electronAPI!;
        return api.db.select('SELECT COUNT(*) as cnt FROM settings');
      });
      expect(rows).toBeDefined();
    }
  });
});

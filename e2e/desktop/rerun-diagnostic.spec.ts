import { test } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const BASE_URL = process.env.PLAYWRIGHT_DESKTOP_URL || 'http://localhost:5173';

test('diagnose re-run alignment flow @diagnostic', async ({ page }) => {
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page
    .waitForSelector('[data-testid="files-button"], [role="tab"]', { timeout: 5000 })
    .catch(() => waitForPaintFlush(page, 2));

  const staleBannerText = page.locator('text=Reference sequence has changed');
  const hasStaleBanner = await staleBannerText.count();
  console.log(`[DIAG] Stale banner visible: ${hasStaleBanner > 0}`);

  const rerunBtn = page.locator('button', { hasText: /^Re-run$/ });
  const rerunAllBtn = page.locator('button', { hasText: /Re-run all/i });
  console.log(
    `[DIAG] Re-run buttons: ${await rerunBtn.count()}, Re-run all: ${await rerunAllBtn.count()}`
  );

  const cloneItems = page.locator('[role="option"]');
  const cloneCount = await cloneItems.count();
  console.log(`[DIAG] Clone list items: ${cloneCount}`);
  for (let i = 0; i < Math.min(cloneCount, 5); i++) {
    const text = await cloneItems.nth(i).textContent();
    console.log(`[DIAG] Clone ${i}: ${text?.trim().substring(0, 100)}`);
  }

  await page.screenshot({ path: 'test-results/rerun-before.png', fullPage: true });
  console.log('[DIAG] Screenshot: test-results/rerun-before.png');

  const alignTab = page.locator('text=Alignments');
  if ((await alignTab.count()) > 0) {
    console.log('[DIAG] Alignment tab found');
  } else {
    console.log('[DIAG] No alignment tab visible — trying to find it');
    const tabs = page.locator('[role="tab"]');
    const tabCount = await tabs.count();
    for (let i = 0; i < tabCount; i++) {
      console.log(`[DIAG] Tab ${i}: ${await tabs.nth(i).textContent()}`);
    }
  }

  const storeCheck = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const patterns = ['__ZUSTAND_STORES__', '__STORE_DEBUG__', '__VERIFICATION_STORE__'];
    const found: Record<string, boolean> = {};
    for (const p of patterns) {
      found[p] = p in w;
    }
    return found;
  });
  console.log(`[DIAG] Store patterns on window:`, JSON.stringify(storeCheck));
});

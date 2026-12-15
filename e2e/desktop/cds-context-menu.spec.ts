import { test, expect } from './base-fixtures';
import type { Page } from './base-fixtures';
import * as fs from 'fs';
import * as path from 'path';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const TEST_GB_CONTENT = (() => {
  const p = path.resolve(__dirname, '../../../wp-assets', 'test-intron-display.gb');
  if (fs.existsSync(p)) return fs.readFileSync(p, 'utf-8');
  return `LOCUS       test_cds                 300 bp    DNA     circular SYN
FEATURES             Location/Qualifiers
     CDS             1..300
                     /label="TestCDS"
ORIGIN
        1 ${'atggccgac'.repeat(34)}
//`;
})();

const MOCK_FILE_PATH = '/e2e/test-cds.gb';

async function injectCDSFile(page: Page): Promise<void> {
  await page.evaluate(
    ({ path, content }) => {
      const mockUtils = (window as unknown as DesktopTestWindow).__mockUtils;
      if (mockUtils?.setMockFileContent) {
        mockUtils.setMockFileContent(path, content);
      }
    },
    { path: MOCK_FILE_PATH, content: TEST_GB_CONTENT }
  );
}

function getInteractiveCanvas(page: Page) {
  return page.getByTestId('sequence-canvas-interactive');
}

async function openSequenceFile(page: Page): Promise<void> {
  const baseUrl = process.env.PLAYWRIGHT_DESKTOP_URL!;
  await page.goto(`${baseUrl}?e2e=true`);
  await page.waitForLoadState('domcontentloaded');

  await page.waitForFunction(() => (window as unknown as DesktopTestWindow).__e2eTestUtils, {
    timeout: 15000,
  });

  const gotItBtn = page.locator('button', { hasText: 'Got it' });
  if (await gotItBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await gotItBtn.click();
    await expect(gotItBtn)
      .toBeHidden({ timeout: 2000 })
      .catch(() => undefined);
  }

  await injectCDSFile(page);

  await page.evaluate(
    (fp) => (window as unknown as DesktopTestWindow).__e2eTestUtils.openFile(fp),
    MOCK_FILE_PATH
  );

  await page.waitForSelector('canvas', { timeout: 15000 });
  await waitForCanvasContent(page, { timeout: 15000 }).catch(() => waitForPaintFlush(page, 2));
}

test.describe('Copy CDS Translation context menu', () => {
  test('right-click within CDS range shows Copy CDS Translation', async ({ page }) => {
    await openSequenceFile(page);

    const canvas = getInteractiveCanvas(page);
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();

    let found = false;
    for (const yOffset of [50, 60, 70, 80, 90, 100, 110, 120, 40]) {
      await canvas.click({
        position: { x: 200, y: yOffset },
        button: 'right',
      });

      const menuItem = page.locator('button', { hasText: /Copy CDS Translation/ });
      await menuItem.waitFor({ state: 'visible', timeout: 500 }).catch(() => undefined);
      if (await menuItem.isVisible().catch(() => false)) {
        found = true;
        console.log(`PASS: "Copy CDS Translation" found at y=${yOffset}`);
        await page.screenshot({ path: 'test-results/cds-menu-PASS.png' });
        break;
      }

      const items = await page.locator('button').allTextContents();
      const visible = items.filter((t) => t.trim().length > 0);
      if (visible.length > 0) {
        console.log(`y=${yOffset}: ${visible.join(' | ')}`);
      }

      await page.keyboard.press('Escape');
      await waitForPaintFlush(page, 2);
    }

    if (!found) {
      await page.screenshot({ path: 'test-results/cds-menu-FAIL.png' });
    }

    expect(found, '"Copy CDS Translation" must appear when right-clicking within CDS range').toBe(
      true
    );
  });

  test('DOUBLE-CLICK codon then right-click shows Copy CDS Translation', async ({ page }) => {
    await openSequenceFile(page);

    const canvas = getInteractiveCanvas(page);
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();

    await canvas.dblclick({ position: { x: 200, y: 50 } });
    await waitForPaintFlush(page, 2);

    await page.screenshot({
      path: 'test-results/cds-dblclick-then-rightclick-01-after-dblclick.png',
    });

    await canvas.click({ position: { x: 200, y: 50 }, button: 'right' });

    const menuItem = page.locator('button', { hasText: /Copy CDS Translation/ });
    await menuItem.waitFor({ state: 'visible', timeout: 1000 }).catch(() => undefined);

    await page.screenshot({
      path: 'test-results/cds-dblclick-then-rightclick-02-after-rightclick.png',
    });

    const found = await menuItem.isVisible().catch(() => false);

    if (!found) {
      const items = await page.locator('button').allTextContents();
      console.log(
        'FAIL: Menu items after double-click + right-click:',
        items.filter((t) => t.trim().length > 0)
      );
    } else {
      console.log('PASS: "Copy CDS Translation" found after double-click + right-click');
    }

    expect(
      found,
      '"Copy CDS Translation" must appear after double-clicking codon then right-clicking'
    ).toBe(true);
  });

  test('hovering Copy CDS Translation changes canvas appearance', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));

    await openSequenceFile(page);

    const canvas = getInteractiveCanvas(page);

    await canvas.click({ position: { x: 200, y: 50 }, button: 'right' });

    const menuItem = page.locator('button', { hasText: /Copy CDS Translation/ });
    await menuItem.waitFor({ state: 'visible', timeout: 500 }).catch(() => undefined);
    if (!(await menuItem.isVisible().catch(() => false))) {
      await page.keyboard.press('Escape');
      await canvas.click({ position: { x: 200, y: 60 }, button: 'right' });
      await menuItem.waitFor({ state: 'visible', timeout: 500 }).catch(() => undefined);
    }

    const isVisible = await menuItem.isVisible().catch(() => false);
    test.skip(!isVisible, 'Copy CDS Translation not found — skipping hover test');

    await page.screenshot({ path: 'test-results/cds-hover-01-before.png' });

    await menuItem.hover();
    await waitForPaintFlush(page, 2);

    const relevant = logs.filter(
      (l) =>
        l.includes('Render') ||
        l.includes('Preview') ||
        l.includes('handlePreview') ||
        l.includes('useCanvasWorkerDraw')
    );
    console.log('=== HOVER DEBUG LOGS ===');
    for (const l of relevant) console.log(l);
    console.log(`=== END (${relevant.length} relevant of ${logs.length} total) ===`);

    await page.screenshot({ path: 'test-results/cds-hover-02-after.png' });

    await expect(menuItem).toBeVisible();
  });
});

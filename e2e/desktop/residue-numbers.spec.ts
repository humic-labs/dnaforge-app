import { test, expect } from './base-fixtures';
import type { Page } from './base-fixtures';
import * as fs from 'fs';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const MOCK_GB = `LOCUS       residue_test             300 bp    DNA     linear   SYN
FEATURES             Location/Qualifiers
     CDS             1..300
                     /label="TestCDS"
ORIGIN
        1 ${'atggccgact'.repeat(30)}
//`;

const MOCK_PATH = '/e2e/residue-test.gb';

async function setup(page: Page) {
  const baseUrl = process.env.PLAYWRIGHT_DESKTOP_URL ?? 'http://localhost:1435';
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

  await page.evaluate(
    ({ path, content }) => {
      const m = (window as unknown as DesktopTestWindow).__mockUtils;
      if (m?.setMockFileContent) m.setMockFileContent(path, content);
    },
    { path: MOCK_PATH, content: MOCK_GB }
  );
  await page.evaluate(
    (fp) => (window as unknown as DesktopTestWindow).__e2eTestUtils.openFile(fp),
    MOCK_PATH
  );
  await page.getByTestId('sequence-canvas-main').waitFor({ state: 'visible', timeout: 15000 });
  await waitForCanvasContent(page, { timeout: 15000 }).catch(() => waitForPaintFlush(page, 2));
}

test('residue numbers appear below codon chevrons after toggle', async ({ page }) => {
  await setup(page);

  const canvas = page.getByTestId('sequence-canvas-main');
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('data-render-status', 'ready');

  const hiddenScratch = await page.evaluateHandle(() => {
    const scratch = document.createElement('canvas');
    scratch.dataset.testid = 'residue-number-hidden-scratch';
    scratch.style.cssText =
      'position:fixed;left:-10000px;top:-10000px;visibility:hidden;pointer-events:none';
    document.body.append(scratch);
    return scratch;
  });

  try {
    await expect(page.locator('canvas').last()).toHaveAttribute(
      'data-testid',
      'residue-number-hidden-scratch'
    );
    await expect(page.getByTestId('residue-number-hidden-scratch')).toBeHidden();
    fs.mkdirSync('test-results', { recursive: true });

    const beforeBuf = await canvas.screenshot();
    fs.writeFileSync('test-results/residue-numbers-before.png', beforeBuf);

    const viewGear = page.locator('[data-testid="toolbar-view-gear"]');
    await expect(viewGear).toBeVisible({ timeout: 5000 });
    await viewGear.click();

    const residueToggle = page.locator('[data-testid="toolbar-toggle-residue-numbers"]');
    await expect(residueToggle).toBeVisible({ timeout: 3000 });
    await expect(residueToggle).toHaveAttribute('data-active', 'false');
    await residueToggle.click();

    await expect(residueToggle).toHaveAttribute('data-active', 'true', { timeout: 2000 });

    await viewGear.click();
    await expect(residueToggle)
      .toBeHidden({ timeout: 2000 })
      .catch(() => undefined);

    let afterBuf = await canvas.screenshot();
    await expect
      .poll(
        async () => {
          afterBuf = await canvas.screenshot();
          return !beforeBuf.equals(afterBuf);
        },
        { timeout: 5000, intervals: [100, 250, 500] }
      )
      .toBe(true)
      .catch(() => undefined);
    fs.writeFileSync('test-results/residue-numbers-after.png', afterBuf);

    expect(beforeBuf.equals(afterBuf)).toBe(
      false,
      'Canvas pixels unchanged after enabling residue numbers — numbers are not rendering'
    );
  } finally {
    await hiddenScratch.evaluate((scratch) => scratch.remove());
    await hiddenScratch.dispose();
  }
});

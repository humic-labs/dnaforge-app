import { pngAttachment } from '../../helpers/test-attachments';
import type { Page } from '@playwright/test';
import { test, expect } from '../electron-perf-fixtures';

async function contextMenuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
      const style = getComputedStyle(element);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((menu) =>
      Array.from(menu.querySelectorAll('button')).map((button) => button.textContent?.trim() ?? '')
    );
  });
}

async function openPrimerFormFromVisibleDrag(page: Page): Promise<void> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing packaged 2D sequence canvas bounding box');

  const xStart = Math.max(40, Math.floor(box.width * 0.28));
  const yCandidates = [
    Math.floor(box.height / 2),
    Math.floor(box.height / 2) - 40,
    Math.floor(box.height / 2) + 40,
    60,
    90,
    120,
    Math.floor(box.height * 0.35),
    Math.floor(box.height * 0.65),
  ].filter((y) => y > 4 && y < box.height - 4);

  for (const y of yCandidates) {
    for (const dragWidth of [180, 240, 300]) {
      const xEnd = Math.min(box.width - 40, xStart + dragWidth);
      await page.keyboard.press('Escape').catch(() => undefined);
      await canvas.dragTo(canvas, {
        sourcePosition: { x: xStart, y },
        targetPosition: { x: xEnd, y },
        force: true,
      });
      await canvas.click({
        button: 'right',
        position: { x: Math.round((xStart + xEnd) / 2), y },
        force: true,
      });
      const labels = await contextMenuLabels(page);
      if (!labels.includes('Create Forward Primer →')) continue;

      const clicked = await page.evaluate(() => {
        const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
          const style = getComputedStyle(element);
          return style.position === 'fixed' && style.zIndex === '10000';
        });
        for (const menu of menus) {
          for (const button of Array.from(menu.querySelectorAll('button'))) {
            if ((button.textContent ?? '').trim() === 'Create Forward Primer →') {
              button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
              return true;
            }
          }
        }
        return false;
      });
      if (!clicked) throw new Error('Packaged Create Forward Primer action disappeared');
      return;
    }
  }

  throw new Error('Could not open Save Primer form from a visible packaged-app drag gesture');
}

test.describe('packaged visual evidence', () => {
  test.skip(
    !process.env.SMOKE_PACKAGED_PATH,
    'packaged visual supplement requires SMOKE_PACKAGED_PATH'
  );

  test('@packaged-visual Save Primer form', async ({ page }) => {
    test.setTimeout(90_000);
    const pUC19File = page
      .locator('[data-testid="file-tree-item"]')
      .filter({ hasText: 'pUC19.gb' })
      .first();
    await expect(pUC19File).toBeVisible({ timeout: 15_000 });
    await pUC19File.dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
    await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });

    await openPrimerFormFromVisibleDrag(page);

    const form = page.getByTestId('primer-creation-form');
    await expect(form).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('primer-registry-required')).toBeChecked();
    await expect(page.getByTestId('primer-registry-required')).toBeDisabled();
    await page.getByTestId('primer-name-input').fill('pUC19_packaged_F1');

    await test
      .info()
      .attach(
        'packaged-save-primer-form',
        pngAttachment(await page.screenshot({ fullPage: true }))
      );
  });
});

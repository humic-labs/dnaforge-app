import { test, expect } from '@playwright/test';
import { waitForPaintFlush } from './helpers/wait-for-settled';

test.describe('Drawer resize performance', () => {
  test('measure annotations vs alignments drawer resize delay', async ({ page }, testInfo) => {
    const BASE_URL = process.env.PLAYWRIGHT_DESKTOP_URL || 'http://localhost:1426';
    await page.goto(BASE_URL);

    await page.waitForSelector('[data-testid="sequence-loaded"]', { timeout: 30000 });
    console.log('Sequence tab loaded');

    await page.waitForFunction(
      () => {
        const container = document.querySelector('[data-testid="sequence-viewer-container"]');
        return container && container.clientWidth > 100;
      },
      undefined,
      { timeout: 10000 }
    );

    const getViewerWidth = async () => {
      return page.evaluate(() => {
        const container = document.querySelector('[data-testid="sequence-viewer-container"]');
        return container ? container.clientWidth : 0;
      });
    };

    const initialWidth = await getViewerWidth();
    console.log(`Initial viewer width: ${initialWidth}px`);

    await page.screenshot({ path: testInfo.outputPath('drawer-test-initial.png') });

    const buttons = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('button')).map((b) => ({
        text: b.textContent?.trim().slice(0, 50),
        title: b.getAttribute('title'),
        testid: b.getAttribute('data-testid'),
        ariaLabel: b.getAttribute('aria-label'),
      }));
    });
    console.log(
      'Available buttons:',
      JSON.stringify(
        buttons.filter((b) => b.text || b.title || b.testid),
        null,
        2
      )
    );

    console.log('\n=== TEST: Annotations drawer ===');
    const annotationTimes: number[] = [];

    for (let i = 0; i < 3; i++) {
      const currentWidth = await getViewerWidth();

      const btn = page
        .locator(
          '[data-testid="annotations-toggle"], [title*="nnotation" i], button:has-text("Annotations")'
        )
        .first();

      if ((await btn.count()) === 0) {
        console.log('Could not find annotations button, checking toolbar...');
        await page.screenshot({ path: testInfo.outputPath('drawer-test-toolbar.png') });
        break;
      }

      await btn.click();

      const resizeTime = await page.evaluate(async (sw: number) => {
        const start = performance.now();
        return new Promise<number>((resolve) => {
          const check = () => {
            const c = document.querySelector('[data-testid="sequence-viewer-container"]');
            if (c && Math.abs(c.clientWidth - sw) > 10) {
              resolve(performance.now() - start);
            } else if (performance.now() - start > 10000) {
              resolve(-1);
            } else {
              requestAnimationFrame(check);
            }
          };
          requestAnimationFrame(check);
        });
      }, currentWidth);

      annotationTimes.push(resizeTime);
      console.log(`  Run ${i + 1}: resize in ${resizeTime.toFixed(1)}ms`);

      await btn.click();
      await page
        .waitForFunction(
          (sw) => {
            const c = document.querySelector('[data-testid="sequence-viewer-container"]');
            return Boolean(c && Math.abs(c.clientWidth - sw) <= 10);
          },
          currentWidth,
          { timeout: 3000 }
        )
        .catch(() => waitForPaintFlush(page, 2));
    }

    console.log('\n=== TEST: Alignments drawer ===');
    const alignmentTimes: number[] = [];

    for (let i = 0; i < 3; i++) {
      const currentWidth = await getViewerWidth();

      const btn = page
        .locator(
          '[data-testid="alignments-toggle"], [title*="lignment" i], button:has-text("Alignments")'
        )
        .first();

      if ((await btn.count()) === 0) {
        console.log('Could not find alignments button');
        break;
      }

      await btn.click();

      const resizeTime = await page.evaluate(async (sw: number) => {
        const start = performance.now();
        return new Promise<number>((resolve) => {
          const check = () => {
            const c = document.querySelector('[data-testid="sequence-viewer-container"]');
            if (c && Math.abs(c.clientWidth - sw) > 10) {
              resolve(performance.now() - start);
            } else if (performance.now() - start > 10000) {
              resolve(-1);
            } else {
              requestAnimationFrame(check);
            }
          };
          requestAnimationFrame(check);
        });
      }, currentWidth);

      alignmentTimes.push(resizeTime);
      console.log(`  Run ${i + 1}: resize in ${resizeTime.toFixed(1)}ms`);

      await btn.click();
      await page
        .waitForFunction(
          (sw) => {
            const c = document.querySelector('[data-testid="sequence-viewer-container"]');
            return Boolean(c && Math.abs(c.clientWidth - sw) <= 10);
          },
          currentWidth,
          { timeout: 3000 }
        )
        .catch(() => waitForPaintFlush(page, 2));
    }

    console.log('\n=== COMPARISON ===');
    if (annotationTimes.length > 0 && alignmentTimes.length > 0) {
      const avgAnnotations = annotationTimes.reduce((a, b) => a + b, 0) / annotationTimes.length;
      const avgAlignments = alignmentTimes.reduce((a, b) => a + b, 0) / alignmentTimes.length;
      console.log(`Annotations avg: ${avgAnnotations.toFixed(1)}ms`);
      console.log(`Alignments avg:  ${avgAlignments.toFixed(1)}ms`);
      console.log(`Ratio: ${(avgAnnotations / Math.max(avgAlignments, 1)).toFixed(1)}x`);

      expect(avgAnnotations).toBeLessThan(500);
    }
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { test, expect, type Page } from '@playwright/test';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type FixtureName = 'puc19' | 's288c_chr1' | 's288c_chr4' | 'ecoli';

const FIXTURE_FILES: Record<FixtureName, string> = {
  puc19: 'test-fixtures/sequences/circular/pUC19.gb',
  s288c_chr1: 'test-fixtures/genomes/yeast-S288C/S288C_chromosome_I.gb',
  s288c_chr4: 'test-fixtures/genomes/yeast-chrIV/chrIV.gbff',
  ecoli: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
};

const REPOSITORY_ROOT = join(__dirname, '../..');

interface VisualCase {
  id: string;
  fixture: FixtureName;
  zoomStart: number;
  scrollTopStart?: number;
}

const CASES: VisualCase[] = [
  { id: 'puc19-z25', fixture: 'puc19', zoomStart: 25 },
  { id: 'puc19-z100', fixture: 'puc19', zoomStart: 100 },

  { id: 'chr1-z25', fixture: 's288c_chr1', zoomStart: 25, scrollTopStart: 50_000 },
  { id: 'chr1-z100', fixture: 's288c_chr1', zoomStart: 100, scrollTopStart: 50_000 },

  { id: 'chr4-z25', fixture: 's288c_chr4', zoomStart: 25, scrollTopStart: 100_000 },
  { id: 'chr4-z100', fixture: 's288c_chr4', zoomStart: 100, scrollTopStart: 100_000 },

  { id: 'ecoli-z25', fixture: 'ecoli', zoomStart: 25, scrollTopStart: 200_000 },
  { id: 'ecoli-z75', fixture: 'ecoli', zoomStart: 75, scrollTopStart: 200_000 },
];

async function waitCanvasSettled(page: Page, sinceT?: number): Promise<void> {
  await page.evaluate(() => document.fonts?.ready ?? Promise.resolve());

  await page.waitForFunction(
    () => typeof (window as unknown as DesktopTestWindow).__canvasContentReport === 'object',
    null,
    { timeout: 15000 }
  );

  await page.waitForFunction(
    (since) => {
      const w = window as unknown as DesktopTestWindow;
      const last = w.__lastCanvasRenderTime;
      if (typeof last !== 'number') return false;
      if (typeof since === 'number' && last <= since) return false;
      return performance.now() - last > 100;
    },
    sinceT ?? null,
    { timeout: 15000 }
  );

  await page.evaluate(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
}

test.describe('canvas visual regression @canvas-visual', () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  for (const c of CASES) {
    test(`${c.id} matches golden`, async ({ page }) => {
      await page.route(`**/harness-fixtures/${c.fixture}.gb`, (route) =>
        route.fulfill({
          contentType: 'text/plain',
          body: readFileSync(join(REPOSITORY_ROOT, FIXTURE_FILES[c.fixture])),
        })
      );
      await page.addInitScript(() => {
        const style = document.createElement('style');
        style.textContent = `
          [data-testid="sequence-scroll-container"]::-webkit-scrollbar { display: none; }
          [data-testid="sequence-scroll-container"] { scrollbar-width: none; }
        `;
        document.documentElement.appendChild(style);
      });

      const params = new URLSearchParams({
        harness: c.fixture,
        zoomStart: String(c.zoomStart),
      });
      await page.goto(`/?${params.toString()}`);

      await page.waitForSelector('[data-testid="harness-root"]', { timeout: 30000 });
      await page.waitForSelector('[data-testid="sequence-scroll-container"]', {
        timeout: 10000,
      });

      await waitCanvasSettled(page);

      if (c.scrollTopStart !== undefined) {
        const beforeSeed = await page.evaluate(
          () => (window as unknown as DesktopTestWindow).__lastCanvasRenderTime ?? 0
        );
        await page.evaluate((target) => {
          const el = document.querySelector<HTMLElement>(
            '[data-testid="sequence-scroll-container"]'
          );
          if (el) el.scrollTop = target;
        }, c.scrollTopStart);
        await waitCanvasSettled(page, beforeSeed);
      }

      const container = page.locator('[data-testid="sequence-scroll-container"]');
      await expect(container).toHaveScreenshot(`${c.id}.png`, {
        threshold: 0.05,
        maxDiffPixelRatio: 0.001,
        animations: 'disabled',
        caret: 'hide',
      });
    });
  }
});

// @electron-lane macos-gpu

import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { fixturePath, materializeFixtureFile } from './fixtures/git-workspace';
import { basename, join } from 'node:path';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const emptyOrfFile = join(workspace.dir, 'native-zero-orfs.gb');
    writeFileSync(
      emptyOrfFile,
      [
        'LOCUS       native-zero-orfs 9 bp    DNA     linear   SYN 22-OCT-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        '        1 atgaaataa',
        '//',
        '',
      ].join('\n')
    );
    await use({ ...workspace, files: [...workspace.files, emptyOrfFile] });
  },
});

const lodTest = test.extend({
  workspace: async ({ workspace }, use) => {
    const gbFile = join(workspace.dir, basename(fixturePath('linearReference')));
    materializeFixtureFile('linearReference', gbFile);
    await use({ ...workspace, gbFile, files: [...workspace.files, gbFile] });
  },
});

type ContentReport = {
  lodLevel: string;
  totalForwardOrfs: number;
  totalReverseOrfs: number;
  forwardOrfLineCount: number;
  zoomLevel: number | null;
  sequenceLength: number;
  isCircular: boolean;
} | null;

async function readReport(page: Page): Promise<ContentReport> {
  return page.evaluate(
    () =>
      (window as unknown as { __canvasContentReport?: ContentReport }).__canvasContentReport ?? null
  );
}

test.describe('Canvas2D ORF rendering across LOD (real worker pipeline)', () => {
  test.beforeEach(async ({ page, workspace }, testInfo) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 15_000,
    });
    await page.waitForSelector('[data-testid="sequence-wrap-mode"]');
    await waitForCanvasContent(page, { timeout: 15_000 }).catch(() => waitForPaintFlush(page, 2));
    await testInfo.attach('orf-initial-canvas-report', {
      body: JSON.stringify(await readReport(page)),
      contentType: 'application/json',
    });
  });

  test.afterEach(async ({ page }, testInfo) => {
    await testInfo.attach('orf-final-canvas-report', {
      body: JSON.stringify(await readReport(page)),
      contentType: 'application/json',
    });
  });

  lodTest('ORFs present at detail must remain present at feature LOD', async ({ page }) => {
    test.setTimeout(120_000);

    await page.click('[data-testid="toolbar-view-gear"]');
    const orfToggle = page.locator('[data-testid="toolbar-toggle-orfs"]');
    await expect(orfToggle).toBeVisible({ timeout: 10_000 });
    await orfToggle.click();
    await page.click('[data-testid="toolbar-view-gear"]');
    let atDetail: NonNullable<ContentReport> | null = null;
    await expect
      .poll(
        async () => {
          const report = await readReport(page);
          if (
            report &&
            report.lodLevel === 'detail' &&
            report.totalForwardOrfs + report.totalReverseOrfs > 0
          ) {
            atDetail = report;
            return true;
          }
          return false;
        },
        { timeout: 15_000 }
      )
      .toBe(true);
    if (!atDetail) {
      throw new Error('__canvasContentReport never reached detail LOD with ORFs');
    }

    const zoomOut = page.locator('[data-testid="toolbar-zoom-out"]');
    for (let i = 0; i < 40; i++) {
      const current = await readReport(page);
      if (current?.lodLevel === 'feature') break;
      await zoomOut.click();
      await expect
        .poll(
          async () => {
            const next = await readReport(page);
            return Boolean(
              next && (next.lodLevel !== current?.lodLevel || next.zoomLevel !== current?.zoomLevel)
            );
          },
          { timeout: 3_000 }
        )
        .toBe(true);
    }
    await expect
      .poll(
        async () => {
          const report = await readReport(page);
          if (!report || report.lodLevel !== 'feature') {
            return `lod=${report?.lodLevel ?? 'null'}`;
          }
          if (report.totalForwardOrfs + report.totalReverseOrfs <= 0) {
            return `orfs=0 ${JSON.stringify(report)}`;
          }
          return 'ok';
        },
        { timeout: 15_000 }
      )
      .toBe('ok');
  });

  test('a valid zero result remains zero after hiding and reopening ORFs', async ({ page }) => {
    await fileTreeItemByName(page, 'native-zero-orfs.gb').dblclick();
    const zeroTab = page.locator('[role="tab"][data-tab-label="native-zero-orfs"]');
    await expect(zeroTab).toHaveAttribute('aria-selected', 'true');
    const zeroContent = page.locator(`#tab-content-${await zeroTab.getAttribute('data-tab-id')}`);
    await expect(zeroContent.getByTestId('sequence-loaded')).toBeVisible();
    await expect(zeroContent.getByTestId('sequence-viewer-container')).toBeVisible();
    await page.getByTestId('toolbar-view-gear').click();
    await page.getByTestId('toolbar-toggle-orfs').click();
    await page.getByTestId('toolbar-view-gear').click();
    const status = page.getByTestId('orf-detection-status');
    await expect(status).toHaveAttribute('data-state', 'ready-empty');
    await expect(status).toHaveText('No open reading frames at this minimum length.');
    await expect(status.getByRole('button', { name: 'Retry ORF detection' })).toHaveCount(0);
    await expect
      .poll(async () => {
        const report = await readReport(page);
        return (
          report && {
            length: report.sequenceLength,
            circular: report.isCircular,
            count: report.totalForwardOrfs + report.totalReverseOrfs,
          }
        );
      })
      .toEqual({ length: 9, circular: false, count: 0 });
    await page.getByTestId('toolbar-view-gear').click();
    await page.getByTestId('toolbar-toggle-orfs').click();
    await page.getByTestId('toolbar-view-gear').click();
    await expect(status).toHaveCount(0);
    await page.getByTestId('toolbar-view-gear').click();
    await page.getByTestId('toolbar-toggle-orfs').click();
    await page.getByTestId('toolbar-view-gear').click();
    await expect(status).toHaveAttribute('data-state', 'ready-empty');
    await expect
      .poll(async () => {
        const report = await readReport(page);
        return (
          report && {
            length: report.sequenceLength,
            count: report.totalForwardOrfs + report.totalReverseOrfs,
          }
        );
      })
      .toEqual({ length: 9, count: 0 });
  });
});

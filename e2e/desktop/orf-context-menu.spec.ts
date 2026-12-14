import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import type { Page } from './base-fixtures';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const FIXTURE_ORF = `ATG${'AAA'.repeat(32)}AAATAA`;
const FIXTURE_PADDING = 'GGGGGGGGGGGGGGGG';
const FIXTURE_SEQUENCE = (FIXTURE_ORF + FIXTURE_PADDING).toLowerCase();

const FIXTURE_CONTENT = `LOCUS       pOrfTest    ${FIXTURE_SEQUENCE.length} bp    DNA     linear SYN 01-JAN-2024
DEFINITION  ORF context-menu fixture — forward ORF at bp 1..102.
ACCESSION   .
VERSION     .
FEATURES             Location/Qualifiers
     source          1..${FIXTURE_SEQUENCE.length}
ORIGIN
        1 ${FIXTURE_SEQUENCE}
//`;

const FIXTURE_PATH = '/mock/test/workspace/orf-context-fixture.gb';

async function openFixtureWithOrfsVisible(page: Page): Promise<void> {
  await ensureWorkspaceSelected(page);

  await page.evaluate(() => {
    try {
      localStorage.setItem('waypoint-orf-visible', 'true');
    } catch {}
  });

  await page.evaluate(
    ({ path, content }) => {
      const w = window as Record<string, unknown>;
      const mockUtils = w.__mockUtils as
        | { setMockFileContent: (path: string, content: string) => void }
        | undefined;
      if (!mockUtils) throw new Error('mockUtils not available');
      mockUtils.setMockFileContent(path, content);

      const testBridge = w.__test as { openFile: (path: string) => string } | undefined;
      if (!testBridge) throw new Error('window.__test not available');
      testBridge.openFile(path);
    },
    { path: FIXTURE_PATH, content: FIXTURE_CONTENT }
  );

  await page.waitForSelector('[data-testid="sequence-canvas-interactive"]', { timeout: 15000 });
  await waitForCanvasContent(page, { timeout: 15000 }).catch(() => waitForPaintFlush(page, 2));
}

function getInteractiveCanvas(page: Page) {
  return page.getByTestId('sequence-canvas-interactive');
}

test.describe('right-click ORF → Save as CDS @orf-context @evidence', () => {
  test.beforeEach(async ({ desktopPage }) => {
    await openFixtureWithOrfsVisible(desktopPage);
  });

  test('context menu shows "Add ORF as CDS" over an ORF chevron', async ({ desktopPage }) => {
    const canvas = getInteractiveCanvas(desktopPage);

    await canvas.click({ position: { x: 40, y: 55 }, button: 'right' });

    await expect(desktopPage.locator('text=/Add ORF as CDS/')).toBeVisible({ timeout: 5000 });
  });

  test('clicking "Add ORF as CDS" opens drawer with CDS draft pre-populated', async ({
    desktopPage,
  }) => {
    const canvas = getInteractiveCanvas(desktopPage);

    await canvas.click({ position: { x: 40, y: 55 }, button: 'right' });
    await expect(desktopPage.locator('text=/Add ORF as CDS/')).toBeVisible({ timeout: 5000 });
    await desktopPage.click('text=/Add ORF as CDS/');

    const typeInput = desktopPage.getByTestId('edit-type-input');
    await expect(typeInput).toHaveValue('CDS', { timeout: 5000 });
  });
});

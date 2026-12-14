import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, expect } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const FIXTURES_DIR = resolve(__dirname, '../../test-fixtures');
const PUC19_PATH = '/fixtures/sequences/circular/pUC19.gb';
const PUC19_DOCUMENT_ID = 'fixture:sequence:e2e190-puc19';
const PUC19_GB = readFileSync(join(FIXTURES_DIR, 'sequences/circular/pUC19.gb'), 'utf-8');
const VIEWER = 'sequence-viewer-container';

test.describe('renderer parity @evidence', () => {
  test('2D ORF rendering survives zoom-out LOD + shared residue control', async ({
    desktopPage,
    applyScenario,
  }) => {
    const page = desktopPage;

    await page.evaluate(() => {
      try {
        localStorage.setItem('waypoint-orf-visible', 'true');
      } catch {}
    });

    const seq = parseGenBankFull(PUC19_GB);
    const base: AppScenario = {};
    await applyScenario(
      withSequenceFile(
        withSequenceTab(base, {
          documentId: PUC19_DOCUMENT_ID,
          sourcePath: PUC19_PATH,
          label: 'pUC19.gb',
        }),
        { documentId: PUC19_DOCUMENT_ID, sourcePath: PUC19_PATH, sequence: seq }
      )
    );

    await page.waitForSelector(`[data-testid="${VIEWER}"]`, { timeout: 15_000 });
    await page.waitForSelector('[data-testid="sequence-wrap-mode"]');
    await waitForCanvasContent(page, { timeout: 15_000 }).catch(() => waitForPaintFlush(page, 2));

    await assertCanvasHasContent(page, VIEWER, { minNonBackground: 200 });

    await page.click('[data-testid="toolbar-view-gear"]');
    const residueToggle = page.locator('[data-testid="toolbar-toggle-residue-numbers"]');
    await expect(residueToggle).toBeVisible({ timeout: 10_000 });
    await residueToggle.click();
    await waitForPaintFlush(page, 3);
    await assertCanvasHasContent(page, VIEWER, { minNonBackground: 200 });

    await page.click('[data-testid="toolbar-view-gear"]');
    const zoomOut = page.locator('[data-testid="toolbar-zoom-out"]');
    for (let i = 0; i < 14; i++) {
      await zoomOut.click();
      await waitForPaintFlush(page, 1);
    }
    await waitForPaintFlush(page, 3);
    await assertCanvasHasContent(page, VIEWER, { minNonBackground: 200 });

    await page.click('[data-testid="toolbar-view-gear"]');
    await residueToggle.click();
    await waitForPaintFlush(page, 3);
    await assertCanvasHasContent(page, VIEWER, { minNonBackground: 200 });
  });
});

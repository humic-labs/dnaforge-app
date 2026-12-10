import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import type { Page } from './base-fixtures';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const FIXTURE_CONTENT = `LOCUS       pClickUX     240 bp    DNA     linear SYN 01-JAN-2024
DEFINITION  Click-UX regression fixture — CDS at bp 1..120 for deterministic
            pill coordinates at the top of the canvas.
ACCESSION   .
VERSION     .
FEATURES             Location/Qualifiers
     CDS             1..120
                     /label="ClickUXTestCDS"
ORIGIN
        1 atgaaaaaag gtgcaagcga ggttttatgt cattcaagac cacgaagaca
       51 aaagcgttga agcaaagaaa gctgcggcca atgaagctaa actaaaagca
      101 acagctgaaa aagaaaaaaa aaaa
//`;

const FIXTURE_PATH = '/mock/test/workspace/click-ux-fixture.gb';

async function openFixture(page: Page): Promise<void> {
  await ensureWorkspaceSelected(page);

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

async function readCanvasSelection(page: Page): Promise<{ start: number; end: number } | null> {
  return await page.evaluate((p) => {
    const w = window as unknown as {
      __test?: {
        canvasInteraction?: Record<
          string,
          { canvasSelection: { start: number; end: number } | null }
        >;
      };
    };
    return w.__test?.canvasInteraction?.[p]?.canvasSelection ?? null;
  }, FIXTURE_PATH);
}

const PILL_X = 40;
const PILL_Y = 50;

test.describe('canvas click-UX semantics @click-ux @evidence', () => {
  test.beforeEach(async ({ desktopPage }) => {
    await openFixture(desktopPage);
  });

  test('shift-click commits a range that the bridge records', async ({ desktopPage }) => {
    const canvas = getInteractiveCanvas(desktopPage);
    await canvas.click({ position: { x: 50, y: 50 } });
    await canvas.click({ position: { x: 250, y: 50 }, modifiers: ['Shift'] });
    await expect.poll(() => readCanvasSelection(desktopPage)).not.toBeNull();
  });

  test('single click on annotation pill clears any prior range', async ({ desktopPage }) => {
    const canvas = getInteractiveCanvas(desktopPage);

    await canvas.click({ position: { x: 50, y: 50 } });
    await canvas.click({ position: { x: 250, y: 50 }, modifiers: ['Shift'] });
    await expect.poll(() => readCanvasSelection(desktopPage)).not.toBeNull();

    await canvas.click({ position: { x: PILL_X, y: PILL_Y } });
    await expect.poll(() => readCanvasSelection(desktopPage)).toBeNull();
    // window: selection must stay cleared past a delayed restore.
    await desktopPage.waitForTimeout(150);
    expect(await readCanvasSelection(desktopPage)).toBeNull();
  });

  test('double click on annotation pill commits the annotation range', async ({ desktopPage }) => {
    const canvas = getInteractiveCanvas(desktopPage);

    await canvas.dblclick({ position: { x: PILL_X, y: PILL_Y } });
    await expect.poll(() => readCanvasSelection(desktopPage)).toMatchObject({ start: 0, end: 119 });
  });

  test('single click then double click commits the range (regression for stale-clear)', async ({
    desktopPage,
  }) => {
    const canvas = getInteractiveCanvas(desktopPage);

    await canvas.click({ position: { x: PILL_X, y: PILL_Y } });
    await waitForPaintFlush(desktopPage, 2);
    await canvas.dblclick({ position: { x: PILL_X, y: PILL_Y } });
    await expect.poll(() => readCanvasSelection(desktopPage)).toMatchObject({ start: 0, end: 119 });
  });
});

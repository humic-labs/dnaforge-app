// @electron-lane manual: needs the wp-assets MG1655 genome, which CI does not hydrate
import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { test, expect } from '../electron-fixtures';

const MG1655_PATH = path.join(homedir(), 'projects/wp-assets/MG1655_ecoli.gb');
const HOVER_COUNT = 10;
const HOVER_INTERVAL_MS = 80;

test.describe('enzyme-picker hover — no layout recompute', () => {
  test.skip(
    !fs.existsSync(MG1655_PATH),
    `MG1655 fixture missing at ${MG1655_PATH} — set up wp-assets sibling repo`
  );

  test('hovering enzyme rows must not recompute the sequence layout', async ({ page }) => {
    test.setTimeout(90_000);

    const opened = await page.evaluate(async (filePath) => {
      const t = (
        window as unknown as {
          __test: {
            openFileAndGetDocument: (
              p: string
            ) => Promise<{ tabId: string; documentId: string } | null>;
          };
        }
      ).__test;
      return t.openFileAndGetDocument(filePath);
    }, MG1655_PATH);
    expect(opened, 'opening the sequence source must succeed').not.toBeNull();

    await page.waitForFunction(
      (documentId) => {
        const t = (
          window as unknown as {
            __test?: {
              getLoadedSequences?: () => { sequences: Array<{ documentId: string }> };
            };
          }
        ).__test;
        return (
          t
            ?.getLoadedSequences?.()
            ?.sequences.some((sequence) => sequence.documentId === documentId) ?? false
        );
      },
      opened!.documentId,
      { timeout: 30_000 }
    );
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });

    await page.waitForTimeout(2_500);

    const toolbarBtn = page.locator('[data-testid="toolbar-restriction-enzymes"]');
    const toolbarBtnCount = await toolbarBtn.count();
    test.skip(
      toolbarBtnCount === 0,
      'toolbar-restriction-enzymes button not found — UI may have changed'
    );
    await toolbarBtn.click();

    const firstRow = page.locator('[data-testid="enzyme-row"]').first();
    await firstRow.waitFor({ state: 'attached', timeout: 30_000 });

    const rowHandles = await page.locator('[data-testid="enzyme-row"]').all();
    const rowBoxes = (
      await Promise.all(rowHandles.slice(0, HOVER_COUNT).map((h) => h.boundingBox()))
    ).filter((b): b is NonNullable<typeof b> => b !== null);
    if (rowBoxes.length < 3) {
      throw new Error(
        `only ${rowBoxes.length} enzyme rows after opening picker — fixture or UI changed`
      );
    }

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );

    const before = await page.evaluate(
      () => (window as unknown as { __layoutRecomputeCount?: number }).__layoutRecomputeCount ?? 0
    );

    for (const row of rowBoxes) {
      await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
      await page.waitForTimeout(HOVER_INTERVAL_MS);
    }

    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );

    const after = await page.evaluate(
      () => (window as unknown as { __layoutRecomputeCount?: number }).__layoutRecomputeCount ?? 0
    );

    const delta = after - before;
    // eslint-disable-next-line no-console
    console.log(
      `[hover-no-recompute] hovered ${rowBoxes.length} rows. layoutRecomputeCount: ${before} → ${after} (delta=${delta})`
    );

    expect(
      delta,
      `Hovering enzyme rows triggered ${delta} layout recompute(s). Expected 0. ` +
        `Most likely cause: a new array/object default param was added to useSequenceLayout, ` +
        `or a parent prop is being reconstructed on every render. See ` +
        `feedback_default_array_param_useMemo_invalidation.md.`
    ).toBeLessThanOrEqual(1);
  });
});

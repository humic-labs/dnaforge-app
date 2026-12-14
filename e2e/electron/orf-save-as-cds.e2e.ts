// @electron-lane linux
import { test, expect, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';
import { readFileSync } from 'fs';
import { basename } from 'path';
import { openOrfContextMenuAtBp } from './helpers/orf-context-menu';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.describe('right-click ORF → Save as CDS persists to disk', () => {
  test('save → readback shows new CDS with /translation and the sequence genetic code', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);
    const source = readFileSync(workspace.gbFile, 'utf8');
    const geneticCode = /\/transl_table="?(\d+)/u.exec(source)?.[1] ?? '1';
    const codedFeatures = (genbank: string) =>
      genbank.match(new RegExp(`/transl_table="?${geneticCode}"?\\s`, 'gu'))?.length ?? 0;

    await page.evaluate(() => {
      try {
        localStorage.setItem('waypoint-orf-visible', 'true');
      } catch {}
    });

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const report = (
              window as unknown as {
                __canvasContentReport?: {
                  totalForwardOrfs?: number;
                  totalReverseOrfs?: number;
                };
              }
            ).__canvasContentReport;
            return (report?.totalForwardOrfs ?? 0) + (report?.totalReverseOrfs ?? 0);
          }),
        {
          timeout: 15_000,
          message: 'ORF layout never published rendered ORF content',
        }
      )
      .toBeGreaterThan(0);

    await openOrfContextMenuAtBp(page, 700);

    await page.click('text=/Add ORF as CDS/');
    await expect(page.getByTestId('edit-type-input')).toHaveValue('CDS', { timeout: 5000 });

    await expect(page.locator('[data-testid^="annotation-row-"]').first()).toBeVisible({
      timeout: 5000,
    });
    const countBefore = await page.locator('[data-testid^="annotation-row-"]').count();
    expect(countBefore).toBeGreaterThan(0);

    await page.click('[data-testid="add-save-button"]');
    await expect(page.locator('[data-testid="annotation-add-form"]')).not.toBeVisible({
      timeout: 5000,
    });
    await expect
      .poll(() => page.locator('[data-testid^="annotation-row-"]').count(), { timeout: 5000 })
      .toBeGreaterThan(countBefore);

    await page.evaluate(async (path) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as unknown as DesktopTestWindow).__test?.saveSequence?.(path);
    }, documentId);
    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8'), { timeout: 15_000 })
      .toMatch(/\/translation="/);

    const content = readFileSync(workspace.gbFile, 'utf8');
    expect(content).toMatch(/CDS\s+(?:complement\()?\d+\.\.\d+/);
    expect(codedFeatures(content)).toBe(codedFeatures(source) + 1);
    expect(content).toMatch(/\/translation="/);
  });
});

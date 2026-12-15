// @electron-lane linux
import { join } from 'node:path';

import { test, expect } from './electron-fixtures';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const SNAPGENE_SAMPLE = join(__dirname, '../../test-fixtures/sequences/snapgene/sample-f.dna');

test.describe('SnapGene .dna open workflow', () => {
  test('opens a real .dna file with sequence, topology, features, and primer intact', async ({
    page,
  }) => {
    await page.waitForFunction(
      () => !!(window as unknown as DesktopTestWindow).__test?.openFileAndGetDocument,
      null,
      {
        timeout: 30_000,
      }
    );
    await page.evaluate(async () => {
      await (window as unknown as DesktopTestWindow).__test?.dismissWelcome?.();
      (window as unknown as DesktopTestWindow).__test?.closeAllTabs?.();
    });

    const open = await page.evaluate(async (path) => {
      try {
        const opened = await (window as unknown as DesktopTestWindow).__test.openFileAndGetDocument(
          path
        );
        return opened
          ? { ok: true as const, documentId: opened.documentId as string }
          : { ok: false as const, error: 'open returned no sequence document' };
      } catch (error: unknown) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }, SNAPGENE_SAMPLE);
    if (!open.ok) throw new Error(`openSequenceTab failed: ${open.error}`);

    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 30_000,
    });

    const report = await page.evaluate((documentId) => {
      const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
      const seq = store.getSequence(documentId) as
        | {
            name: string;
            length: number;
            circular?: boolean;
            annotations: Array<{
              name: string;
              type: string;
              start: number;
              end: number;
              direction: number;
            }>;
          }
        | undefined;
      if (!seq) return null;
      return {
        name: seq.name,
        length: seq.length,
        circular: seq.circular,
        annotations: seq.annotations.map((annotation) => ({
          name: annotation.name,
          type: annotation.type,
          start: annotation.start,
          end: annotation.end,
          direction: annotation.direction,
        })),
      };
    }, open.documentId);

    expect(report).not.toBeNull();
    expect(report).toMatchObject({
      name: 'Sample',
      length: 1000,
      circular: true,
    });
    expect(report?.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'FeatureB',
          type: 'terminator',
          start: 400,
          end: 724,
          direction: -1,
        }),
        expect.objectContaining({
          name: 'FeatureA',
          type: 'rep_origin',
          start: 161,
          end: 241,
          direction: 1,
        }),
        expect.objectContaining({
          name: 'Primer 1',
          type: 'primer_bind',
          start: 752,
          end: 776,
          direction: 1,
        }),
      ])
    );
    expect(report?.annotations).toHaveLength(3);

    await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
      minNonBackground: 200,
    });
  });
});

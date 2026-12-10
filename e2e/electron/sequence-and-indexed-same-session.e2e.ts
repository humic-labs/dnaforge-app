// @electron-lane linux
import { basename } from 'node:path';
import { ELECTRON_E2E_API_PORT, expect, fileTreeItemByName, test } from './electron-fixtures';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

const GRCH38_LENGTH_BP = 3_088_269_832;

async function waitForSidecar(): Promise<void> {
  const healthUrl = `http://127.0.0.1:${ELECTRON_E2E_API_PORT}/health`;
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(healthUrl);
          return response.ok;
        } catch {
          return false;
        }
      },
      { timeout: 60_000, message: `sidecar /health never came up at ${healthUrl}` }
    )
    .toBe(true);
}

test('sequence-linear WebGL and indexed-linear both draw in one session', async ({
  page,
  workspace,
}) => {
  test.setTimeout(240_000);
  const sequenceName = basename(workspace.gbFile);
  await waitForSidecar();

  await fileTreeItemByName(page, sequenceName).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });
  await page.waitForSelector('[data-testid="sequence-wrap-mode"]');
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 10_000 });
  await assertCanvasHasContentEventually(
    page,
    'sequence-viewer-container',
    {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      minNonBackground: 200,
    },
    { timeout: 15_000 }
  );

  const opened = await page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        __test?: {
          openReferenceAssembly?: (id: string) => Promise<{ ok?: boolean; reason?: string }>;
        };
      }
    ).__test;
    return (await bridge?.openReferenceAssembly?.('grch38')) ?? null;
  });
  expect(opened, `openReferenceAssembly(grch38) failed: ${JSON.stringify(opened)}`).toMatchObject({
    ok: true,
  });

  await expect(page.locator('[data-testid="indexed-genome-tab"]')).toBeVisible({
    timeout: 120_000,
  });
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const renderer = (
            window as unknown as {
              __webglRenderer?: { genome?: { length?: number } };
            }
          ).__webglRenderer;
          return renderer?.genome?.length ?? 0;
        }),
      { timeout: 180_000, intervals: [500, 1_000, 2_000] }
    )
    .toBe(GRCH38_LENGTH_BP);
  await expect(page.locator('[data-testid="indexed-genome-webgl-map"] canvas')).toBeVisible({
    timeout: 30_000,
  });
  await assertCanvasHasContentEventually(
    page,
    'indexed-genome-webgl-map',
    { minNonBackground: 50 },
    { timeout: 15_000 }
  );
  const overlayName = (product: 'sequence' | 'indexed') =>
    page.evaluate((key) => {
      const hooks = window as unknown as {
        __webglRendererByProduct?: Record<
          string,
          { annotationOverlay?: { constructor?: { name?: string } } }
        >;
        __webglRenderer?: { annotationOverlay?: { constructor?: { name?: string } } };
      };
      const renderer = hooks.__webglRendererByProduct?.[key] ?? hooks.__webglRenderer;
      return renderer?.annotationOverlay?.constructor?.name ?? null;
    }, product);

  await expect
    .poll(() => overlayName('indexed'), { timeout: 15_000 })
    .toBe('IndexedAnnotationOverlay');

  await page.getByRole('tab', { name: basename(sequenceName, '.gb') }).click();
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 15_000,
  });
  await assertCanvasHasContentEventually(
    page,
    'sequence-viewer-container',
    {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      minNonBackground: 200,
    },
    { timeout: 15_000 }
  );
  await expect
    .poll(() => overlayName('sequence'), { timeout: 15_000 })
    .toBe('SequenceAnnotationOverlay');

  await page.getByRole('tab', { name: /GRCh38|Human/ }).click();
  await expect(page.locator('[data-testid="indexed-genome-tab"]')).toBeVisible({ timeout: 15_000 });
  await assertCanvasHasContentEventually(
    page,
    'indexed-genome-webgl-map',
    { minNonBackground: 50 },
    { timeout: 15_000 }
  );
  await expect
    .poll(() => overlayName('indexed'), { timeout: 15_000 })
    .toBe('IndexedAnnotationOverlay');
});

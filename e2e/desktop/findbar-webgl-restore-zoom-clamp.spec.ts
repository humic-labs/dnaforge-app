import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-1570-restore-zoom-clamp-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1570-restore-zoom-clamp-puc19';

const EXTREME_STALE_ZOOM = 500;

function puc19Scenario(): AppScenario {
  const text = readFileSync(PUC19_FIXTURE, 'utf-8');
  const sequence = parseGenBankFull(text);
  return withSequenceTab(
    withSequenceFile(
      {},
      {
        documentId: DOCUMENT_ID,
        sourcePath: MOCK_PATH,
        sequence,
        fileContent: text,
      }
    ),
    { documentId: DOCUMENT_ID, sourcePath: MOCK_PATH, label: 'pUC19.gb' }
  );
}

async function seedExtremeStaleZoom(page: Page): Promise<void> {
  await page.evaluate(
    ({ path, zoom }) => {
      const key = `waypoint:sequence-view-state:${path}`;
      const existing = JSON.parse(localStorage.getItem(key) ?? '{}');
      localStorage.setItem(
        key,
        JSON.stringify({ ...existing, surfaces: { webgl: true }, webglZoom: zoom })
      );
    },
    { path: DOCUMENT_ID, zoom: EXTREME_STALE_ZOOM }
  );
}

async function webglCamera(
  page: Page
): Promise<{ zoom: number | null; bounds: { min: number; max: number } | null }> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: {
        workspaceViewer?: {
          getWebglCameraZoom?: () => number | null;
          getWebglCameraZoomBounds?: () => { min: number; max: number } | null;
        };
      };
    };
    return {
      zoom: w.__test?.workspaceViewer?.getWebglCameraZoom?.() ?? null,
      bounds: w.__test?.workspaceViewer?.getWebglCameraZoomBounds?.() ?? null,
    };
  });
}

test('a persisted extreme WebGL zoom is clamped to the renderer bounds on restore, not replayed raw', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);

  await seedExtremeStaleZoom(desktopPage);
  await applyScenario(puc19Scenario());
  await expect(desktopPage.locator('[data-testid="sequence-loaded"]')).toBeVisible({
    timeout: 10000,
  });

  await expect
    .poll(
      () =>
        desktopPage.evaluate(() => {
          const w = window as unknown as {
            __test?: {
              workspaceViewer?: {
                getWebglCameraRestoreStatus?: () => {
                  phase: string;
                  appliedFrames: number;
                };
              };
            };
          };
          return w.__test?.workspaceViewer?.getWebglCameraRestoreStatus?.() ?? null;
        }),
      { timeout: 10_000 }
    )
    .toMatchObject({ phase: 'settled', appliedFrames: 10 });

  await expect
    .poll(
      async () => {
        const { zoom, bounds } = await webglCamera(desktopPage);
        return (
          zoom !== null && bounds !== null && zoom <= bounds.max && zoom !== EXTREME_STALE_ZOOM
        );
      },
      { timeout: 10_000 }
    )
    .toBe(true);

  const { zoom, bounds } = await webglCamera(desktopPage);
  expect(zoom).not.toBeNull();
  expect(bounds).not.toBeNull();
  expect(zoom as number).toBeLessThanOrEqual((bounds as { max: number }).max);
  expect(zoom as number).not.toBe(EXTREME_STALE_ZOOM);
});

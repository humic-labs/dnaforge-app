import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-1570-restore-loop-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1570-restore-loop-puc19';

const STALE_WEBGL_ZOOM = 8;
const STALE_WEBGL_CENTER_BP = 2000;
const STALE_CAMERA_CENTER = STALE_WEBGL_CENTER_BP - 1;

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

async function widenRestoreLoopWindow(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.requestAnimationFrame = (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 100) as unknown as number;
  });
}

async function seedStaleWebglCamera(page: Page): Promise<void> {
  await page.evaluate(
    ({ path, zoom, centerBp }) => {
      const key = `waypoint:sequence-view-state:${path}`;
      const existing = JSON.parse(localStorage.getItem(key) ?? '{}');
      localStorage.setItem(
        key,
        JSON.stringify({
          ...existing,
          surfaces: { webgl: true },
          webglZoom: zoom,
          webglCenterBp: centerBp,
        })
      );
    },
    { path: DOCUMENT_ID, zoom: STALE_WEBGL_ZOOM, centerBp: STALE_WEBGL_CENTER_BP }
  );
}

async function mapCameraCenter(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: { workspaceViewer?: { getWebglCameraCenter?: () => number | null } };
    };
    return w.__test?.workspaceViewer?.getWebglCameraCenter?.() ?? null;
  });
}

async function webglRestorePhase(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: {
        workspaceViewer?: {
          getWebglCameraRestoreStatus?: () => { phase: string };
        };
      };
    };
    return w.__test?.workspaceViewer?.getWebglCameraRestoreStatus?.().phase ?? null;
  });
}

test('a FindBar navigation landing inside the WebGL camera restore-loop window is not clobbered back to the stale persisted position', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);

  await seedStaleWebglCamera(desktopPage);
  await widenRestoreLoopWindow(desktopPage);
  await applyScenario(puc19Scenario());
  await expect(desktopPage.locator('[data-testid="sequence-loaded"]')).toBeVisible({
    timeout: 10000,
  });
  await expect.poll(() => webglRestorePhase(desktopPage)).toBe('running');

  await desktopPage.evaluate((useMeta) => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: useMeta,
        ctrlKey: !useMeta,
        bubbles: true,
      })
    );
  }, process.platform === 'darwin');
  await desktopPage.locator('[aria-label="Search pattern"]').fill('ATG');
  await expect(desktopPage.locator('[aria-live="polite"]')).toHaveText(/\d+ of \d+/, {
    timeout: 5000,
  });
  await desktopPage.locator('[aria-label="Search pattern"]').focus();
  await desktopPage.keyboard.press('Enter');
  await expect.poll(() => webglRestorePhase(desktopPage)).toBe('cancelled');

  for (let i = 0; i < 8; i++) {
    await desktopPage.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
    const center = await mapCameraCenter(desktopPage);
    expect(center).not.toBeNull();
    expect(Math.abs((center as number) - STALE_CAMERA_CENTER)).toBeGreaterThan(1);
  }
});

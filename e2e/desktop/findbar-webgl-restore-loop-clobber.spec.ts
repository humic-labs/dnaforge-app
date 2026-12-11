import { withPuc19Tab } from './helpers/sequence-fixtures';
import { resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';

const MOCK_PATH = '/workspace/E2E-1570-restore-loop-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1570-restore-loop-puc19';

const STALE_WEBGL_ZOOM = 8;
const STALE_WEBGL_CENTER_BP = 2000;
const STALE_CAMERA_CENTER = STALE_WEBGL_CENTER_BP - 1;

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
  await applyScenario(withPuc19Tab({}, DOCUMENT_ID, MOCK_PATH));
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

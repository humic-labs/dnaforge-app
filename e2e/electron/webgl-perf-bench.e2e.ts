// @electron-lane manual: WebGL diagnostic harness; needs WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1 and the MG1655 genome
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import { waitForPaintFlush } from '../helpers/wait-for-settled';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-perf-bench-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

test.skip(
  process.env.WAYPOINT_WEBGL_DIAGNOSTIC_E2E !== '1',
  'WebGL perf benchmark is opt-in; run with WAYPOINT_WEBGL_DIAGNOSTIC_E2E=1'
);

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');

async function openMG1655(page: Page) {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    (window as unknown as DesktopTestWindow).__skipWelcome = true;
  });
  await page.evaluate(async (p) => {
    await (window as unknown as DesktopTestWindow).__test.openSequenceTab(p);
  }, MG1655_PATH);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
}

async function measureRenderAfter(page: Page, label: string, action: string) {
  const elapsed = await page.evaluate(
    async ({ actionSrc }) => {
      const s = (window as unknown as DesktopTestWindow).__webglState;
      const r = (window as unknown as DesktopTestWindow).__webglRenderer;
      const waitFrame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));
      await waitFrame();
      await waitFrame();
      const before = {
        features: r._timings.features,
        backbone: r._timings.backbone,
        transform: r._timings.transform,
        highlight: r._timings.highlight,
      };
      const t0 = performance.now();
      // eslint-disable-next-line no-new-func
      new Function('s', 'r', actionSrc)(s, r);
      await waitFrame();
      await waitFrame();
      const t1 = performance.now();
      const after = {
        features: r._timings.features,
        backbone: r._timings.backbone,
        transform: r._timings.transform,
        highlight: r._timings.highlight,
      };
      return {
        totalMs: t1 - t0,
        subsystemsMs: after,
        deltaMs: {
          features: after.features - before.features,
          backbone: after.backbone - before.backbone,
          transform: after.transform - before.transform,
          highlight: after.highlight - before.highlight,
        },
      };
    },
    { actionSrc: action }
  );
  console.log(
    `[BENCH] ${label.padEnd(42)} total=${elapsed.totalMs.toFixed(1).padStart(6)}ms  ` +
      `Δfeatures=${elapsed.deltaMs.features.toFixed(1).padStart(5)}  ` +
      `Δbackbone=${elapsed.deltaMs.backbone.toFixed(1).padStart(5)}  ` +
      `Δhighlight=${elapsed.deltaMs.highlight.toFixed(1).padStart(5)}`
  );
  return elapsed;
}

test.describe('WebGL map performance benchmarks', () => {
  test('benchmark: highlight lifecycle + resize on MG1655', async ({ page }) => {
    test.setTimeout(300_000);
    await openMG1655(page);

    await page.evaluate(() => {
      const s = (window as unknown as DesktopTestWindow).__webglState;
      s.zoom = 1;
      s.viewOffset = 0;
      s.highlightRange = null;
      s.selectedIds.clear();
    });
    await waitForPaintFlush(page, 3);

    console.log('\n=== WebGL map benchmarks (MG1655, ~9000 features) ===');

    await measureRenderAfter(page, 'idle (no state change)', 'void 0;');

    await measureRenderAfter(
      page,
      'set highlight [1.0M, 1.5M]',
      's.highlightRange = [1_000_000, 1_500_000];'
    );

    await measureRenderAfter(
      page,
      'clear highlight',
      's.highlightRange = null; s.selectedIds.clear();'
    );

    await measureRenderAfter(
      page,
      'set wrapping highlight',
      's.highlightRange = [(window).__webglGenome.length - 500_000, 500_000];'
    );
    await measureRenderAfter(page, 'clear wrapping highlight', 's.highlightRange = null;');

    await measureRenderAfter(page, 'hoveredId change (fake)', 's.hoveredId = 42;');
    await measureRenderAfter(page, 'hoveredId change (back)', 's.hoveredId = 7;');

    await measureRenderAfter(page, 'zoom 1 → 5', 's.zoom = 5;');
    await measureRenderAfter(page, 'zoom 5 → 30', 's.zoom = 30;');
    await measureRenderAfter(page, 'zoom 30 → 1000', 's.zoom = 1000;');

    await measureRenderAfter(page, 'viewOffset 0 → 0.5', 's.viewOffset = 0.5;');

    await measureRenderAfter(
      page,
      'viewport width 400 → 600',
      's.width = 600; r.app.renderer.resize(s.width, s.height);'
    );
    await measureRenderAfter(
      page,
      'viewport width 600 → 1000',
      's.width = 1000; r.app.renderer.resize(s.width, s.height);'
    );
    await measureRenderAfter(
      page,
      'viewport height 200 → 400',
      's.height = 400; r.app.renderer.resize(s.width, s.height);'
    );
  });
});

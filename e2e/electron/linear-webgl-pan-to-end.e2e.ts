// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import {
  releaseSequenceFixtureProjects,
  stageSequenceFixtureInProject,
} from './helpers/project-sequence-fixture';
import { waitForPaintFlush } from '../helpers/wait-for-settled';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const LINEAR_FIXTURE = process.env.WAYPOINT_LINEAR_FIXTURE_PATH ?? fixturePath('linearReference');

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-pan-end-${process.pid}-${testInfo.workerIndex}`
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
      releaseSequenceFixtureProjects();
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

async function openLinear(page: Page): Promise<{ seqLen: number }> {
  await page.waitForFunction(
    () =>
      !!(window as unknown as { __test?: { openSequenceTab?: unknown } }).__test?.openSequenceTab,
    null,
    { timeout: 30_000 }
  );
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  const sequencePath = await stageSequenceFixtureInProject(page, LINEAR_FIXTURE);
  await page.evaluate(async (p) => {
    await (
      window as unknown as { __test: { openSequenceTab: (path: string) => Promise<void> } }
    ).__test.openSequenceTab(p);
  }, sequencePath);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as { __webglReady?: boolean }).__webglReady === true,
    null,
    { timeout: 90_000 }
  );
  return await page.evaluate(() => {
    const w = window as unknown as { __webglGenome?: { length: number; circular: boolean } };
    return { seqLen: w.__webglGenome?.length ?? 0 };
  });
}

test.describe('linear WebGL viewer — pan range must allow last bp at viewport center', () => {
  test('at zoom=1 (zoom-to-fit), viewOffset can reach 0.5 — last bp at center, not pinned at the right edge', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { seqLen } = await openLinear(page);
    expect(seqLen).toBeGreaterThan(1000);

    await page.evaluate(() => {
      const w = window as unknown as {
        __webglSetZoom?: (z: number) => void;
        __webglSetViewOffset?: (o: number) => void;
      };
      w.__webglSetZoom?.(1);
      w.__webglSetViewOffset?.(0);
    });
    await waitForPaintFlush(page, 2);

    await page.evaluate(() => {
      const w = window as unknown as { __webglState?: { viewOffset: number; zoom: number } };
      if (w.__webglState) w.__webglState.viewOffset = 0.5;
    });

    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r as () => void)))
    );
    // window: rAF clamp must finish. Polling "still at 0.5" passes at t=0.
    await page.waitForTimeout(100);

    const after = await page.evaluate(() => {
      const w = window as unknown as { __webglState?: { viewOffset: number; zoom: number } };
      return { viewOffset: w.__webglState?.viewOffset ?? null, zoom: w.__webglState?.zoom ?? null };
    });
    console.log('[probe] after writing viewOffset=0.5:', JSON.stringify(after));

    expect(
      after.viewOffset,
      `at zoom=1, the WebGL clamp must allow viewOffset to reach 0.5 ` +
        `so the last bp can be panned to viewport CENTER. ` +
        `Got viewOffset=${after.viewOffset}. ` +
        `Pre-fix this clamps to LINEAR_EDGE_OVERSCROLL_VIEWPORT_FRACTION (0.12). ` +
        `Fix: raise that constant to 0.5 so the user can scroll the WebGL ` +
        `viewer all the way to the chromosome end.`
    ).toBeGreaterThanOrEqual(0.49);
  });

  test('at zoom=1, viewOffset can reach -0.5 — first bp at center, symmetric with the end', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openLinear(page);

    await page.evaluate(() => {
      const w = window as unknown as {
        __webglSetZoom?: (z: number) => void;
        __webglState?: { viewOffset: number };
      };
      w.__webglSetZoom?.(1);
      if (w.__webglState) w.__webglState.viewOffset = -0.5;
    });
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r as () => void)))
    );
    // window: rAF clamp must finish. Polling "still at 0.5" passes at t=0.
    await page.waitForTimeout(100);

    const after = await page.evaluate(() => {
      const w = window as unknown as { __webglState?: { viewOffset: number } };
      return { viewOffset: w.__webglState?.viewOffset ?? null };
    });
    console.log('[probe] after writing viewOffset=-0.5:', JSON.stringify(after));

    expect(
      after.viewOffset,
      `at zoom=1, the WebGL clamp must allow viewOffset to reach -0.5 so the first bp can ` +
        `land at viewport center. Got ${after.viewOffset}. Pre-fix this clamps to ` +
        `-0.12 (the old overscroll). Symmetric counterpart of the scroll-to-end fix.`
    ).toBeLessThanOrEqual(-0.49);
  });

  test('at zoom=2, viewOffset can reach 0.75 — last bp at center when zoomed in', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openLinear(page);

    await page.evaluate(() => {
      const w = window as unknown as {
        __webglSetZoom?: (z: number) => void;
        __webglState?: { viewOffset: number };
      };
      w.__webglSetZoom?.(2);
      if (w.__webglState) w.__webglState.viewOffset = 0.75;
    });
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r as () => void)))
    );
    // window: rAF clamp must finish. Polling "still at 0.5" passes at t=0.
    await page.waitForTimeout(100);

    const after = await page.evaluate(() => {
      const w = window as unknown as { __webglState?: { viewOffset: number; zoom: number } };
      return { viewOffset: w.__webglState?.viewOffset ?? null, zoom: w.__webglState?.zoom ?? null };
    });
    console.log('[probe] zoom=2 after writing 0.75:', JSON.stringify(after));

    expect(
      after.viewOffset,
      `at zoom=2, the clamp must allow viewOffset up to 0.75 (= linearMaxViewOffset(2) + 0.5/2). ` +
        `Got ${after.viewOffset}. Pre-fix max is 0.56 (linearMaxViewOffset(2) + 0.12/2).`
    ).toBeGreaterThanOrEqual(0.74);
  });
});

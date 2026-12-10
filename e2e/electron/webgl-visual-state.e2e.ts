// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  createFixtureSequenceProject,
  fixtureSequenceProjectPath,
  mountFixtureSequenceProject,
} from './helpers/fixture-sequence-project';

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');

type ForcedNavigatorProfile = {
  platform: string;
  userAgent: string;
  hardwareConcurrency: number;
  deviceMemory: number;
};

const test = base.extend<{
  sequenceProject: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  sequenceProject: async ({}, use) => {
    const project = createFixtureSequenceProject('webgl-visual-state', [MG1655_PATH]);
    try {
      await use(project);
    } finally {
      project.cleanup();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-visual-state-${process.pid}-${testInfo.workerIndex}`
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
  page: async ({ electronApp, sequenceProject }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await mountFixtureSequenceProject(page, sequenceProject.dir);
    await use(page);
  },
});

async function openMG1655(page: Page, project: TestWorkspace): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(async () => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    (window as unknown as DesktopTestWindow).__skipWelcome = true;
    await (window as unknown as DesktopTestWindow).__test?.dismissWelcome?.();
    (window as unknown as DesktopTestWindow).__test?.closeAllTabs?.();
  });

  const open = await page.evaluate(
    async (path) => {
      try {
        (window as unknown as DesktopTestWindow).__webglReady = false;
        await (window as unknown as DesktopTestWindow).__test.openSequenceTab(path);
        return { ok: true };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    fixtureSequenceProjectPath(project.dir, MG1655_PATH)
  );
  if (!open.ok) throw new Error(`openSequenceTab failed: ${open.error}`);

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="sequence-minimap"][data-minimap-type="webgl"]') !==
        null && (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    { timeout: 90_000 }
  );
}

async function forceWebGLNavigator(page: Page, profile: ForcedNavigatorProfile): Promise<void> {
  await page.evaluate((forcedProfile) => {
    const defineNavigatorValue = (key: string, value: unknown) => {
      try {
        Object.defineProperty(Navigator.prototype, key, {
          configurable: true,
          get: () => value,
        });
      } catch {
        try {
          Object.defineProperty(navigator, key, {
            configurable: true,
            get: () => value,
          });
        } catch {}
      }
    };

    defineNavigatorValue('platform', forcedProfile.platform);
    defineNavigatorValue('userAgent', forcedProfile.userAgent);
    defineNavigatorValue('hardwareConcurrency', forcedProfile.hardwareConcurrency);
    defineNavigatorValue('deviceMemory', forcedProfile.deviceMemory);
  }, profile);
}

async function forceCapableWebGLHardware(page: Page): Promise<void> {
  await forceWebGLNavigator(page, {
    platform: 'MacIntel',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    hardwareConcurrency: 12,
    deviceMemory: 16,
  });
}

async function forceCapableWindowsWebGLHardware(page: Page): Promise<void> {
  await forceWebGLNavigator(page, {
    platform: 'Win32',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    hardwareConcurrency: 16,
    deviceMemory: 16,
  });
}

async function waitFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    }
  }, count);
}

async function readMG1655AutoQualitySnapshot(page: Page): Promise<{
  mode: string | null;
  preference: string | null;
  dpr: number;
  backingScaleX: number;
  backingScaleY: number;
  canvasWidth: number;
  clientWidth: number;
  maxZoom: number;
  zoom: number;
  pixelsPerBp: number;
  sequenceVisible: boolean;
  renderedBaseCount: number;
}> {
  return page.evaluate(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    const waitFramesLocal = async (count: number) => {
      for (let i = 0; i < count; i++) await waitFrame();
    };
    const snapshot = () => {
      const root = document.querySelector('[data-webgl-performance-mode]') as HTMLElement | null;
      const canvas = document.querySelector(
        '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
      ) as HTMLCanvasElement | null;
      const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
      const state = (window as unknown as DesktopTestWindow).__webglState;
      const maxZoom = renderer?.getMaxZoom?.(state) ?? 0;
      const targetZoom = maxZoom > 0 ? maxZoom * 0.98 : 0;
      if (targetZoom > 0) {
        (window as unknown as DesktopTestWindow).__webglSetZoom?.(targetZoom);
        if (state) state.zoom = targetZoom;
      }
      return { root, canvas, renderer, state, maxZoom };
    };

    const first = snapshot();
    await waitFramesLocal(8);
    const root = document.querySelector('[data-webgl-performance-mode]') as HTMLElement | null;
    const canvas = document.querySelector(
      '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
    ) as HTMLCanvasElement | null;
    const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
    const state = (window as unknown as DesktopTestWindow).__webglState;
    const path = renderer?.getCurrentPathMapper?.();
    const seqTrack = renderer?.sequenceTrack;
    const dpr = window.devicePixelRatio || 1;
    return {
      mode: root?.dataset.webglPerformanceMode ?? null,
      preference: root?.dataset.webglPerformancePreference ?? null,
      dpr,
      backingScaleX: canvas?.clientWidth ? canvas.width / canvas.clientWidth : 0,
      backingScaleY: canvas?.clientHeight ? canvas.height / canvas.clientHeight : 0,
      canvasWidth: canvas?.width ?? 0,
      clientWidth: canvas?.clientWidth ?? 0,
      maxZoom: first.maxZoom,
      zoom: state?.zoom ?? 0,
      pixelsPerBp: path?.pixelsPerBp ?? 0,
      sequenceVisible: path?.sequenceVisible === true,
      renderedBaseCount: seqTrack?.fwdMap?.size ?? 0,
    };
  });
}

function expectFullQualityAutoSnapshot(
  result: Awaited<ReturnType<typeof readMG1655AutoQualitySnapshot>>
): void {
  const expectedBackingScale = Math.min(2, Math.max(1, result.dpr));
  expect(result.mode).toBe('default');
  expect(result.preference).toBe('auto');
  expect(result.backingScaleX).toBeGreaterThanOrEqual(expectedBackingScale - 0.05);
  expect(result.backingScaleY).toBeGreaterThanOrEqual(expectedBackingScale - 0.05);
  expect(result.maxZoom).toBeGreaterThan(5_000);
  expect(result.pixelsPerBp).toBeGreaterThan(8);
  expect(result.sequenceVisible).toBe(true);
  expect(result.renderedBaseCount).toBeGreaterThanOrEqual(50);
}

test.describe('WebGL visual/state smoke', () => {
  test('auto MG1655 keeps high-DPI backing store and nucleotide zoom on capable hardware', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await forceCapableWebGLHardware(page);
    await openMG1655(page, sequenceProject);

    expectFullQualityAutoSnapshot(await readMG1655AutoQualitySnapshot(page));
  });

  test('auto MG1655 keeps full quality on capable Windows-shaped hardware', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await forceCapableWindowsWebGLHardware(page);
    await openMG1655(page, sequenceProject);

    expectFullQualityAutoSnapshot(await readMG1655AutoQualitySnapshot(page));
  });

  test('quality preference rebuilds the Pixi backing store after stability mode', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await forceCapableWebGLHardware(page);
    await openMG1655(page, sequenceProject);

    const result = await page.evaluate(async () => {
      const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const snapshot = () => {
        const root = document.querySelector('[data-webgl-performance-mode]') as HTMLElement | null;
        const canvas = document.querySelector(
          '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
        ) as HTMLCanvasElement | null;
        const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
        const state = (window as unknown as DesktopTestWindow).__webglState;
        return {
          mode: root?.dataset.webglPerformanceMode ?? null,
          preference: root?.dataset.webglPerformancePreference ?? null,
          stateMode: state?.performanceMode ?? null,
          dpr: window.devicePixelRatio || 1,
          backingScaleX: canvas?.clientWidth ? canvas.width / canvas.clientWidth : 0,
          maxZoom: renderer?.getMaxZoom?.(state) ?? 0,
        };
      };
      const waitForSnapshot = async (
        predicate: (value: ReturnType<typeof snapshot>) => boolean
      ) => {
        const started = performance.now();
        let latest = snapshot();
        while (performance.now() - started < 10_000) {
          await waitFrame();
          await waitFrame();
          latest = snapshot();
          if (predicate(latest)) return latest;
        }
        throw new Error(`Timed out waiting for WebGL snapshot: ${JSON.stringify(latest)}`);
      };

      const initial = snapshot();

      window.dispatchEvent(
        new CustomEvent('dnaforge:webgl-performance-preference', {
          detail: { value: 'stability' },
        })
      );
      const stability = await waitForSnapshot(
        (value) =>
          value.mode === 'stability' &&
          value.stateMode === 'stability' &&
          value.maxZoom > 0 &&
          value.maxZoom < initial.maxZoom / 2
      );

      window.dispatchEvent(
        new CustomEvent('dnaforge:webgl-performance-preference', {
          detail: { value: 'quality' },
        })
      );
      const quality = await waitForSnapshot((value) => {
        const expectedBackingScale = Math.min(2, Math.max(1, value.dpr));
        return (
          value.mode === 'default' &&
          value.preference === 'quality' &&
          value.stateMode === 'default' &&
          value.backingScaleX >= expectedBackingScale - 0.05
        );
      });

      return { initial, stability, quality };
    });

    expect(result.stability.mode).toBe('stability');
    expect(result.stability.maxZoom).toBeLessThan(result.initial.maxZoom / 2);
    expect(result.quality.mode).toBe('default');
    expect(result.quality.preference).toBe('quality');
    expect(result.quality.maxZoom).toBeGreaterThan(result.stability.maxZoom * 2);
  });

  test('dark mode reaches the WebGL canvas and render state', async ({ page, sequenceProject }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);

    const result = await page.evaluate(async () => {
      document.documentElement.classList.add('dark');
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const canvas = document.querySelector(
        '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
      ) as HTMLCanvasElement | null;
      return {
        themeMode: (window as unknown as DesktopTestWindow).__webglState?.themeMode,
        canvasBackground: canvas ? getComputedStyle(canvas).backgroundColor : null,
      };
    });

    expect(result.themeMode).toBe('dark');
    expect(result.canvasBackground).not.toBe('rgb(255, 255, 255)');
  });

  test('annotation labels use curved glyphs without oversized blurry text', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);

    const debug = await page.evaluate(async () => {
      const w = window as unknown as DesktopTestWindow;
      const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      w.__webglSetMorph(1);
      w.__webglSetZoom(150);
      w.__webglSetViewOffset(0.5);
      for (let i = 0; i < 8; i++) await waitFrame();

      const renderer = w.__webglRenderer;
      const overlay =
        renderer?.annotationOverlay ??
        renderer?.overlayRegistry?.overlays?.find((candidate: { id?: string }) => {
          return candidate.id === 'annotations';
        });
      const snap = overlay?.getDebugSnapshot?.();
      return {
        zoom: w.__webglState?.zoom,
        morph: w.__webglState?.morph,
        ...snap,
        nonZeroRotationCount:
          snap?.curvedGlyphRotations?.filter((rotation: number) => Math.abs(rotation) > 0.01)
            .length ?? 0,
      };
    });

    expect(debug?.morph).toBe(1);
    expect(debug?.curvedGlyphCount ?? 0).toBeGreaterThan(0);
    expect(Math.max(...debug.curvedGlyphFontSizes)).toBeLessThanOrEqual(16);
    expect(Math.min(...debug.curvedGlyphResolutions)).toBeGreaterThanOrEqual(2);
    expect(debug.nonZeroRotationCount).toBeGreaterThan(0);
  });

  test('drag selection immediately owns cursor/highlight state', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__webglSetZoom(5);
      (window as unknown as DesktopTestWindow).__webglState.cursorPosition = 500_000;
      (window as unknown as DesktopTestWindow).__webglState.highlightRange = null;
    });
    await waitFrames(page);

    const canvas = page
      .locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas')
      .first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.move(box!.x + 80, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + 160, box!.y + box!.height / 2);
    await waitFrames(page);
    await page.mouse.up();

    const state = await page.evaluate(() => ({
      cursorPosition: (window as unknown as DesktopTestWindow).__webglState.cursorPosition,
      highlightRange: (window as unknown as DesktopTestWindow).__webglState.highlightRange,
    }));

    expect(state.cursorPosition).toBeNull();
    expect(state.highlightRange).not.toBeNull();
  });

  test('rendered cut-site labels and lines expose typed WebGL targets', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);

    const hit = await page.evaluate(async () => {
      const w = window as unknown as DesktopTestWindow;
      const renderer = w.__webglRenderer;
      const state = w.__webglState;
      const genome = w.__webglGenome;
      if (!renderer || !state || !genome) return null;

      const targetBpPerPixel = 20;
      state.zoom = Math.max(200, genome.length / (Math.max(1, state.width) * targetBpPerPixel));
      state.viewOffset = 0;
      renderer.render(state);
      const initialPath = renderer._layout;
      const margin = 100;
      let visibleBp: number | null = null;
      for (let i = 0; i < 2000; i++) {
        const bp = Math.floor((i / 2000) * Math.max(1, genome.length - 20));
        const pos = initialPath?.backboneAt?.(bp + 3);
        if (
          pos &&
          pos.x >= -margin &&
          pos.x <= state.width + margin &&
          pos.y >= -margin &&
          pos.y <= state.height + margin
        ) {
          visibleBp = bp;
          break;
        }
      }
      if (visibleBp == null) return null;

      const site = {
        enzyme: { name: 'E2E-EcoRI', recognition: 'GAATTC', cutTop: 1, cutBottom: 5 },
        position: visibleBp,
        cutPositionTop: visibleBp + 1,
        cutPositionBottom: visibleBp + 5,
        recognitionEnd: visibleBp + 6,
        overhang: '5prime',
      };

      renderer.setCutSites([site]);
      renderer.render(state);

      const path = renderer._layout;
      const top = path?.cutLineTopAt?.(site.cutPositionTop);
      if (!top) return null;
      return renderer.hitTestCutSite?.(top.x, top.y) ?? null;
    });

    expect(hit).toMatchObject({
      kind: 'cut-site',
      payload: {
        id: expect.stringMatching(/^E2E-EcoRI:\d+$/),
        enzymeName: 'E2E-EcoRI',
        recognitionStart: expect.any(Number),
        recognitionEnd: expect.any(Number),
      },
    });
  });

  test('Residue Numbers control reaches WebGL render state (plumbing/parity)', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await openMG1655(page, sequenceProject);

    const initial = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__webglState?.showResidueNumbers ?? false
    );
    expect(initial).toBe(false);

    await page.click('[data-testid="toolbar-view-gear"]');
    const residueToggle = page.locator('[data-testid="toolbar-toggle-residue-numbers"]');
    await expect(residueToggle).toBeVisible({ timeout: 10_000 });

    await residueToggle.click();
    await waitFrames(page, 3);
    const afterEnable = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__webglState?.showResidueNumbers ?? false
    );
    expect(afterEnable).toBe(true);

    await residueToggle.click();
    await waitFrames(page, 3);
    const afterDisable = await page.evaluate(
      () => (window as unknown as DesktopTestWindow).__webglState?.showResidueNumbers ?? false
    );
    expect(afterDisable).toBe(false);
  });
});

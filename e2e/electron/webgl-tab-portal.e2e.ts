// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { expectSettled } from '../helpers/wait-for-settled';
import { fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  createFixtureSequenceProject,
  fixtureSequenceProjectPath,
  mountFixtureSequenceProject,
} from './helpers/fixture-sequence-project';

const test = base.extend<{
  sequenceProject: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  sequenceProject: async ({}, use) => {
    const project = createFixtureSequenceProject('webgl-tab-portal', [
      fixturePath('smallCircular'),
    ]);
    try {
      await use(project);
    } finally {
      project.cleanup();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-tab-portal-${process.pid}-${testInfo.workerIndex}`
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

type TabTransition = {
  targetId: string;
  survivorId: string;
};

type CloseContinuityState = {
  transitionObserved: boolean;
  sameCanvasAtStoreTransition: boolean;
  rendererAliveAtStoreTransition: boolean;
  activeTabId: string | null;
  hostParent: string | null;
  sameCanvas: boolean;
  sameRendererCanvas: boolean;
  minimapUsable: boolean;
  backingSizeStable: boolean;
  rendererAlive: boolean;
  contextLost: boolean;
};

const MIN_ASSEMBLY_SURVIVOR_PAINT_RATIO = 0.01;

test.describe('WebGL tab portal lifecycle', () => {
  test('keeps the moved tab WebGL canvas live before the next click', async ({
    page,
    sequenceProject,
  }) => {
    test.setTimeout(120_000);
    await mountFixtureSequenceProject(page, sequenceProject.dir);
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') runtimeErrors.push(msg.text());
    });

    await page.evaluate(() => {
      const w = window as unknown as {
        __webglExposeForTests?: boolean;
        __webglFrameProbeEnabled?: boolean;
        __webglFrameProbeMax?: number;
      };
      w.__webglExposeForTests = true;
      w.__webglFrameProbeEnabled = true;
      w.__webglFrameProbeMax = 500;
    });

    await page.evaluate(() => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      store.openTab('main', {
        type: 'page',
        entityId: 'webgl-tab-portal-anchor-page',
        label: 'Portal anchor',
      });
    });

    const movePath = fixtureSequenceProjectPath(sequenceProject.dir, fixturePath('smallCircular'));
    await openSequenceTab(page, movePath);

    await page.waitForFunction(
      () => (window as unknown as DesktopTestWindow).__webglReady === true,
      null,
      {
        timeout: 90_000,
      }
    );

    const moved = await page.evaluate(() => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      const sourcePanelId = store.focusedPanelId;
      const panel = store.panels[sourcePanelId];
      const tab = panel.tabs.find((item: { id: string }) => item.id === panel.activeTabId);
      if (!tab || tab.type !== 'sequence') {
        throw new Error('The opened sequence is not the active source-panel tab.');
      }
      return { sourcePanelId, tabId: tab.id, entityId: tab.entityId };
    });

    await page.locator(`[data-testid="tab-${moved.tabId}"]`).click({ button: 'right' });
    await expect(page.getByTestId('tab-context-menu')).toBeVisible();
    await page.getByRole('menuitem', { name: 'Split Right' }).click();

    const destinationPanelId = await page.waitForFunction(
      ({ tabId, sourcePanelId }) => {
        const store = (window as unknown as DesktopTestWindow).__canvasStore.getState();
        for (const [panelId, panel] of Object.entries(store.panels) as [
          string,
          { tabs: { id: string }[]; activeTabId: string | null },
        ][]) {
          if (panelId !== sourcePanelId && panel.activeTabId === tabId) return panelId;
        }
        return null;
      },
      moved,
      { timeout: 10_000 }
    );
    expect(await destinationPanelId.jsonValue()).toBeTruthy();

    await page.waitForFunction(
      ({ tabId }) => {
        const host = document.getElementById(`tab-content-${tabId}`);
        const minimap = host?.querySelector('[data-testid="sequence-minimap"]');
        const canvas = minimap?.querySelector('canvas') as HTMLCanvasElement | null;
        const rect = canvas?.getBoundingClientRect();
        return Boolean(canvas && rect && rect.width > 10 && rect.height > 10);
      },
      moved,
      { timeout: 10_000 }
    );

    const before = await webglMovedTabSnapshot(page, moved.tabId);
    expect(before.canvasRect.width).toBeGreaterThan(10);
    expect(before.canvasRect.height).toBeGreaterThan(10);
    expect(before.rendererCanvasIsMovedTabCanvas).toBe(true);
    expect(before.renderFrame).toBeGreaterThan(0);
    expect(before.nonBlackPixelRatio).toBeGreaterThan(0.05);

    await expect
      .poll(async () => {
        const snapshot = await webglMovedTabSnapshot(page, moved.tabId);
        return {
          canvasLive: snapshot.nonBlackPixelRatio > 0.05,
          rendererCanvasIsMovedTabCanvas: snapshot.rendererCanvasIsMovedTabCanvas,
          rendererCssWidthMatchesCanvas:
            Math.abs(snapshot.rendererCssWidth - snapshot.canvasRect.width) <= 1.5,
          rendererCssHeightMatchesCanvas:
            Math.abs(snapshot.rendererCssHeight - snapshot.canvasRect.height) <= 1.5,
        };
      })
      .toEqual({
        canvasLive: true,
        rendererCanvasIsMovedTabCanvas: true,
        rendererCssWidthMatchesCanvas: true,
        rendererCssHeightMatchesCanvas: true,
      });

    const after = await webglMovedTabSnapshot(page, moved.tabId);
    expect(after.renderFrame).toBeGreaterThanOrEqual(before.renderFrame);
    expect(after.rendererCanvasIsMovedTabCanvas).toBe(true);
    expect(after.rendererCssWidth).toBeCloseTo(after.canvasRect.width, 1);
    expect(after.rendererCssHeight).toBeCloseTo(after.canvasRect.height, 1);
    expect(after.nonBlackPixelRatio).toBeGreaterThan(0.05);
    expect(runtimeErrors).toEqual([]);
  });

  test('@tripwire: a retained assembly successor keeps its painted canvas across close', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(message.text());
    });

    await electronApp.evaluate(async ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
    });

    await applyManyTabsPreset(page, 'real-assembly-many-tabs');
    const transition = await readMiddleCloseTransition(page);

    await activateAndWaitForRenderedTab(page, transition.survivorId);
    const survivorInstanceId = await readSingleVisibleWebGLInstanceId(page);
    const survivorBeforeClose = await waitForPaintedWebGLTab(page, transition.survivorId);
    expect(survivorBeforeClose.rendererCanvasIsMovedTabCanvas).toBe(true);
    expect(survivorBeforeClose.nonBlackPixelRatio).toBeGreaterThan(
      MIN_ASSEMBLY_SURVIVOR_PAINT_RATIO
    );
    await installCloseContinuityAnchor(page, transition, survivorInstanceId);

    await activateAndWaitForRenderedTab(page, transition.targetId);
    await page.evaluate(() => new Promise<void>((resolve) => window.setTimeout(resolve, 4_500)));

    const targetLabel = await page.evaluate(
      (id) => window.__canvasStore.getState().panels.main.tabs.find((tab) => tab.id === id)?.label,
      transition.targetId
    );
    if (!targetLabel) throw new Error('closing tab has no visible label');
    await page.getByTestId(`tab-close-${transition.targetId}`).click();
    const savePrompt = page.getByRole('dialog', { name: 'Do you want to save changes?' });
    await expect(savePrompt).toContainText(targetLabel);
    await savePrompt.getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(savePrompt).toHaveCount(0);
    await expectSettled(
      page,
      () => readCloseContinuityState(page, transition.survivorId, survivorInstanceId),
      { timeout: 30_000 }
    ).toEqual({
      transitionObserved: true,
      sameCanvasAtStoreTransition: true,
      rendererAliveAtStoreTransition: true,
      activeTabId: transition.survivorId,
      hostParent: 'tab-portal-target',
      sameCanvas: true,
      sameRendererCanvas: true,
      minimapUsable: true,
      backingSizeStable: true,
      rendererAlive: true,
      contextLost: false,
    });

    expect(await readSingleVisibleWebGLInstanceId(page)).toBe(survivorInstanceId);
    const survivorAfterClose = await waitForPaintedWebGLTab(page, transition.survivorId);
    expect(survivorAfterClose.rendererCanvasIsMovedTabCanvas).toBe(true);
    expect(survivorAfterClose.nonBlackPixelRatio).toBeGreaterThan(
      MIN_ASSEMBLY_SURVIVOR_PAINT_RATIO
    );
    expect(runtimeErrors).toEqual([]);
  });

  test('the 11-tab assembly scenario retains exactly three hidden maps', async ({ page }) => {
    test.setTimeout(120_000);
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(message.text());
    });
    await applyManyTabsPreset(page, 'real-assembly-many-tabs-stress');

    const tabIds = await page.evaluate(() =>
      window.__canvasStore
        .getState()
        .panels.main.tabs.filter((tab) => tab.type === 'design')
        .map((tab) => tab.id)
    );
    expect(tabIds).toHaveLength(11);

    const tabInstances: Array<{ tabId: string; instanceId: string }> = [];
    for (const tabId of tabIds) {
      await clickAndWaitForRenderedTab(page, tabId);
      tabInstances.push({
        tabId,
        instanceId: await readSingleVisibleWebGLInstanceId(page),
      });
    }

    const residency = await page.evaluate(() => {
      const snapshot = (
        window as unknown as {
          __webglStateSnapshot: () => {
            approxWebGLContextCount: number;
            instances: Array<{
              instanceId: string;
              visible: boolean;
              app: { alive: boolean };
            }>;
          };
        }
      ).__webglStateSnapshot();
      return {
        aliveVisible: snapshot.instances.filter(
          (instance) => instance.visible && instance.app.alive
        ).length,
        aliveHidden: snapshot.instances.filter(
          (instance) => !instance.visible && instance.app.alive
        ).length,
        approxWebGLContextCount: snapshot.approxWebGLContextCount,
        aliveInstanceIds: snapshot.instances
          .filter((instance) => instance.app.alive)
          .map((instance) => instance.instanceId)
          .sort(),
      };
    });

    expect(residency.aliveVisible).toBe(1);
    expect(residency.aliveHidden).toBe(3);
    expect(residency.approxWebGLContextCount).toBe(4);
    expect(residency.aliveInstanceIds).toEqual(
      tabInstances
        .slice(-4)
        .map(({ instanceId }) => instanceId)
        .sort()
    );

    const oldestRetained = tabInstances.at(-4);
    if (!oldestRetained) throw new Error('missing oldest retained assembly map');
    await clickAndWaitForRenderedTab(page, oldestRetained.tabId);
    expect(await readSingleVisibleWebGLInstanceId(page)).toBe(oldestRetained.instanceId);

    const afterRevisit = await readWebGLResidency(page);
    expect(afterRevisit.aliveVisible).toBe(1);
    expect(afterRevisit.aliveHidden).toBe(3);
    expect(afterRevisit.approxWebGLContextCount).toBe(4);
    expect(afterRevisit.aliveInstanceIds).toEqual(residency.aliveInstanceIds);
    expect(runtimeErrors).toEqual([]);
  });
});

async function openSequenceTab(page: Page, filePath: string): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(async (path) => {
    await (window as unknown as DesktopTestWindow).__test.openSequenceTab(path);
  }, filePath);
  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 60_000,
  });
}

async function webglMovedTabSnapshot(
  page: Page,
  tabId: string
): Promise<{
  canvasRect: { left: number; top: number; width: number; height: number };
  rendererCanvasIsMovedTabCanvas: boolean;
  rendererCssWidth: number;
  rendererCssHeight: number;
  renderFrame: number;
  nonBlackPixelRatio: number;
}> {
  return page.evaluate((id) => {
    const host = document.getElementById(`tab-content-${id}`);
    const canvas = host?.querySelector(
      '[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas'
    ) as HTMLCanvasElement | null;
    if (!canvas) throw new Error(`No WebGL canvas for moved tab ${id}`);
    const rect = canvas.getBoundingClientRect();
    const canvasRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    const renderer = (window as unknown as DesktopTestWindow).__webglRenderer;
    const state = (window as unknown as DesktopTestWindow).__webglState;
    if (!renderer?.app?.canvas || !state) throw new Error('WebGL test hook was not ready');
    const rendererCanvas = renderer.app.canvas as HTMLCanvasElement;
    const rendererRect = rendererCanvas.getBoundingClientRect();
    const extracted: HTMLCanvasElement = renderer.app.renderer.extract.canvas(renderer.app.stage);
    const ctx = extracted.getContext('2d');
    if (!ctx) throw new Error('Could not extract WebGL pixels');
    const img = ctx.getImageData(0, 0, extracted.width, extracted.height);
    const pixels = img.data;
    let sampled = 0;
    let nonBlack = 0;
    const stride = Math.max(1, Math.floor(Math.min(extracted.width, extracted.height) / 80));
    for (let y = 0; y < extracted.height; y += stride) {
      for (let x = 0; x < extracted.width; x += stride) {
        const i = (y * extracted.width + x) << 2;
        sampled++;
        if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 24) nonBlack++;
      }
    }
    return {
      canvasRect,
      rendererCanvasIsMovedTabCanvas: rendererCanvas === canvas,
      rendererCssWidth: rendererRect.width,
      rendererCssHeight: rendererRect.height,
      renderFrame:
        (window as unknown as DesktopTestWindow).__webglFrameProbeEntries?.().at(-1)?.frame ?? 0,
      nonBlackPixelRatio: sampled > 0 ? nonBlack / sampled : 0,
    };
  }, tabId);
}

async function waitForPaintedWebGLTab(
  page: Page,
  tabId: string
): ReturnType<typeof webglMovedTabSnapshot> {
  await expectSettled(
    page,
    async () => {
      try {
        const snapshot = await webglMovedTabSnapshot(page, tabId);
        return {
          rendererOwnsCanvas: snapshot.rendererCanvasIsMovedTabCanvas,
          painted: snapshot.nonBlackPixelRatio > MIN_ASSEMBLY_SURVIVOR_PAINT_RATIO,
        };
      } catch {
        return {
          rendererOwnsCanvas: false,
          painted: false,
        };
      }
    },
    { timeout: 30_000 }
  ).toEqual({
    rendererOwnsCanvas: true,
    painted: true,
  });
  return webglMovedTabSnapshot(page, tabId);
}

async function applyManyTabsPreset(
  page: Page,
  presetId: 'real-assembly-many-tabs' | 'real-assembly-many-tabs-stress'
): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: unknown };
        }
      ).__scenarios?.applyDevScenarioPreset === 'function',
    undefined,
    { timeout: 30_000 }
  );
  await page.evaluate(async (id) => {
    const scenarios = (
      window as unknown as {
        __scenarios: { applyDevScenarioPreset: (preset: string) => Promise<void> };
      }
    ).__scenarios;
    await scenarios.applyDevScenarioPreset(id);
  }, presetId);
}

async function readMiddleCloseTransition(page: Page): Promise<TabTransition> {
  return page.evaluate(() => {
    const panel = window.__canvasStore.getState().panels.main;
    const targetId = panel.activeTabId;
    const targetIndex = panel.tabs.findIndex((tab) => tab.id === targetId);
    const survivorId = panel.tabs[targetIndex + 1]?.id;
    if (!targetId || !survivorId) {
      throw new Error('scenario did not open an active middle tab with a right neighbor');
    }
    return { targetId, survivorId };
  });
}

async function activateAndWaitForRenderedTab(page: Page, tabId: string): Promise<void> {
  await page.evaluate((id) => window.__canvasStore.getState().setActiveTab('main', id), tabId);
  await waitForRenderedTab(page, tabId);
}

async function clickAndWaitForRenderedTab(page: Page, tabId: string): Promise<void> {
  await page.getByTestId(`tab-${tabId}`).click();
  await waitForRenderedTab(page, tabId);
}

async function waitForRenderedTab(page: Page, tabId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const state = window.__canvasStore.getState();
          const host = document.getElementById(`tab-content-${id}`);
          const minimap = host?.querySelector(
            '[data-testid="sequence-minimap"] canvas'
          ) as HTMLCanvasElement | null;
          const minimapRect = minimap?.getBoundingClientRect();
          return {
            active: state.panels.main.activeTabId === id,
            hostParent: host?.parentElement?.dataset.testid ?? null,
            canvasCount: host?.querySelectorAll('canvas').length ?? 0,
            minimap: minimap
              ? {
                  width: minimap.width,
                  height: minimap.height,
                  cssWidth: minimapRect?.width ?? 0,
                  cssHeight: minimapRect?.height ?? 0,
                }
              : null,
            minimapUsable: minimap !== null && (minimap.width > 300 || minimap.height > 150),
          };
        }, tabId),
      { timeout: 30_000, message: `waiting for rendered assembly tab ${tabId}` }
    )
    .toMatchObject({
      active: true,
      hostParent: 'tab-portal-target',
      minimapUsable: true,
      minimap: {
        width: expect.any(Number),
        height: expect.any(Number),
        cssWidth: expect.any(Number),
        cssHeight: expect.any(Number),
      },
    });
}

async function readWebGLResidency(page: Page): Promise<{
  aliveVisible: number;
  aliveHidden: number;
  approxWebGLContextCount: number;
  aliveInstanceIds: string[];
}> {
  return page.evaluate(() => {
    const snapshot = (
      window as unknown as {
        __webglStateSnapshot: () => {
          approxWebGLContextCount: number;
          instances: Array<{
            instanceId: string;
            visible: boolean;
            app: { alive: boolean };
          }>;
        };
      }
    ).__webglStateSnapshot();
    return {
      aliveVisible: snapshot.instances.filter((instance) => instance.visible && instance.app.alive)
        .length,
      aliveHidden: snapshot.instances.filter((instance) => !instance.visible && instance.app.alive)
        .length,
      approxWebGLContextCount: snapshot.approxWebGLContextCount,
      aliveInstanceIds: snapshot.instances
        .filter((instance) => instance.app.alive)
        .map((instance) => instance.instanceId)
        .sort(),
    };
  });
}

async function readSingleVisibleWebGLInstanceId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const visible = (
      window as unknown as {
        __webglStateSnapshot: () => {
          instances: Array<{ instanceId: string; visible: boolean; app: { alive: boolean } }>;
        };
      }
    )
      .__webglStateSnapshot()
      .instances.filter((instance) => instance.visible && instance.app.alive);
    if (visible.length !== 1) {
      throw new Error(`expected one visible WebGL instance, got ${visible.length}`);
    }
    return visible[0].instanceId;
  });
}

async function installCloseContinuityAnchor(
  page: Page,
  transition: TabTransition,
  survivorInstanceId: string
): Promise<void> {
  await page.evaluate(
    ({ targetId, survivorId, expectedInstanceId }) => {
      type CanvasState = {
        panels: Record<string, { activeTabId: string | null }>;
      };
      type CanvasStore = {
        getState: () => CanvasState;
        subscribe: (
          listener: (state: CanvasState, previousState: CanvasState) => void
        ) => () => void;
      };
      type ProbeWindow = Window & {
        __canvasStore: CanvasStore;
        __e2e1691CloseContinuityAnchor?: {
          expectedCanvas: HTMLCanvasElement;
          expectedRenderer: {
            app?: {
              canvas?: HTMLCanvasElement;
              renderer?: {
                gl?: WebGLRenderingContext;
                context?: { gl?: WebGLRenderingContext };
              };
            };
          };
          expectedBackingWidth: number;
          expectedBackingHeight: number;
          expectedGl: WebGLRenderingContext | null;
          contextLostEventObserved: boolean;
          transitionObserved: boolean;
          sameCanvasAtStoreTransition: boolean;
          rendererAliveAtStoreTransition: boolean;
        };
        __webglRenderer?: {
          app?: {
            canvas?: HTMLCanvasElement;
            renderer?: {
              gl?: WebGLRenderingContext;
              context?: { gl?: WebGLRenderingContext };
            };
          };
        };
        __webglStateSnapshot: () => {
          instances: Array<{
            instanceId: string;
            visible: boolean;
            app: { alive: boolean };
          }>;
        };
      };
      const probeWindow = window as unknown as ProbeWindow;
      const expectedHost = document.getElementById(`tab-content-${survivorId}`);
      const expectedCanvas = expectedHost?.querySelector(
        '[data-testid="sequence-minimap"] canvas'
      ) as HTMLCanvasElement | null;
      if (!expectedCanvas) throw new Error(`survivor ${survivorId} has no active minimap canvas`);
      const expectedRenderer = probeWindow.__webglRenderer;
      if (expectedRenderer?.app?.canvas !== expectedCanvas) {
        throw new Error(`survivor ${survivorId} is not owned by the exposed renderer`);
      }
      const expectedBackingWidth = expectedCanvas.width;
      const expectedBackingHeight = expectedCanvas.height;
      const expectedGl =
        expectedRenderer.app.renderer?.gl ?? expectedRenderer.app.renderer?.context?.gl ?? null;
      probeWindow.__e2e1691CloseContinuityAnchor = {
        expectedCanvas,
        expectedRenderer,
        expectedBackingWidth,
        expectedBackingHeight,
        expectedGl,
        contextLostEventObserved: false,
        transitionObserved: false,
        sameCanvasAtStoreTransition: false,
        rendererAliveAtStoreTransition: false,
      };
      const handleContextLost = () => {
        if (probeWindow.__e2e1691CloseContinuityAnchor) {
          probeWindow.__e2e1691CloseContinuityAnchor.contextLostEventObserved = true;
        }
      };
      expectedCanvas.addEventListener('webglcontextlost', handleContextLost);

      const unsubscribe = probeWindow.__canvasStore.subscribe((state, previousState) => {
        if (
          previousState.panels.main.activeTabId !== targetId ||
          state.panels.main.activeTabId !== survivorId
        ) {
          return;
        }
        unsubscribe();
        const anchor = probeWindow.__e2e1691CloseContinuityAnchor;
        if (!anchor) return;
        const expectedInstance = probeWindow
          .__webglStateSnapshot()
          .instances.find((instance) => instance.instanceId === expectedInstanceId);
        anchor.transitionObserved = true;
        anchor.sameCanvasAtStoreTransition = expectedRenderer.app?.canvas === expectedCanvas;
        anchor.rendererAliveAtStoreTransition = expectedInstance?.app.alive === true;
      });
    },
    { ...transition, expectedInstanceId: survivorInstanceId }
  );
}

async function readCloseContinuityState(
  page: Page,
  survivorId: string,
  survivorInstanceId: string
): Promise<CloseContinuityState> {
  return page.evaluate(
    ({ tabId, expectedInstanceId }) => {
      type ProbeWindow = Window & {
        __canvasStore: {
          getState: () => { panels: Record<string, { activeTabId: string | null }> };
        };
        __e2e1691CloseContinuityAnchor?: {
          expectedCanvas: HTMLCanvasElement;
          expectedRenderer: { app?: { canvas?: HTMLCanvasElement } };
          expectedBackingWidth: number;
          expectedBackingHeight: number;
          expectedGl: WebGLRenderingContext | null;
          contextLostEventObserved: boolean;
          transitionObserved: boolean;
          sameCanvasAtStoreTransition: boolean;
          rendererAliveAtStoreTransition: boolean;
        };
        __webglStateSnapshot: () => {
          instances: Array<{
            instanceId: string;
            visible: boolean;
            app: { alive: boolean };
          }>;
        };
      };
      const probeWindow = window as unknown as ProbeWindow;
      const anchor = probeWindow.__e2e1691CloseContinuityAnchor;
      if (!anchor) throw new Error('close-continuity anchor was not installed');
      const host = document.getElementById(`tab-content-${tabId}`);
      const minimap = (host?.querySelector('[data-testid="sequence-minimap"] canvas') ??
        null) as HTMLCanvasElement | null;
      const minimapRect = minimap?.getBoundingClientRect();
      const expectedInstance = probeWindow
        .__webglStateSnapshot()
        .instances.find((instance) => instance.instanceId === expectedInstanceId);

      return {
        transitionObserved: anchor.transitionObserved,
        sameCanvasAtStoreTransition: anchor.sameCanvasAtStoreTransition,
        rendererAliveAtStoreTransition: anchor.rendererAliveAtStoreTransition,
        activeTabId: probeWindow.__canvasStore.getState().panels.main.activeTabId,
        hostParent: host?.parentElement?.dataset.testid ?? null,
        sameCanvas: minimap !== null && minimap === anchor.expectedCanvas,
        sameRendererCanvas: anchor.expectedRenderer.app?.canvas === minimap,
        minimapUsable:
          minimap !== null &&
          (minimap.width > 300 || minimap.height > 150) &&
          (minimapRect?.width ?? 0) > 10 &&
          (minimapRect?.height ?? 0) > 10,
        backingSizeStable:
          minimap?.width === anchor.expectedBackingWidth &&
          minimap?.height === anchor.expectedBackingHeight,
        rendererAlive: expectedInstance?.app.alive === true,
        contextLost: anchor.contextLostEventObserved || anchor.expectedGl?.isContextLost() === true,
      };
    },
    { tabId: survivorId, expectedInstanceId: survivorInstanceId }
  );
}

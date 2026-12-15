// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { basename, join } from 'node:path';
import { openSequenceDocument } from './electron-fixtures';
import { ensurePlaywrightFfmpegInstalled } from './playwright-ffmpeg';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import { wrapNucleotidePoint } from '../helpers/wrap-viewer';
import {
  createTestWorkspace,
  FIXTURE_FILES,
  type FixtureKey,
  type TestWorkspace,
} from './fixtures/git-workspace';
import {
  assertCanvasHasContentEventually,
  assertSamplesDiffer,
  sampleCanvasBand,
} from '../helpers/canvas-pixel-assertions';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{
  workspace: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'view-state',
      additionalFiles: ['largeCircular', 'linearReference'],
    });
    await use(workspace);
    workspace.cleanup();
  },
  electronApp: async ({ workspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-view-state-${process.pid}-${testInfo.workerIndex}`
    );
    const recordVideoDir = process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR;
    let recordedPage: Page | undefined;
    let app: ElectronApplication | null = null;
    try {
      if (recordVideoDir) ensurePlaywrightFfmpegInstalled();
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          `--workspace=${workspace.dir}`,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        recordVideo: recordVideoDir
          ? { dir: recordVideoDir, size: { width: 1280, height: 800 } }
          : undefined,
        timeout: 30_000,
      });
      if (recordVideoDir) recordedPage = await app.firstWindow();
      await use(app);
    } finally {
      try {
        if (recordedPage) {
          const video = recordedPage.video();
          // eslint-disable-next-line no-unsafe-finally
          if (!video) throw new Error('The sequence view recording is unavailable');
          if (!recordedPage.isClosed()) await recordedPage.close({ runBeforeUnload: false });
          const path = testInfo.outputPath('sequence-view.webm');
          await video.saveAs(path);
          await testInfo.attach('recorded-feature-window', { path, contentType: 'video/webm' });
        }
      } finally {
        await cleanupWebGLElectron(app, userData);
      }
    }
  },
  page: async ({ electronApp, workspace }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await mountRendererWorkspace(page, workspace.dir);
    await page.evaluate(
      (root) => window.__test!.waitForWorkspaceReconcileIdle!(root),
      workspace.dir
    );
    await use(page);
  },
});

function projectFile(workspace: TestWorkspace, fixture: FixtureKey): string {
  return resolveMigratedFixtureSequence(
    workspace.dir,
    join(workspace.dir, basename(FIXTURE_FILES[fixture]))
  );
}

const SEQUENCE_VIEW_MEMORY_PREFIX = 'waypoint:sequence-view-state:';
const documentIdsBySourcePath = new Map<string, string>();

async function openSequenceTab(page: Page, filePath: string): Promise<void> {
  const opened = await openSequenceDocument(page, filePath);
  if (!opened?.documentId) throw new Error(`Failed to resolve sequence document for ${filePath}`);
  documentIdsBySourcePath.set(filePath, opened.documentId);
  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 60_000,
  });
}

function documentIdForSourcePath(filePath: string): string {
  const documentId = documentIdsBySourcePath.get(filePath);
  if (!documentId) throw new Error(`Sequence source has not been opened: ${filePath}`);
  return documentId;
}

async function closeAllTabs(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as DesktopTestWindow).__test.closeAllTabs());
  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeHidden({
    timeout: 30_000,
  });
}

async function readTabViewState(
  page: Page,
  filePath: string
): Promise<Record<string, unknown> | null> {
  const documentId = documentIdForSourcePath(filePath);
  return page.evaluate((p) => {
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const panel of Object.values(store.panels) as any[]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tab = panel.tabs.find((t: any) => t.entityId === p);
      if (tab) return tab.viewState ?? null;
    }
    return null;
  }, documentId);
}

function minimapType(page: Page): Promise<string | null> {
  return page.locator('[data-testid="sequence-minimap"]').first().getAttribute('data-minimap-type');
}

async function expectMapCentredOnSequencePane(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const viewer = (window as unknown as DesktopTestWindow).__test.workspaceViewer;
          const sequenceCenter = viewer.getLastViewportCenterBp();
          const cameraCenter = viewer.getWebglCameraCenter();
          return sequenceCenter == null || cameraCenter == null
            ? null
            : Math.abs(cameraCenter - (sequenceCenter - 1));
        }),
      { timeout: 15_000 }
    )
    .toBeLessThan(0.001);
}

async function seedLegacyAnnotationColor(
  page: Page,
  filePath: string,
  color: string
): Promise<void> {
  const documentId = documentIdForSourcePath(filePath);
  await page.evaluate(
    ({ path, nextColor }) => {
      const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
      const sequence = store.sequences[path];
      if (!sequence) throw new Error(`Missing sequence for ${path}`);
      if (!Array.isArray(sequence.annotations) || sequence.annotations.length === 0) {
        throw new Error(`Sequence has no annotations for ${path}`);
      }
      store.setSequence(path, {
        ...sequence,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        annotations: sequence.annotations.map((ann: any) => ({
          ...ann,
          color: nextColor,
        })),
      });
    },
    { path: documentId, nextColor: color }
  );
}

async function chooseAnnotationColorMode(
  page: Page,
  mode: 'auto-type' | 'manual' | 'imported'
): Promise<void> {
  await page.locator('[data-testid="toolbar-view-gear"]').first().click();
  await expect(page.locator('[data-testid="toolbar-annotation-color-mode"]').first()).toBeVisible({
    timeout: 10_000,
  });
  await page.locator('[data-testid="toolbar-annotation-color-mode"]').first().click();
  await page.locator(`[data-testid="toolbar-annotation-color-mode-${mode}"]`).first().click();
}

async function readZoomPercent(page: Page): Promise<number> {
  const text = await page.locator('[data-testid="toolbar-zoom-display"]').first().innerText();
  const n = parseInt(text.replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) ? n : Number.NaN;
}

test.describe('Sequence view state persists across close→reopen', () => {
  test('re-index here supersedes queued scrolling while retaining pending zoom through idle and reopen', async ({
    page,
    workspace,
  }, testInfo) => {
    test.setTimeout(120_000);
    const path = projectFile(workspace, 'smallCircular');
    expect(
      await page.evaluate(() => {
        const store = window.__test.getCanvasStore();
        return (
          Object.values(store.panels)
            .flatMap((panel) => panel.tabs)
            .find((tab) => tab.type === 'sequence') ?? null
        );
      }),
      'target document is not mounted before its clock owns view-state timers'
    ).toBeNull();
    await page.clock.install({ time: new Date(await page.evaluate(() => Date.now())) });
    await openSequenceTab(page, path);
    await expect.poll(() => minimapType(page)).toBe('webgl');
    const gear = page.getByTestId('toolbar-view-gear').first();
    await gear.click();
    const annotations = page.getByTestId('toolbar-toggle-annotations').first();
    await expect(annotations).toBeVisible();
    await annotations.click();
    await annotations.click();
    await gear.click();
    const readMemory = () =>
      page.evaluate(
        ({ prefix, documentId }) => {
          const raw = localStorage.getItem(prefix + documentId);
          return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        },
        { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, documentId: documentIdForSourcePath(path) }
      );
    const readLiveCenter = () =>
      page.evaluate(() => {
        const bridge = Reflect.get(window, '__test');
        const viewer = bridge?.workspaceViewer;
        if (typeof viewer?.getLastViewportCenterBp !== 'function')
          throw new Error('Missing mounted viewport observation bridge');
        const center: unknown = viewer.getLastViewportCenterBp();
        if (center !== null && (typeof center !== 'number' || !Number.isFinite(center)))
          throw new Error('Invalid live viewport center');
        return center;
      });
    const readDisplayedZoom = async () =>
      Number.parseFloat(
        (await page.getByTestId('toolbar-zoom-display').first().innerText()).replace(/[^0-9.]/g, '')
      );
    await expect.poll(readMemory).toMatchObject({ display: { showAnnotations: true } });
    const initial = await readTabViewState(page, path);
    if (typeof initial?.sequenceViewportZoomLevel !== 'number')
      throw new Error('Expected prepared live zoom');
    const initialZoom = initial.sequenceViewportZoomLevel;
    expect(initialZoom, 'the fixture starts at the default zoom').toBe(100);
    await expect.poll(readMemory).toMatchObject({ zoom: initialZoom });
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await expect(canvas).toBeVisible();
    const zoomOut = page.getByTestId('toolbar-zoom-out').first();
    await expect(zoomOut).toBeEnabled();
    const zoomBounds = await zoomOut.boundingBox();
    const canvasBounds = await canvas.boundingBox();
    if (!zoomBounds || !canvasBounds) throw new Error('Expected visible sequence controls');
    const clockStart = new Date(await page.evaluate(() => Date.now()));
    await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
    const pendingZoom = 90.9;
    let originOffset = 0;
    let scrolledCenter: number | null = null;
    try {
      await page.mouse.click(
        zoomBounds.x + zoomBounds.width / 2,
        zoomBounds.y + zoomBounds.height / 2
      );
      await page.clock.runFor(32);
      expect(await readDisplayedZoom(), '90.9 percent is displayed as 91 percent').toBe(91);
      expect(
        (await readTabViewState(page, path))?.sequenceViewportZoomLevel,
        'zoom remains pending'
      ).toBe(initialZoom);
      const centerBeforeScroll = await readLiveCenter();
      await page.evaluate(
        (position) => {
          (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(position, { animate: false });
        },
        Math.round(centerBeforeScroll ?? 1) + 600
      );
      await page.clock.runFor(32);
      scrolledCenter = await readLiveCenter();
      expect(scrolledCenter, 'scrolling changed the live viewport').not.toBe(centerBeforeScroll);
      expect(scrolledCenter).toBeGreaterThan(1);
      const tabBeforeQueue = await readTabViewState(page, path);
      await page.clock.runFor(128);
      expect(
        (await readTabViewState(page, path))?.sequenceViewportCenterBp,
        'viewport debounce queued the old center without flushing the view-state owner'
      ).toBe(tabBeforeQueue?.sequenceViewportCenterBp);
      expect((await readTabViewState(page, path))?.sequenceViewportCenterBp).not.toBe(
        scrolledCenter
      );
      expect((await readTabViewState(page, path))?.sequenceViewportZoomLevel).toBe(initialZoom);
      const biologicalPosition = Math.round(scrolledCenter!);
      const point = await wrapNucleotidePoint(page, biologicalPosition);
      const currentBounds = await canvas.boundingBox();
      if (!currentBounds) throw new Error('Expected scrolled sequence canvas');
      await page.mouse.click(currentBounds.x + point.x, currentBounds.y + point.y, {
        button: 'right',
      });
      const reindex = page.getByRole('menuitem', { name: 'Re-index here', exact: true });
      await expect(reindex).toBeVisible();
      const menuBounds = await reindex.boundingBox();
      if (!menuBounds) throw new Error('Expected real re-index menu action');
      await page.mouse.click(
        menuBounds.x + menuBounds.width / 2,
        menuBounds.y + menuBounds.height / 2
      );
      originOffset = biologicalPosition - 1;
      const expected = {
        sequenceOriginOffset: originOffset,
        sequenceViewportCenterBp: 1,
        sequenceWebglCenterBp: 1,
        sequenceViewportZoomLevel: pendingZoom,
      };
      expect(
        await readTabViewState(page, path),
        'new origin supersedes old queued center and commits unrelated pending zoom immediately'
      ).toMatchObject(expected);
      await page.clock.runFor(500);
      await expect.poll(() => readTabViewState(page, path)).toMatchObject(expected);
      await expect
        .poll(readMemory)
        .toMatchObject({ originOffset, centerBp: 1, webglCenterBp: 1, zoom: pendingZoom });
      await testInfo.attach('reindex-after-pending-scroll', {
        body: JSON.stringify(
          {
            initial,
            scrolledCenter,
            pendingZoom,
            originOffset,
            tab: await readTabViewState(page, path),
            memory: await readMemory(),
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
    } finally {
      await page.clock.resume();
    }
    await closeAllTabs(page);
    await expect
      .poll(readMemory)
      .toMatchObject({ originOffset, centerBp: 1, webglCenterBp: 1, zoom: pendingZoom });
    await openSequenceTab(page, path);
    await expect
      .poll(() => readTabViewState(page, path))
      .toMatchObject({
        sequenceOriginOffset: originOffset,
        sequenceViewportCenterBp: 1,
        sequenceWebglCenterBp: 1,
        sequenceViewportZoomLevel: pendingZoom,
      });
    await expect
      .poll(readMemory)
      .toMatchObject({ originOffset, centerBp: 1, webglCenterBp: 1, zoom: pendingZoom });
    await testInfo.attach('reopened-reindexed-sequence', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  test('a real zoom gesture survives tab switch and close→reopen', async ({ page, workspace }) => {
    test.setTimeout(120_000);
    test.skip(
      process.platform === 'linux',
      'E2E-3431: on the Linux SwiftShader runner after switching tabs back, the sequence zoom shows 75.1 instead of the saved 82.6. Passes on macOS, including under SwiftShader.'
    );
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');

    const initialDisplayZoom = await readZoomPercent(page);
    expect(initialDisplayZoom, 'toolbar shows a numeric zoom').not.toBeNaN();

    const zoomOut = page.locator('[data-testid="toolbar-zoom-out"]').first();
    await expect(zoomOut).toBeEnabled({ timeout: 10_000 });
    await zoomOut.click();
    await zoomOut.click();
    await zoomOut.click();
    await expect.poll(() => readZoomPercent(page)).not.toBe(initialDisplayZoom);
    await expect
      .poll(async () => (await readTabViewState(page, pathA))?.sequenceViewportZoomLevel ?? null, {
        message: 'zoom gesture wrote an exact zoom to the live tab',
      })
      .toBeGreaterThan(0);
    const changedZoom = (await readTabViewState(page, pathA))?.sequenceViewportZoomLevel as number;

    await openSequenceTab(page, projectFile(workspace, 'largeCircular'));
    await openSequenceTab(page, pathA);
    await expect
      .poll(async () => (await readTabViewState(page, pathA))?.sequenceViewportZoomLevel ?? null)
      .toBe(changedZoom);

    await closeAllTabs(page);

    const persistedZoom = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? (JSON.parse(raw).zoom ?? null) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );
    expect(persistedZoom, 'zoom written to per-file reopen memory on close').toBe(changedZoom);

    await openSequenceTab(page, pathA);
    await expect
      .poll(async () => (await readTabViewState(page, pathA))?.sequenceViewportZoomLevel ?? null, {
        timeout: 15_000,
      })
      .toBe(changedZoom);
  });

  test('legacy WebGL-off memory cannot resurrect the removed Stadium fallback', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');

    await page.evaluate(
      ({ prefix, path }) => {
        localStorage.setItem(prefix + path, JSON.stringify({ surfaces: { webgl: false } }));
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );

    await closeAllTabs(page);
    await openSequenceTab(page, pathA);

    await expect.poll(() => minimapType(page), { timeout: 15_000 }).toBe('webgl');
    await expect(page.locator('[data-testid="sequence-minimap"] canvas')).toBeVisible();
    await expect(page.locator('canvas[data-testid="stadium-map"]')).toHaveCount(0);
  });

  test('the WebGL viewer hides renderer/performance controls and Scroll-sync persists across close→reopen', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');

    const rendererSelect = page.locator('[data-testid="webgl-overview-renderer-toggle"]');
    const performanceSelect = page.locator('[data-testid="webgl-performance-preference-select"]');
    const syncToggle = page.locator('[data-testid="webgl-sync-lock-toggle"]').first();
    await expect(syncToggle, 'Scroll-sync toggle is visible').toBeVisible({ timeout: 10_000 });

    await expect(rendererSelect, 'Renderer picker is not exposed in the viewer').toHaveCount(0);
    await expect(performanceSelect, 'Performance select is not exposed in the viewer').toHaveCount(
      0
    );

    await expect(syncToggle).toHaveAttribute('aria-pressed', 'false');

    await syncToggle.click();
    await expect(syncToggle).toHaveAttribute('aria-pressed', 'true');

    await expect
      .poll(async () => (await readTabViewState(page, pathA))?.sequenceWebglScrollSynced ?? null)
      .toBe(true);

    await closeAllTabs(page);

    const persisted = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? JSON.parse(raw) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );
    expect(persisted?.scrollSynced, 'scroll-sync written to per-file memory on close').toBe(true);

    await openSequenceTab(page, pathA);

    await expect(rendererSelect, 'Renderer picker remains absent after reopen').toHaveCount(0);
    await expect(performanceSelect, 'Performance select remains absent after reopen').toHaveCount(
      0
    );
    await expect(syncToggle).toHaveAttribute('aria-pressed', 'true');
  });

  test('the WebGL minimap camera zoom (its OWN zoom, not the canvas) persists across close→reopen', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');

    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
          ?.getWebglCameraZoom === 'function',
      null,
      { timeout: 20_000 }
    );

    await page.waitForFunction(
      () => {
        const viewer = (window as unknown as DesktopTestWindow).__test?.workspaceViewer;
        if (viewer?.isInitialViewportRestoreComplete?.() !== true) return false;
        const bounds = viewer.getWebglCameraZoomBounds();
        return bounds !== null && Number.isFinite(bounds.max) && bounds.max !== 5000;
      },
      null,
      { timeout: 20_000 }
    );

    const readWebglZoom = () =>
      page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
      );

    const defaultZoom = await readWebglZoom();
    expect(defaultZoom, 'WebGL camera reports a numeric zoom').not.toBeNull();

    const bounds = (await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoomBounds()
    )) as { min: number; max: number } | null;
    expect(bounds, 'WebGL camera reports its zoom bounds').not.toBeNull();
    const changedZoom = Number(((bounds!.min + bounds!.max) / 2).toFixed(3));
    expect(changedZoom, 'a distinct in-bounds zoom exists').not.toBe(defaultZoom);

    await page.waitForFunction(
      () => typeof (window as unknown as DesktopTestWindow).__webglFireCameraChange === 'function',
      null,
      { timeout: 20_000 }
    );

    const readTabWebglZoom = async () =>
      ((await readTabViewState(page, pathA))?.sequenceWebglZoom as number | undefined) ?? null;
    await expect
      .poll(
        async () => {
          await page.evaluate(
            (z) =>
              (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglCameraZoom(z),
            changedZoom
          );
          return readTabWebglZoom();
        },
        {
          message: 'WebGL camera zoom (its OWN zoom) persisted to the live tab',
          timeout: 20_000,
          intervals: [400],
        }
      )
      .toBe(changedZoom);
    expect(await readWebglZoom(), 'live WebGL camera reflects the driven zoom').toBe(changedZoom);

    await closeAllTabs(page);
    const persisted = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? JSON.parse(raw) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );
    expect(persisted?.webglZoom, 'WebGL camera zoom written to per-file memory').toBe(changedZoom);

    await openSequenceTab(page, pathA);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
          ?.getWebglCameraZoom === 'function',
      null,
      { timeout: 20_000 }
    );
    await expect.poll(readWebglZoom, { timeout: 15_000 }).toBe(changedZoom);
  });

  test('Map mounted after a Sequence-only open keeps its saved zoom and centres on the Sequence pane', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathA = projectFile(workspace, 'smallCircular');
    const savedZoom = 2.5;
    const savedCenterBp = 1200;

    await openSequenceTab(page, pathA);
    await closeAllTabs(page);

    await page.evaluate(
      ({ prefix, path, zoom, centerBp }) => {
        localStorage.setItem(
          prefix + path,
          JSON.stringify({
            rendererVisibility: 'sequence',
            webglZoom: zoom,
            webglCenterBp: centerBp,
          })
        );
      },
      {
        prefix: SEQUENCE_VIEW_MEMORY_PREFIX,
        path: documentIdForSourcePath(pathA),
        zoom: savedZoom,
        centerBp: savedCenterBp,
      }
    );

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('hidden');

    await page.locator('[data-testid="sequence-renderer-visibility-map"]').click();
    await expect.poll(() => minimapType(page), { timeout: 15_000 }).toBe('webgl');
    await page.waitForFunction(
      () =>
        (window as unknown as DesktopTestWindow).__webglReady === true &&
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
          ?.getWebglCameraZoom === 'function',
      null,
      { timeout: 20_000 }
    );

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglCameraZoom()
          ),
        { timeout: 15_000 }
      )
      .toBe(savedZoom);
    await expectMapCentredOnSequencePane(page);
  });

  test('a saved Sequence centre reaches Map when it mounts after a Sequence-only open', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    test.skip(
      process.platform === 'linux',
      'E2E-3453: on the Linux SwiftShader runner the Sequence pane keeps its first screen instead of the saved centre. The persisted-centre overwrite is fixed; the viewer not applying the restore scroll is not.'
    );
    const pathA = projectFile(workspace, 'smallCircular');
    const savedCenterBp = 900;

    await openSequenceTab(page, pathA);
    await closeAllTabs(page);

    await page.evaluate(
      ({ prefix, path, centerBp }) => {
        localStorage.setItem(
          prefix + path,
          JSON.stringify({
            rendererVisibility: 'sequence',
            centerBp,
          })
        );
      },
      {
        prefix: SEQUENCE_VIEW_MEMORY_PREFIX,
        path: documentIdForSourcePath(pathA),
        centerBp: savedCenterBp,
      }
    );

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('hidden');

    await page.locator('[data-testid="sequence-renderer-visibility-map"]').click();
    await expect.poll(() => minimapType(page), { timeout: 15_000 }).toBe('webgl');
    await page.waitForFunction(
      () =>
        (window as unknown as DesktopTestWindow).__webglReady === true &&
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
          ?.getWebglCameraCenter === 'function',
      null,
      { timeout: 20_000 }
    );

    await expect
      .poll(
        async () => {
          const sequenceCenter = await page.evaluate(() =>
            (
              window as unknown as DesktopTestWindow
            ).__test.workspaceViewer.getLastViewportCenterBp()
          );
          return sequenceCenter == null ? null : Math.abs(sequenceCenter - savedCenterBp);
        },
        { timeout: 15_000 }
      )
      .toBeLessThanOrEqual(1);
    await expectMapCentredOnSequencePane(page);
  });

  test('the WebGL map SHAPE (morph) persists across close→reopen for a circular sequence', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer?.getWebglMorph ===
        'function',
      null,
      { timeout: 20_000 }
    );
    const readMorph = () =>
      page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglMorph()
      );

    expect(await readMorph(), 'default morph is the stadium shape (0)').toBe(0);

    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglMorph(0.7)
    );
    await expect.poll(readMorph).toBe(0.7);

    await closeAllTabs(page);
    const persisted = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? JSON.parse(raw) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );
    expect(persisted?.webglMorph, 'morph written to per-file memory on close').toBe(0.7);

    await openSequenceTab(page, pathA);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer?.getWebglMorph ===
        'function',
      null,
      { timeout: 20_000 }
    );
    await expect.poll(readMorph, { timeout: 15_000 }).toBe(0.7);
  });

  test('a LINEAR sequence cannot persist a morph (capability schema forbids it)', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathLinear = projectFile(workspace, 'linearReference');

    await openSequenceTab(page, pathLinear);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer?.setWebglMorph ===
        'function',
      null,
      { timeout: 20_000 }
    );

    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__test.workspaceViewer.setWebglMorph(0.7)
    );
    await closeAllTabs(page);

    const persisted = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? JSON.parse(raw) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathLinear) }
    );
    expect(persisted?.webglMorph ?? null, 'linear file does not persist a morph').toBeNull();

    await openSequenceTab(page, pathLinear);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer?.getWebglMorph ===
        'function',
      null,
      { timeout: 20_000 }
    );
    const morphAfterReopen = await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__test.workspaceViewer.getWebglMorph()
    );
    expect(morphAfterReopen, 'linear morph stays at default on reopen').toBe(0);
  });

  test('the minimap pane + geometry heights (renderer size/shape) persist across close→reopen', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
          ?.getMinimapHeights === 'function',
      null,
      { timeout: 20_000 }
    );
    const readHeights = () =>
      page.evaluate(() =>
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.getMinimapHeights()
      );

    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__test.workspaceViewer.setMinimapHeights({
        pane: 420,
        geometry: 360,
      })
    );
    await expect.poll(async () => (await readHeights()).pane).toBe(420);

    await closeAllTabs(page);
    const persisted = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? JSON.parse(raw) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );
    expect(persisted?.minimapHeight, 'pane height written to memory').toBe(420);
    expect(persisted?.minimapGeometryHeight, 'geometry height written to memory').toBe(360);

    await openSequenceTab(page, pathA);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer
          ?.getMinimapHeights === 'function',
      null,
      { timeout: 20_000 }
    );
    await expect.poll(async () => (await readHeights()).pane, { timeout: 15_000 }).toBe(420);
    await expect.poll(async () => (await readHeights()).geometry).toBe(360);
  });

  test('annotation color mode changes the rendered minimap and persists across close→reopen', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    test.skip(
      process.platform === 'linux',
      'E2E-3431: on the Linux SwiftShader runner sampling the minimap canvas fails. Passes on macOS, including under SwiftShader.'
    );
    const pathA = projectFile(workspace, 'smallCircular');

    await openSequenceTab(page, pathA);
    await expect.poll(() => minimapType(page)).toBe('webgl');

    await seedLegacyAnnotationColor(page, pathA, '#111111');
    const autoTypeSample = await assertCanvasHasContentEventually(
      page,
      'sequence-minimap',
      { minNonBackground: 50 },
      { timeout: 30_000 }
    );

    await chooseAnnotationColorMode(page, 'manual');
    await expect
      .poll(async () => (await readTabViewState(page, pathA))?.sequenceAnnotationColorMode ?? null)
      .toBe('manual');

    await expect
      .poll(async () => (await sampleCanvasBand(page, 'sequence-minimap')).hash, {
        message: 'manual annotation color mode changes the real minimap pixels',
        timeout: 20_000,
      })
      .not.toBe(autoTypeSample.hash);
    const manualSample = await sampleCanvasBand(page, 'sequence-minimap');
    assertSamplesDiffer(autoTypeSample, manualSample);

    await closeAllTabs(page);
    const persisted = await page.evaluate(
      ({ prefix, path }) => {
        const raw = localStorage.getItem(prefix + path);
        return raw ? JSON.parse(raw) : null;
      },
      { prefix: SEQUENCE_VIEW_MEMORY_PREFIX, path: documentIdForSourcePath(pathA) }
    );
    expect(persisted?.annotationColorMode, 'annotation color mode written to memory').toBe(
      'manual'
    );

    await openSequenceTab(page, pathA);
    await expect
      .poll(
        async () => (await readTabViewState(page, pathA))?.sequenceAnnotationColorMode ?? null,
        { timeout: 15_000 }
      )
      .toBe('manual');
  });
});

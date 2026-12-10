// @electron-lane macos-gpu
import {
  _electron,
  expect,
  test as base,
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
import {
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  shouldSkipMolstarLiveWebglOnThisRunner,
} from './fixtures/molstar-live-webgl';
import {
  assertPaneRendererRestoration,
  PANE_RENDERER_STRUCTURE_CASES,
  preparePaneRendererRestoration,
  type RestorableStructureView,
} from './fixtures/pane-renderer-restoration';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { showStructureSequence } from './helpers/structure-viewer-controls';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type CoordinateFormat = 'pdb' | 'mmcif' | 'binary-cif';

type StructureTabSnapshot = {
  tabId: string;
  entityId: string;
  structureId: string;
  structureViewId: string;
  bindingId: string | null;
  format: CoordinateFormat;
  artifactPath: string;
  coordinateDigestSha256: string;
};

type ViewerCacheLifecycleEvent = {
  sequence: number;
  event: 'insert' | 'delete' | 'clear' | 'pending-add' | 'pending-delete';
  key: string | null;
  reason: string;
  entry: { error: string | null } | null;
};

type ViewerCacheLifecycleSnapshot = {
  cacheKeys: string[];
  pendingKeys: string[];
  events: ViewerCacheLifecycleEvent[];
};

type CoordinateSnapshotCacheDiagnostics = {
  viewIds: string[];
  leasedViewIds: string[];
  inactiveBytes: number;
  registrationSequence: number;
};

const test = base.extend<{
  mountedWorkspace: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  mountedWorkspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'standalone-coordinate-files',
      fixture: 'structure1fs0Pdb',
      additionalFiles: ['structure1fs0Cif', 'structure1fs0Bcif'],
    });
    try {
      declareStandaloneCoordinateFiles(
        workspace,
        PANE_RENDERER_STRUCTURE_CASES.map(({ fileName }) => fileName)
      );
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  electronApp: async ({ mountedWorkspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-standalone-structure-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await launchStandaloneElectron(userData, mountedWorkspace.dir);
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp, mountedWorkspace }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);

    await electronApp.evaluate(async ({ BrowserWindow }, workspacePath) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('workspace:set-path', workspacePath);
    }, mountedWorkspace.dir);
    const firstStructure = page.locator(
      '[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]'
    );
    try {
      await firstStructure.waitFor({ state: 'visible', timeout: 15_000 });
    } catch {
      await page.getByTestId('files-button').click();
      await firstStructure.waitFor({ state: 'visible', timeout: 30_000 });
    }
    await use(page);
  },
});

test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

async function launchStandaloneElectron(
  userData: string,
  workspacePath: string
): Promise<ElectronApplication> {
  const env = createWebGLElectronEnv();
  delete env.ELECTRON_DISABLE_GPU;
  if (process.env.CI && process.platform === 'linux') {
    env.WAYPOINT_E2E_FORCE_SWIFTSHADER = '1';
    env.LIBGL_ALWAYS_SOFTWARE ??= '1';
  }
  return _electron.launch({
    args: [
      ELECTRON_MAIN,
      '--e2e',
      `--user-data-dir=${userData}`,
      `--workspace=${workspacePath}`,
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env,
    timeout: 30_000,
  });
}

async function resendWorkspaceAfterRendererMount(
  app: ElectronApplication,
  workspacePath: string
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, path) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('workspace:set-path', path);
  }, workspacePath);
}

async function readStructureTabs(page: Page): Promise<StructureTabSnapshot[]> {
  return page.evaluate(() => {
    type Tab = {
      id: string;
      type: string;
      entityId: string;
      initialStructureAttrs?: {
        structureArtifactRef?: {
          structureId: string;
          artifactPath: string;
          format: CoordinateFormat;
          coordinateDigestSha256: string;
        };
        structureViewIdentity?: { structureViewId: string; bindingId: string | null };
      };
    };
    const store = (
      window as unknown as {
        __test: {
          getCanvasStore: () => { panels: Record<string, { tabs: Tab[] }> };
        };
      }
    ).__test.getCanvasStore();
    return Object.values(store.panels)
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.type === 'structure')
      .map((tab) => {
        const artifact = tab.initialStructureAttrs?.structureArtifactRef;
        const identity = tab.initialStructureAttrs?.structureViewIdentity;
        if (!artifact || !identity) throw new Error('Structure tab is missing its pinned identity');
        return {
          tabId: tab.id,
          entityId: tab.entityId,
          structureId: artifact.structureId,
          structureViewId: identity.structureViewId,
          bindingId: identity.bindingId,
          format: artifact.format,
          artifactPath: artifact.artifactPath,
          coordinateDigestSha256: artifact.coordinateDigestSha256,
        };
      });
  });
}

async function readViewerCacheLifecycle(page: Page): Promise<ViewerCacheLifecycleSnapshot> {
  return page.evaluate(() =>
    (
      window as unknown as {
        __test: {
          getStructureViewerCacheLifecycleDiagnostics: () =>
            | ViewerCacheLifecycleSnapshot
            | Promise<ViewerCacheLifecycleSnapshot>;
        };
      }
    ).__test.getStructureViewerCacheLifecycleDiagnostics()
  );
}

async function readCoordinateSnapshotCache(
  page: Page
): Promise<CoordinateSnapshotCacheDiagnostics> {
  return page.evaluate(() =>
    (
      window as unknown as {
        __test: {
          getStructureFileSnapshotCacheDiagnostics: () =>
            | CoordinateSnapshotCacheDiagnostics
            | Promise<CoordinateSnapshotCacheDiagnostics>;
        };
      }
    ).__test.getStructureFileSnapshotCacheDiagnostics()
  );
}

test('opens public 1FS0 PDB, mmCIF, and BinaryCIF as controllable unbound structures @evidence', async ({
  page,
}) => {
  test.setTimeout(180_000);

  const pageErrors: string[] = [];
  const externalCoordinateRequests: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (/models\.rcsb\.org|files\.rcsb\.org|alphafold\.ebi\.ac\.uk/i.test(request.url())) {
      externalCoordinateRequests.push(request.url());
    }
  });

  const cases = PANE_RENDERER_STRUCTURE_CASES;
  let paneRendererCacheKey: string | null = null;
  const openedViews: RestorableStructureView[] = [];
  let firstViewCameraPosition: number[] = [];

  for (const [index, fixture] of cases.entries()) {
    const lifecycleBeforeOpen = await readViewerCacheLifecycle(page);
    const firstNewLifecycleSequence = (lifecycleBeforeOpen.events.at(-1)?.sequence ?? 0) + 1;
    const file = page.locator(
      `[data-testid="file-tree-item"][data-entry-name="${fixture.fileName}"]`
    );
    await expect(file).toBeVisible({ timeout: 30_000 });
    const visibleFileLabel = file.locator('span.truncate');
    await expect(visibleFileLabel).toHaveText('1FS0');
    await expect(visibleFileLabel).not.toContainText(`.${fixture.fileName.split('.').pop()}`);
    await expect(file.locator('[data-file-type-icon="structure"]')).toBeVisible();

    await file.dblclick();
    const activeTab = page.locator('[role="tab"][aria-selected="true"]');
    await expect(activeTab).toHaveAttribute('data-tab-type', 'structure', { timeout: 30_000 });
    await expect(activeTab).toHaveAttribute('data-tab-label', fixture.fileName);

    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator('.molstar-viewer-container')).toBeVisible({ timeout: 60_000 });
    await showStructureSequence(panel);
    await expect(panel.getByTestId('structure-chain-table')).toBeVisible({ timeout: 60_000 });
    await expect(
      panel.locator('[data-coordinate-status="modeled"][data-auth-asym-id="E"][data-position="1"]')
    ).toBeVisible({ timeout: 60_000 });
    const residue = panel.locator(
      `[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="${fixture.selectedPosition}"]`
    );
    await expect(residue).toBeVisible({ timeout: 60_000 });
    await expect(panel).not.toContainText('3D structure rendering failed');
    await expect(panel).not.toContainText('Preparing interactive 3D viewer');
    await expect(page.locator('[data-testid="text-editor"], .cm-editor')).toHaveCount(0);
    const tabs = await readStructureTabs(page);
    expect(tabs).toHaveLength(index + 1);
    const opened = tabs.find((tab) => tab.artifactPath.endsWith(fixture.fileName));
    expect(opened).toMatchObject({
      bindingId: null,
      format: fixture.format,
    });
    expect(opened?.entityId).toBe(opened?.structureViewId);
    expect(opened?.coordinateDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    if (!opened) throw new Error(`No pinned structure view found for ${fixture.fileName}`);
    openedViews.push({
      fileName: fixture.fileName,
      structureId: opened.structureId,
      selectedResidue: fixture.selectedResidue,
      selectedPosition: fixture.selectedPosition,
    });
    const activeMolstarKey = await panel
      .locator('.molstar-viewer-container')
      .getAttribute('data-structure-key');
    expect(activeMolstarKey).toBe(opened?.structureId);
    const activeRendererCacheKey = await panel
      .locator('.molstar-viewer-container')
      .getAttribute('data-viewer-cache-key');
    expect(activeRendererCacheKey).toContain('::pane-host:');
    if (index === 0) {
      paneRendererCacheKey = activeRendererCacheKey;
    } else {
      expect(activeRendererCacheKey).toBe(paneRendererCacheKey);
    }

    await expect
      .poll(async () => {
        if (!activeRendererCacheKey) return null;
        const lifecycle = await readViewerCacheLifecycle(page);
        const matchingEvents = lifecycle.events.filter(
          (event) =>
            event.sequence >= firstNewLifecycleSequence && event.key === activeRendererCacheKey
        );
        const cancellationEvents = matchingEvents.filter(
          (event) =>
            event.reason.includes('__waypoint_molstar_viewer_load_cancelled__') ||
            event.entry?.error?.includes('__waypoint_molstar_viewer_load_cancelled__')
        );
        return {
          pending: lifecycle.pendingKeys.includes(activeRendererCacheKey),
          constructionAttempts: matchingEvents.filter(
            (event) => event.event === 'pending-add' && event.reason === 'main-effect-create-viewer'
          ).length,
          insertions: matchingEvents.filter((event) => event.event === 'insert').length,
          deletions: matchingEvents.filter((event) => event.event === 'delete').length,
          cancellations: cancellationEvents.length,
        };
      })
      .toEqual({
        pending: false,
        constructionAttempts: index === 0 ? 1 : 0,
        insertions: index === 0 ? 1 : 0,
        deletions: 0,
        cancellations: 0,
      });

    await residue.click();
    await expect
      .poll(async () => {
        if (!opened) return null;
        return page.evaluate(
          ({ structureId, selectedResidue, selectedPosition }) => {
            const bridge = (
              window as unknown as {
                __test: {
                  getStructureInteractionState: (id: string) => Promise<{
                    selectedCount: number;
                    selected: Array<{
                      chain: string;
                      position: number;
                      labelCompId?: string;
                      authAsymId?: string;
                    }>;
                  } | null>;
                };
              }
            ).__test;
            return bridge.getStructureInteractionState(structureId).then((state) => ({
              selectedCount: state?.selectedCount ?? 0,
              exactResidue: state?.selected.some(
                (item) =>
                  item.authAsymId === 'G' &&
                  item.position === selectedPosition &&
                  item.labelCompId === selectedResidue
              ),
            }));
          },
          {
            structureId: opened.structureId,
            selectedResidue: fixture.selectedResidue,
            selectedPosition: fixture.selectedPosition,
          }
        );
      })
      .toEqual({ selectedCount: 1, exactResidue: true });

    await expect
      .poll(async () => {
        if (!opened) return null;
        return page.evaluate(
          (structureId) =>
            (
              window as unknown as {
                __test: {
                  getActiveMolstarSelectedResiduesForTest: (id: string) => Promise<{
                    ok: boolean;
                    residues?: Array<{
                      authAsymId?: string;
                      position: number;
                      compId: string;
                    }>;
                  }>;
                };
              }
            ).__test.getActiveMolstarSelectedResiduesForTest(structureId),
          opened.structureId
        );
      })
      .toMatchObject({
        ok: true,
        residues: expect.arrayContaining([
          expect.objectContaining({
            authAsymId: 'G',
            position: fixture.selectedPosition,
            compId: fixture.selectedResidue,
          }),
        ]),
      });
    if (index === 0) {
      firstViewCameraPosition = await preparePaneRendererRestoration(
        page,
        opened.structureId,
        fixture.selectedPosition
      );
    }

    if (index > 0) {
      const previous = openedViews[index - 1];
      await page.locator(`[role="tab"][data-tab-label="${previous.fileName}"]`).click();
      await expect(activeTab).toHaveAttribute('data-tab-label', previous.fileName);
    }
    await file.dblclick();
    await expect(activeTab).toHaveAttribute('data-tab-label', fixture.fileName);
    await expect.poll(async () => (await readStructureTabs(page)).length).toBe(index + 1);
  }

  expect(openedViews).toHaveLength(cases.length);
  await assertPaneRendererRestoration(page, openedViews, firstViewCameraPosition);

  const finalLifecycle = await readViewerCacheLifecycle(page);
  expect(finalLifecycle.cacheKeys.filter((key) => key.includes('::pane-host:'))).toEqual([
    paneRendererCacheKey,
  ]);

  expect(externalCoordinateRequests).toEqual([]);
  expect(pageErrors).toEqual([]);

  for (const tab of await readStructureTabs(page)) {
    await page.locator(`[data-testid="tab-close-${tab.tabId}"]`).click();
  }
  await expect
    .poll(() => readCoordinateSnapshotCache(page))
    .toMatchObject({
      viewIds: [],
      leasedViewIds: [],
      inactiveBytes: 0,
    });
});

test('opens public 1FS0 PDB, mmCIF, and BinaryCIF as controllable unbound structures — close/reopen ownership', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');

  await file.dblclick();
  await showStructureSequence(page.getByTestId('structure-3d-panel'));
  await expect(page.getByTestId('structure-chain-table')).toBeVisible({ timeout: 60_000 });
  const [opened] = await readStructureTabs(page);
  expect(opened).toBeTruthy();
  await expect
    .poll(() => readCoordinateSnapshotCache(page))
    .toMatchObject({
      viewIds: expect.arrayContaining([opened.structureViewId]),
      leasedViewIds: expect.arrayContaining([opened.structureViewId]),
      inactiveBytes: 0,
    });

  await page.locator(`[data-testid="tab-close-${opened.tabId}"]`).click();
  await expect.poll(async () => (await readStructureTabs(page)).length).toBe(0);
  await expect
    .poll(() => readCoordinateSnapshotCache(page))
    .toMatchObject({
      viewIds: [],
      leasedViewIds: [],
      inactiveBytes: 0,
    });

  await file.dblclick();
  await showStructureSequence(page.getByTestId('structure-3d-panel'));
  await expect(page.getByTestId('structure-chain-table')).toBeVisible({ timeout: 60_000 });
  const [reopened] = await readStructureTabs(page);
  expect(reopened).toMatchObject({
    structureId: opened.structureId,
    structureViewId: opened.structureViewId,
    coordinateDigestSha256: opened.coordinateDigestSha256,
    artifactPath: opened.artifactPath,
    format: 'pdb',
  });
  await expect
    .poll(() => readCoordinateSnapshotCache(page))
    .toMatchObject({
      viewIds: expect.arrayContaining([reopened.structureViewId]),
      leasedViewIds: expect.arrayContaining([reopened.structureViewId]),
    });

  const tabDescriptor = await page.evaluate((tabId) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    return Object.values(store.panels)
      .flatMap((panel: any) => panel.tabs)
      .find((tab: any) => tab.id === tabId);
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, reopened.tabId);
  expect(tabDescriptor).toBeTruthy();
  await page.locator(`[data-testid="tab-close-${reopened.tabId}"]`).click();
  await expect
    .poll(() => readCoordinateSnapshotCache(page))
    .toMatchObject({
      viewIds: [],
      leasedViewIds: [],
      inactiveBytes: 0,
    });

  await page.evaluate(async () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    await (
      window as unknown as DesktopTestWindow
    ).__test.setStructureFileSnapshotRegistrationPausedForTest(true);
    /* eslint-enable @typescript-eslint/no-explicit-any */
  });
  try {
    const delayedTabId = await page.evaluate((descriptor) => {
      /* eslint-disable @typescript-eslint/no-explicit-any */
      const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
      const panelId = store.focusedPanelId ?? Object.keys(store.panels)[0];
      return store.openTab(panelId, {
        type: descriptor.type,
        entityId: descriptor.entityId,
        label: descriptor.label,
        initialStructureAttrs: descriptor.initialStructureAttrs,
      });
      /* eslint-enable @typescript-eslint/no-explicit-any */
    }, tabDescriptor);

    await expect(page.getByRole('status')).toContainText('Reading coordinate file');
    await page.locator(`[data-testid="tab-close-${delayedTabId}"]`).click();
    await expect.poll(async () => (await readStructureTabs(page)).length).toBe(0);
  } finally {
    await page.evaluate(async () => {
      /* eslint-disable @typescript-eslint/no-explicit-any */
      await (
        window as unknown as DesktopTestWindow
      ).__test.setStructureFileSnapshotRegistrationPausedForTest(false);
      /* eslint-enable @typescript-eslint/no-explicit-any */
    });
  }
  await expect
    .poll(() => readCoordinateSnapshotCache(page))
    .toMatchObject({
      viewIds: [],
      leasedViewIds: [],
      inactiveBytes: 0,
    });
});

base(
  'rehydrates the same pinned local structure revision after a full Electron restart',
  async () => {
    base.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);
    base.setTimeout(120_000);

    const workspace = createTestWorkspace({
      name: 'standalone-coordinate-restart',
      fixture: 'structure1fs0Pdb',
    });
    const userData = createWebGLUserData(`electron-userdata-standalone-restart-${process.pid}`);
    let phase1: ElectronApplication | null = null;
    let phase2: ElectronApplication | null = null;

    try {
      declareStandaloneCoordinateFiles(workspace, ['1FS0.pdb']);
      phase1 = await launchStandaloneElectron(userData, workspace.dir);
      const firstPage = await phase1.firstWindow();
      await prepareWebGLPage(firstPage);
      await resendWorkspaceAfterRendererMount(phase1, workspace.dir);
      const file = firstPage.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
      await expect(file).toBeVisible({ timeout: 30_000 });
      await file.dblclick();
      await showStructureSequence(firstPage.getByTestId('structure-3d-panel'));
      await expect(firstPage.getByTestId('structure-chain-table')).toBeVisible({ timeout: 60_000 });

      const [beforeRestart] = await readStructureTabs(firstPage);
      expect(beforeRestart).toBeTruthy();
      await expect
        .poll(() =>
          firstPage.evaluate(
            (viewId) => localStorage.getItem('waypoint-desktop-canvas')?.includes(viewId) ?? false,
            beforeRestart.structureViewId
          )
        )
        .toBe(true);

      await phase1.close();
      phase1 = null;

      phase2 = await launchStandaloneElectron(userData, workspace.dir);
      const secondPage = await phase2.firstWindow();
      const pageErrors: string[] = [];
      const externalCoordinateRequests: string[] = [];
      secondPage.on('pageerror', (error) => pageErrors.push(error.message));
      secondPage.on('request', (request) => {
        if (/models\.rcsb\.org|files\.rcsb\.org|alphafold\.ebi\.ac\.uk/i.test(request.url())) {
          externalCoordinateRequests.push(request.url());
        }
      });
      await secondPage.waitForLoadState('domcontentloaded');
      await secondPage.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await secondPage.evaluate(async () => {
        const bridge = window as unknown as {
          __skipWelcome?: boolean;
          __webglExposeForTests?: boolean;
          __test?: { dismissWelcome?: () => Promise<void> };
        };
        bridge.__skipWelcome = true;
        bridge.__webglExposeForTests = true;
        await bridge.__test?.dismissWelcome?.();
      });
      await resendWorkspaceAfterRendererMount(phase2, workspace.dir);

      await showStructureSequence(secondPage.getByTestId('structure-3d-panel'));
      await expect(secondPage.getByTestId('structure-chain-table')).toBeVisible({
        timeout: 60_000,
      });
      await expect(
        secondPage.locator(
          '[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="19"]'
        )
      ).toBeVisible({ timeout: 60_000 });
      await expect(secondPage.getByTestId('structure-3d-panel')).not.toContainText(
        'Preparing interactive 3D viewer'
      );

      const [afterRestart] = await readStructureTabs(secondPage);
      expect(afterRestart).toMatchObject({
        entityId: beforeRestart.entityId,
        structureId: beforeRestart.structureId,
        structureViewId: beforeRestart.structureViewId,
        coordinateDigestSha256: beforeRestart.coordinateDigestSha256,
        bindingId: null,
        format: 'pdb',
      });
      await expect(secondPage.locator('.molstar-viewer-container')).toHaveAttribute(
        'data-structure-key',
        beforeRestart.structureId
      );
      expect(externalCoordinateRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      if (phase1) await phase1.close().catch(() => undefined);
      await cleanupWebGLElectron(phase2, userData);
      workspace.cleanup();
    }
  }
);

// @electron-lane linux
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { writeFileSync } from 'fs';
import { basename, join } from 'path';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ compatibilityProject: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  compatibilityProject: async ({}, use) => {
    const project = createTestWorkspace({ name: 'compatibility-project', empty: true });
    try {
      await use(project);
    } finally {
      project.cleanup();
    }
  },
});

test('Recently Edited admits writable workspaces and rejects reference workspaces before inspecting file kinds', async ({
  page,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') failures.push(`console.error: ${message.text()}`);
  });

  await page.waitForFunction(
    () =>
      Boolean(
        (
          window as unknown as {
            __scenarios?: { applyDevScenarioPreset?: unknown };
          }
        ).__scenarios?.applyDevScenarioPreset
      ),
    undefined,
    { timeout: 30_000 }
  );
  failures.length = 0;
  await page.evaluate(() => {
    const forbiddenLabels = ['annotation-input-revisions', 'v09.expect', 'test-fixtures'];
    const runtime = window as unknown as {
      __e2e2809ForbiddenRecentEditObserved?: boolean;
      __e2e2809RecentEditObserver?: MutationObserver;
    };
    runtime.__e2e2809ForbiddenRecentEditObserved = false;
    runtime.__e2e2809RecentEditObserver = new MutationObserver(() => {
      const text = document.querySelector('[data-testid="home-recently-edited-list"]')?.textContent;
      if (text && forbiddenLabels.some((label) => text.includes(label))) {
        runtime.__e2e2809ForbiddenRecentEditObserved = true;
      }
    });
    runtime.__e2e2809RecentEditObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  const scenarioRoots = await page.evaluate(async () => {
    const runtime = window as unknown as {
      __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
      __workspaceStore: {
        getState(): { folders: Array<{ path: string; name: string; pinned?: boolean }> };
      };
    };
    await runtime.__scenarios.applyDevScenarioPreset('recently-edited-reference-boundary');
    return runtime.__workspaceStore.getState().folders.map(({ path, name, pinned }) => ({
      path,
      name,
      accessMode: pinned ? 'reference' : 'writable',
    }));
  });

  await page.locator('[data-testid="home-button"]').click();
  const homePanel = page.locator('[data-testid="home-panel"]');
  await expect(homePanel).toBeVisible();

  await expect
    .poll(
      () =>
        page.evaluate(async (roots) => {
          const rows = await window.electronAPI.db.select<
            Array<{ root_path: string; access_mode: string }>
          >(
            `SELECT path AS root_path, access_mode
             FROM workspaces
             WHERE path IN (${roots.map(() => '?').join(', ')})`,
            roots.map((root) => root.path)
          );
          return rows
            .map(
              (row) =>
                `${roots.find((root) => root.path === row.root_path)?.name}:${row.access_mode}`
            )
            .sort();
        }, scenarioRoots),
      { timeout: 15_000, message: 'scenario roots never received their durable access modes' }
    )
    .toEqual(['Writable project:writable', 'test-fixtures:reference']);

  const recentList = page.locator('[data-testid="home-recently-edited-list"]');

  await expect(recentList.getByText('future-sample.dnaforge-next', { exact: true })).toBeVisible();
  await expect(recentList.getByText('annotation-input-revisions', { exact: true })).toHaveCount(0);
  await expect(recentList.getByText('v09.expect', { exact: true })).toHaveCount(0);
  await expect(recentList.getByText('test-fixtures', { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const runtime = window as unknown as {
        __e2e2809ForbiddenRecentEditObserved?: boolean;
        __e2e2809RecentEditObserver?: MutationObserver;
      };
      runtime.__e2e2809RecentEditObserver?.disconnect();
      return runtime.__e2e2809ForbiddenRecentEditObserved;
    }),
    'reference activity flashed before access registration completed'
  ).toBe(false);
  expect(
    failures.filter((failure) => !failure.includes('WORKSPACE_BROWSER_NOT_MOUNTED')),
    'recent-activity workflow renderer errors'
  ).toEqual([]);
});

test('Home is full-screen while the live Explorer workspace survives the round trip', async ({
  page,
  workspace,
}) => {
  const sidebar = page.locator('[data-testid="files-sidebar"]');
  const mainLeft = async () =>
    Math.round(
      (await page.locator('[data-testid="workspace-main"]').boundingBox())?.x ?? Number.NaN
    );

  await expect(sidebar).toBeVisible();
  const sidebarWidth = Math.round((await sidebar.boundingBox())?.width ?? 0);
  expect(sidebarWidth).toBeGreaterThan(0);
  const leftWithSidebar = await mainLeft();

  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });
  const canvasSurface = page.locator('[data-testid="canvas-layout-width-surface"]');
  await expect(canvasSurface).toBeVisible();
  await canvasSurface.evaluate((element) => {
    (element as HTMLElement & { __e2e2452?: string }).__e2e2452 = 'preserved-workspace';
  });
  const explorerCanvasRect = await canvasSurface.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x), width: Math.round(rect.width) };
  });
  const canvasMountLogs: string[] = [];
  const collectCanvasMount = (message: { text(): string }) => {
    if (message.text().includes('[CanvasLayout] Layout changed:')) {
      canvasMountLogs.push(message.text());
    }
  };
  page.on('console', collectCanvasMount);

  await page.locator('[data-testid="home-button"]').click();

  await expect(sidebar).toBeHidden();
  await expect
    .poll(async () => leftWithSidebar - (await mainLeft()), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(sidebarWidth);

  const homeView = page.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();
  await expect(canvasSurface).toBeHidden();
  const hiddenCanvasRect = await canvasSurface.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x), width: Math.round(rect.width) };
  });
  expect(hiddenCanvasRect).toEqual(explorerCanvasRect);
  await expect(homeView.getByRole('heading', { name: /dna\s*forge/i })).toBeVisible();

  const box = await homeView.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(600);

  await expect(page.locator('[data-testid="home-button"]')).toHaveClass(/text-accent/);

  await page.locator('[data-testid="files-button"]').click();
  await expect(page.locator('[data-testid="home-panel"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
  await expect(canvasSurface).toBeVisible();
  expect(
    await canvasSurface.evaluate(
      (element) => (element as HTMLElement & { __e2e2452?: string }).__e2e2452
    )
  ).toBe('preserved-workspace');
  page.off('console', collectCanvasMount);
  expect(canvasMountLogs).toEqual([]);
});

test('Recently Edited surfaces a raw (never catalog-registered) file from git history alone', async ({
  compatibilityProject,
  page,
  workspace,
}) => {
  const fileName = 'e2e-recent-edit.txt';
  const displayName = 'e2e-recent-edit';
  writeFileSync(join(workspace.dir, fileName), 'recently edited content');
  workspace.git('add -A');
  workspace.git('commit -m "e2e: recently edited file"');

  await page.locator('[data-testid="home-button"]').click();
  const homeView = page.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();

  await expect(homeView.getByText(/recently edited/i)).toBeVisible();
  await expect(homeView.getByText(displayName, { exact: true })).toBeVisible();
  await expect(homeView.getByText(fileName)).toHaveCount(0);

  const compatibilityRoot = compatibilityProject.dir;
  await page.evaluate(async (path) => {
    await window.__test!.mountFolderInPlace(path);
    await window.__test!.setCompatibilityWorkspacePathForTest(path);
  }, compatibilityRoot);
  await page.evaluate((workspaceRoot) => {
    const workspaceStore = (
      window as unknown as {
        __workspaceStore: { getState: () => { removeFolder: (path: string) => void } };
      }
    ).__workspaceStore;
    workspaceStore.getState().removeFolder(workspaceRoot);
  }, workspace.dir);
  await expect
    .poll(
      () =>
        page.evaluate(
          (workspaceRoot) =>
            !(
              window as unknown as {
                __workspaceStore: { getState: () => { folders: Array<{ path: string }> } };
              }
            ).__workspaceStore
              .getState()
              .folders.some((folder) => folder.path === workspaceRoot),
          workspace.dir
        ),
      { timeout: 5_000 }
    )
    .toBe(true);

  const startedAt = Date.now();
  await homeView.getByText(displayName, { exact: true }).click();

  await expect(page.locator('[data-testid="home-panel"]')).toHaveCount(0, { timeout: 10_000 });
  expect(Date.now() - startedAt).toBeLessThan(10_000);
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
  await expect(page.getByTestId('text-viewer-tab')).toBeVisible();
  await expect(page.getByTestId('text-editor-filename')).toHaveText(fileName);

  const reopened = await page.evaluate((workspaceRoot) => {
    const runtime = window as unknown as {
      __workspaceStore: { getState: () => { folders: Array<{ path: string }> } };
      __test: {
        getCanvasState: () => {
          focusedPanelId: string;
          panels: Array<{
            id: string;
            activeTabId: string | null;
            tabs: Array<{ id: string; label: string; type: string }>;
          }>;
        };
      };
    };
    const canvas = runtime.__test.getCanvasState();
    const focused = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId);
    return {
      mountedExactPath: runtime.__workspaceStore
        .getState()
        .folders.some((folder) => folder.path === workspaceRoot),
      activeTab: focused?.tabs.find((tab) => tab.id === focused.activeTabId) ?? null,
    };
  }, workspace.dir);
  expect(reopened).toEqual({
    mountedExactPath: true,
    activeTab: expect.objectContaining({ label: fileName, type: 'text' }),
  });
});

test('Recently Edited list scrolls in place instead of growing the page when it overflows', async ({
  page,
  workspace,
}) => {
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(workspace.dir, `e2e-scroll-${i}.txt`), `content ${i}`);
  }
  workspace.git('add -A');
  workspace.git('commit -m "e2e: seed 12 recently edited files"');

  await page.locator('[data-testid="home-button"]').click();
  const list = page.locator('[data-testid="home-recently-edited-list"]');
  await expect(list).toBeVisible();
  await expect
    .poll(() => list.locator('button').count(), {
      message: 'Recently Edited should refresh after the active Home button is clicked',
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(12);

  const { scrollHeight, clientHeight } = await list.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(scrollHeight).toBeGreaterThan(clientHeight);

  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const scrolledTop = await list.evaluate((el) => el.scrollTop);
  expect(scrolledTop).toBeGreaterThan(0);
});

test("typing into Home's Ask AI and sending lands the SAME seeded conversation in a real chat tab (E2E-1586)", async ({
  page,
}) => {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as unknown as DesktopTestWindow).__aiSettingsStore;
    store?.setState({
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      isConfigured: true,
      assistantRoute: {
        kind: 'provider',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
      },
      providerStatuses: {
        anthropic: { isConfigured: true, keySource: 'keyring' },
        openai: { isConfigured: false, keySource: 'none' },
        google: { isConfigured: false, keySource: 'none' },
        xai: { isConfigured: false, keySource: 'none' },
        deepseek: { isConfigured: false, keySource: 'none' },
      },
      getApiKey: async () => 'sk-ant-test-key',
    });
  });

  await page.locator('[data-testid="home-button"]').click();
  const homeView = page.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();

  const prompt = 'What changed in this design?';
  const homeInput = homeView.getByTestId('ai-input');
  await homeInput.fill(prompt);
  await homeInput.press('Enter');

  await expect(page.locator('[data-testid="home-panel"]')).toHaveCount(0);
  const dockedInput = page.locator('[data-testid="ai-input"]');
  await expect(dockedInput).toBeVisible();
  await expect(dockedInput).toHaveValue('');
  await expect(page.locator('[data-testid="user-message"]')).toContainText(prompt);
});

test('Open tabs lists a real open tab and clicking it focuses that tab in Explorer', async ({
  page,
  workspace,
}) => {
  const fileName = basename(workspace.gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

  const displayName = fileName.replace(/\.gbk?$/i, '');
  const openTab = page.locator('[role="tab"]').filter({ hasText: displayName }).first();
  await expect(openTab).toBeVisible();

  await page.locator('[data-testid="home-button"]').click();
  const homeView = page.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();
  await expect(homeView.getByText(/open tabs/i)).toBeVisible();
  const homeTabRow = homeView
    .locator('[data-testid^="home-open-tab-"]')
    .filter({ has: page.getByText(displayName, { exact: true }) });
  await expect(homeTabRow).toBeVisible();

  await homeTabRow.click();

  await expect(page.locator('[data-testid="home-panel"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="files-sidebar"]')).toBeVisible();
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(displayName);
});

test('Open tabs and Recently edited sit side-by-side, and Ask AI is pinned flush at the bottom with no page scroll', async ({
  page,
  workspace,
}) => {
  const fileName = basename(workspace.gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

  writeFileSync(join(workspace.dir, 'e2e-layout-check.txt'), 'content');
  workspace.git('add -A');
  workspace.git('commit -m "e2e: seed a recently edited file"');

  await page.locator('[data-testid="home-button"]').click();
  const homeView = page.locator('[data-testid="home-panel"]');
  await expect(homeView).toBeVisible();

  const openTabsHeading = homeView.getByText(/open tabs/i);
  const recentlyEditedHeading = homeView.getByText(/recently edited/i);
  await expect(openTabsHeading).toBeVisible();
  await expect(recentlyEditedHeading).toBeVisible();

  const [openBox, recentBox] = await Promise.all([
    openTabsHeading.boundingBox(),
    recentlyEditedHeading.boundingBox(),
  ]);
  expect(openBox).not.toBeNull();
  expect(recentBox).not.toBeNull();
  expect(Math.abs(openBox!.y - recentBox!.y)).toBeLessThan(5);
  expect(recentBox!.x).toBeGreaterThan(openBox!.x + openBox!.width);

  const { scrollHeight, clientHeight } = await homeView.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(scrollHeight).toBeLessThanOrEqual(clientHeight);

  const [panelBox, footerBox] = await Promise.all([
    homeView.boundingBox(),
    homeView.getByTestId('home-ask-ai-footer').boundingBox(),
  ]);
  expect(panelBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  const gapToBottom = panelBox!.y + panelBox!.height - (footerBox!.y + footerBox!.height);
  expect(gapToBottom).toBeLessThan(2);
});

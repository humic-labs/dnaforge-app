// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { join } from 'path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

const TEST_API_PORT = '8099';
const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

async function launchElectron(userDataDir: string): Promise<ElectronApplication> {
  return _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...launchEnv(),
      ELECTRON_DISABLE_GPU: '1',
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
    },
    timeout: 30_000,
  });
}

async function clickMenuItemByLabel(
  electronApp: ElectronApplication,
  label: string
): Promise<void> {
  await electronApp.evaluate(({ Menu }, targetLabel) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('No application menu set');
    const stack = [...menu.items];
    while (stack.length > 0) {
      const item = stack.shift()!;
      if (item.label === targetLabel) {
        item.click();
        return;
      }
      if (item.submenu) stack.push(...item.submenu.items);
    }
    throw new Error(`Menu item not found: ${targetLabel}`);
  }, label);
}

async function assertPersistedMissingTabOnStartup(
  tabType: 'sequence' | 'table',
  extension: 'gb' | 'csv'
): Promise<void> {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'missing-file-startup-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const missingPath = join(
    homedir(),
    '.waypoint-test',
    `nonexistent-${process.pid}-${Date.now()}.${extension}`
  );

  let phase1: ElectronApplication | null = null;
  let phase2: ElectronApplication | null = null;
  try {
    phase1 = await launchElectron(userDataDir);
    const phase1Page = await phase1.firstWindow();
    await phase1Page.waitForLoadState('domcontentloaded');
    await phase1Page.waitForSelector('body', { timeout: 20_000 });

    await phase1Page.evaluate(
      ({ path, type }) => {
        const state = {
          state: {
            panels: {
              main: {
                id: 'main',
                tabs: [
                  {
                    id: 'phase1-missing-tab',
                    type,
                    entityId: path,
                    label: path.split('/').pop() ?? `missing.${type === 'table' ? 'csv' : 'gb'}`,
                  },
                ],
                activeTabId: 'phase1-missing-tab',
              },
            },
            layout: { type: 'panel', panelId: 'main' },
            focusedPanelId: 'main',
          },
          version: 1,
        };
        localStorage.setItem('waypoint-desktop-canvas', JSON.stringify(state));
      },
      { path: missingPath, type: tabType }
    );
    await phase1.close();
    phase1 = null;

    phase2 = await launchElectron(userDataDir);
    const phase2Page = await phase2.firstWindow();
    await phase2Page.waitForLoadState('domcontentloaded');

    const pageErrors: string[] = [];
    phase2Page.on('pageerror', (err) => pageErrors.push(err.message));
    phase2Page.on('crash', () => pageErrors.push('renderer crashed'));

    await phase2Page.waitForSelector('[data-testid="files-button"]', {
      timeout: 20_000,
    });

    await phase2Page.waitForFunction(
      () => {
        const ts = (
          window as unknown as {
            __test?: { getCanvasStore?: () => { oversizeScanComplete: boolean } };
          }
        ).__test;
        return ts?.getCanvasStore?.()?.oversizeScanComplete === true;
      },
      { timeout: 10_000 }
    );

    const loadStatus = await phase2Page.evaluate((target) => {
      const ts = (
        window as unknown as {
          __test?: {
            getCanvasStore?: () => {
              panels: Record<string, { tabs: Array<{ entityId: string; loadStatus?: string }> }>;
            };
          };
        }
      ).__test;
      const store = ts?.getCanvasStore?.();
      if (!store) return null;
      for (const panel of Object.values(store.panels)) {
        const tab = panel.tabs.find((t) => t.entityId === target);
        if (tab) return tab.loadStatus ?? null;
      }
      return null;
    }, missingPath);
    expect(loadStatus).toBe('missing');

    await expect(phase2Page.locator('[data-testid="canvas-missing-file-tab"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect(phase2Page.getByText('Failed to open table')).toHaveCount(0);
    await expect(phase2Page.getByText(/ENOENT|no such file/i)).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  } finally {
    if (phase2) await phase2.close().catch(() => undefined);
    if (phase1) await phase1.close().catch(() => undefined);
    if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

test('persisted sequence tab pointing at a missing file renders MissingFileTab on startup', async () => {
  await assertPersistedMissingTabOnStartup('sequence', 'gb');
});

test('persisted table tab pointing at a missing CSV renders MissingFileTab on startup', async () => {
  await assertPersistedMissingTabOnStartup('table', 'csv');
});

test('persisted relative table tab resolves against the SQLite workspace on cold start', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'relative-table-startup-userdata-'));
  const workspaceRoot = realpathSync(
    mkdtempSync(join(TEST_USERDATA_ROOT, 'relative-table-workspace-'))
  );
  execFileSync('git', ['init', '--quiet', workspaceRoot]);
  const relativePath = 'tables/quoted-notes.csv';
  const csvPath = join(workspaceRoot, relativePath);
  mkdirSync(join(workspaceRoot, 'tables'), { recursive: true });
  writeFileSync(csvPath, 'sample,notes\nSYN-001,"contains, comma"\n');
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  let phase1: ElectronApplication | null = null;
  let phase2: ElectronApplication | null = null;
  try {
    phase1 = await launchElectron(userDataDir);
    const phase1Page = await phase1.firstWindow();
    await phase1Page.waitForLoadState('domcontentloaded');
    await phase1Page.waitForSelector('body', { timeout: 20_000 });

    await phase1Page.waitForFunction(() => {
      const bridge: unknown = Reflect.get(window, '__test');
      return (
        bridge !== null &&
        typeof bridge === 'object' &&
        'mountFolderInPlace' in bridge &&
        typeof bridge.mountFolderInPlace === 'function'
      );
    });
    await phase1Page.evaluate(async (root) => {
      const bridge: unknown = Reflect.get(window, '__test');
      if (
        !bridge ||
        typeof bridge !== 'object' ||
        !('mountFolderInPlace' in bridge) ||
        typeof bridge.mountFolderInPlace !== 'function' ||
        !('getWorkspaceRootPaths' in bridge) ||
        typeof bridge.getWorkspaceRootPaths !== 'function'
      )
        throw new Error('Cold-start fixture admission bridge is unavailable.');
      await bridge.mountFolderInPlace(root);
      const owners = await window.electronAPI.db.select<
        Array<{
          id: number;
          path: string;
          archived_at: number | null;
          trashed_at: number | null;
          access_mode: string;
        }>
      >('SELECT id, path, archived_at, trashed_at, access_mode FROM workspaces WHERE path = ?', [
        root,
      ]);
      const roots: unknown = bridge.getWorkspaceRootPaths();
      if (
        !Array.isArray(roots) ||
        !roots.includes(root) ||
        owners.length !== 1 ||
        !Number.isSafeInteger(owners[0].id) ||
        owners[0].id <= 0 ||
        owners[0].path !== root ||
        owners[0].archived_at !== null ||
        owners[0].trashed_at !== null ||
        owners[0].access_mode !== 'writable'
      )
        throw new Error('Cold-start fixture has no exact active writable workspace owner.');
    }, workspaceRoot);

    await phase1Page.evaluate(
      async ({ entityId, root }) => {
        const api = (
          window as unknown as {
            electronAPI: {
              db: {
                execute: (sql: string, params?: unknown[]) => Promise<{ changes: number }>;
              };
            };
          }
        ).electronAPI;
        await api.db.execute(
          `INSERT OR REPLACE INTO settings (key, value, updated_at)
           VALUES ('current_workspace_path', ?, ?)`,
          [root, Date.now()]
        );
        localStorage.setItem(
          'waypoint-desktop-canvas',
          JSON.stringify({
            state: {
              panels: {
                main: {
                  id: 'main',
                  tabs: [
                    {
                      id: 'relative-table-tab',
                      type: 'table',
                      entityId,
                      label: 'quoted-notes.csv',
                    },
                  ],
                  activeTabId: 'relative-table-tab',
                },
              },
              layout: { type: 'panel', panelId: 'main' },
              focusedPanelId: 'main',
            },
            version: 3,
          })
        );
      },
      { entityId: relativePath, root: workspaceRoot }
    );
    await phase1.close();
    phase1 = null;

    phase2 = await launchElectron(userDataDir);
    const phase2Page = await phase2.firstWindow();
    await phase2Page.waitForLoadState('domcontentloaded');
    await phase2Page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await phase2Page.waitForFunction(
      () =>
        (
          window as unknown as {
            __test?: { getCanvasStore?: () => { oversizeScanComplete: boolean } };
          }
        ).__test?.getCanvasStore?.()?.oversizeScanComplete === true,
      { timeout: 10_000 }
    );

    await expect(phase2Page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 10_000 });
    await expect(phase2Page.getByTestId('table-grid').getByText('SYN-001')).toBeVisible();
    await expect(phase2Page.getByTestId('canvas-missing-file-tab')).toHaveCount(0);
    await expect(phase2Page.getByText('Failed to open table')).toHaveCount(0);
    await expect(phase2Page.getByText(/ENOENT|no such file/i)).toHaveCount(0);
  } finally {
    if (phase2) await phase2.close().catch(() => undefined);
    if (phase1) await phase1.close().catch(() => undefined);
    if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('reopening a table tab revalidates the file and Retry recovers after restoration', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'missing-table-reopen-userdata-'));
  const workspaceRoot = realpathSync(
    mkdtempSync(join(TEST_USERDATA_ROOT, 'missing-table-reopen-workspace-'))
  );
  execFileSync('git', ['init', '--quiet', workspaceRoot]);
  const csvPath = join(workspaceRoot, 'missing-table-reopen.csv');
  const csvEntityId = csvPath;
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
  writeFileSync(csvPath, 'sample,condition\nSYN-001,control\n');

  let app: ElectronApplication | null = null;
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(() => {
      const bridge: unknown = Reflect.get(window, '__test');
      return (
        !!(window as unknown as { __canvasStore?: unknown }).__canvasStore &&
        bridge !== null &&
        typeof bridge === 'object' &&
        'mountFolderInPlace' in bridge &&
        typeof bridge.mountFolderInPlace === 'function'
      );
    });
    await page.evaluate(async (root) => {
      const bridge: unknown = Reflect.get(window, '__test');
      if (
        !bridge ||
        typeof bridge !== 'object' ||
        !('mountFolderInPlace' in bridge) ||
        typeof bridge.mountFolderInPlace !== 'function'
      )
        throw new Error('Project admission bridge is unavailable.');
      await bridge.mountFolderInPlace(root);
    }, workspaceRoot);

    await page.evaluate(
      ({ filePath, entityId }) => {
        const store = (
          window as unknown as {
            __canvasStore: {
              getState: () => {
                reset: () => void;
                openTab: (
                  panelId: string,
                  tab: { type: 'table'; entityId: string; label: string }
                ) => string;
                updateTab: (
                  panelId: string,
                  tabId: string,
                  updates: { loadStatus: 'loaded'; fileSizeBytes: number }
                ) => void;
              };
            };
          }
        ).__canvasStore.getState();
        store.reset();
        const tabId = store.openTab('main', {
          type: 'table',
          entityId,
          label: filePath.split('/').pop() ?? 'missing-table.csv',
        });
        store.updateTab('main', tabId, { loadStatus: 'loaded', fileSizeBytes: 34 });
      },
      { filePath: csvPath, entityId: csvEntityId }
    );

    await expect(page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('table-grid').getByText('SYN-001')).toBeVisible();

    await clickMenuItemByLabel(app, 'Close Tab');
    await expect(page.locator(`[role="tab"][data-tab-type="table"]`)).toHaveCount(0);
    unlinkSync(csvPath);

    await clickMenuItemByLabel(app, 'Reopen Closed Tab');
    await expect(page.getByTestId('canvas-missing-file-tab')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Failed to open table')).toHaveCount(0);
    await expect(page.getByText(/ENOENT|no such file/i)).toHaveCount(0);

    const reopenedStatus = await page.evaluate((entityId) => {
      const state = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              panels: Record<string, { tabs: Array<{ entityId: string; loadStatus?: string }> }>;
            };
          };
        }
      ).__canvasStore.getState();
      return Object.values(state.panels)
        .flatMap((panel) => panel.tabs)
        .find((tab) => tab.entityId === entityId)?.loadStatus;
    }, csvEntityId);
    expect(reopenedStatus).toBe('missing');

    writeFileSync(csvPath, 'sample,condition\nSYN-001,restored\n');
    await page.getByTestId('missing-file-tab-retry').click();
    await expect(page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('table-grid').getByText('restored')).toBeVisible();
  } finally {
    if (app) await app.close().catch(() => undefined);
    if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

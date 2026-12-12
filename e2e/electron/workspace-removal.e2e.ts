// @electron-lane linux
import type { ElectronApplication, Page } from '@playwright/test';
import { existsSync, readFileSync } from 'fs';
import { execSync } from 'child_process';
import { basename, extname, join } from 'path';
import { test, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { readLimsWorkspaceRetentionSnapshot } from './helpers/lims-audit-oracle';
import { dblclickOpenableFileTreeRow } from './helpers/openable-workspace-sequence';

type TestBridge = {
  openWorkspaceFolder?: (path: string) => Promise<unknown>;
  mountFolderInPlace?: (path: string) => Promise<void>;
  waitForWorkspaceReconcileIdle?: (path: string) => Promise<void>;
};

type WorkspaceRow = {
  path: string;
  name: string;
  repo_uuid: string;
  origin_path: string | null;
  archived_at: number | null;
  trashed_at: number | null;
};

type ArchiveDebugState = {
  folders: Array<{ path: string; name: string; pinned?: boolean }>;
  currentWorkspacePath: string | null;
  row: WorkspaceRow | null;
};

type CatalogSequenceRow = {
  path: string;
  status: string;
  content_hash: string | null;
  object_uuid: string | null;
  entity_name: string;
  entity_type: string;
  workspace_archived_at: number | null;
};

async function archiveWorkspaceRowFixture(
  electronApp: ElectronApplication,
  repoPath: string
): Promise<number> {
  return electronApp.evaluate(
    async ({ app }, input) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
      const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
      const Database = createRequire(join(app.getAppPath(), 'package.json'))(
        'better-sqlite3'
      ) as typeof import('better-sqlite3');
      const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        return db
          .prepare('UPDATE workspaces SET archived_at = ? WHERE path = ?')
          .run(input.archivedAt, input.repoPath).changes;
      } finally {
        db.close();
      }
    },
    { repoPath, archivedAt: Date.now() }
  );
}

async function mountedManagedProjectPaths(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const win = window as unknown as {
      __workspaceStore?: {
        getState: () => {
          folders: Array<{ path: string; name: string; pinned?: boolean }>;
        };
      };
    };
    return (win.__workspaceStore?.getState().folders ?? [])
      .filter((folder) => !folder.pinned)
      .map((folder) => folder.path);
  });
}

async function expectManagedProjectsMounted(page: Page, repoPaths: string[]): Promise<void> {
  await expect
    .poll(async () => (await mountedManagedProjectPaths(page)).sort(), {
      timeout: 15000,
      message: 'expected managed project set should be mounted',
    })
    .toEqual([...repoPaths].sort());
}

function managedPlasmidPaths(
  repoPath: string,
  originalFilePath: string
): { packageRoot: string; productPath: string } {
  const productFile = basename(originalFilePath);
  const extension = extname(productFile);
  const packageStem = productFile.slice(0, -extension.length);
  const packageRoot = join(repoPath, packageStem);
  return { packageRoot, productPath: join(packageRoot, productFile) };
}

function managedPlasmidDocumentId(packageRoot: string): string {
  const marker = JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')) as {
    id?: unknown;
  };
  if (typeof marker.id !== 'string' || marker.id.length === 0) {
    throw new Error(`Managed plasmid package has no stable document ID: ${packageRoot}`);
  }
  return marker.id;
}

async function openFileFromTree(page: Page, entryPath: string): Promise<void> {
  const fileItem = page.locator(`[data-testid="file-tree-item"][data-entry-path="${entryPath}"]`);
  await dblclickOpenableFileTreeRow(fileItem);
}

async function enterSequenceEditMode(page: Page): Promise<void> {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas bounding box not found');

  const yPositions = [30, 50, 70, 90, 110, 130, 150, 170, 200, 230, 260, 300, 340, 380];
  for (const y of yPositions) {
    if (y >= box.height) continue;
    await canvas.click({ position: { x: 200, y }, button: 'right', force: true });

    const editItem = page.locator('text=Edit Sequence');
    if (await editItem.isVisible().catch(() => false)) {
      await editItem.click();
      await expect(page.locator('[data-testid="edit-mode-bar"]')).toBeVisible({ timeout: 5000 });
      return;
    }

    await page.keyboard.press('Escape');
    await editItem.waitFor({ state: 'hidden', timeout: 1000 }).catch(() => {});
  }

  throw new Error('Could not find nucleotide row to enter edit mode');
}

async function openProjectRootMenu(page: Page, repoPath: string): Promise<void> {
  const safePath = repoPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const button = page.locator(
    `[data-testid="project-root-menu-button"][data-project-path="${safePath}"]`
  );
  await expect(button).toBeVisible({ timeout: 15000 });
  await button.click();
}

async function openProjectRootAddPicker(page: Page, repoPath: string): Promise<void> {
  const safePath = repoPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const button = page.locator(
    `[data-testid="project-root-create-button"][data-project-path="${safePath}"]`
  );
  await expect(button).toBeVisible({ timeout: 15000 });
  await button.click();
  const picker = page.getByTestId('explorer-add-picker');
  await expect(picker).toBeVisible({ timeout: 5000 });
  await expect(picker).toHaveAttribute('data-destination-path', repoPath);
}

async function sequenceTabEntityIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __test?: {
          getCanvasState?: () => {
            panels: Array<{ tabs: Array<{ type: string; entityId: string }> }>;
          };
        };
      }
    ).__test?.getCanvasState?.();
    return (state?.panels ?? [])
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.type === 'sequence')
      .map((tab) => tab.entityId);
  });
}

async function queryManagedWorkspaceByOrigin(
  page: Page,
  originPath: string
): Promise<WorkspaceRow | null> {
  return page.evaluate(async (sourcePath) => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
        };
      }
    ).electronAPI;
    const rows = await api.db.select<WorkspaceRow[]>(
      `SELECT path, name, repo_uuid, origin_path, archived_at, trashed_at
       FROM workspaces
       WHERE origin_path = ? AND repo_uuid IS NOT NULL`,
      [sourcePath]
    );
    return rows[0] ?? null;
  }, originPath);
}

async function queryWorkspaceByPath(page: Page, repoPath: string): Promise<WorkspaceRow | null> {
  return page.evaluate(async (path) => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
        };
      }
    ).electronAPI;
    const rows = await api.db.select<WorkspaceRow[]>(
      `SELECT path, name, repo_uuid, origin_path, archived_at, trashed_at
       FROM workspaces
       WHERE path = ?`,
      [path]
    );
    return rows[0] ?? null;
  }, repoPath);
}

async function queryCatalogSequenceByPath(
  page: Page,
  sequencePath: string
): Promise<CatalogSequenceRow | null> {
  return page.evaluate(async (path) => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
        };
      }
    ).electronAPI;
    const rows = await api.db.select<CatalogSequenceRow[]>(
      `SELECT
         cef.path,
         cef.status,
         cef.content_hash,
         cef.object_uuid,
         ce.name AS entity_name,
         ce.type AS entity_type,
         w.archived_at AS workspace_archived_at
       FROM catalog_entity_files cef
       JOIN catalog_entities ce ON ce.id = cef.entity_id
       LEFT JOIN workspaces w ON w.id = cef.workspace_id
       WHERE cef.path = ?`,
      [path]
    );
    return rows[0] ?? null;
  }, sequencePath);
}

async function mountManagedWorkspace(page: Page, sourceDir: string): Promise<WorkspaceRow> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
    null,
    { timeout: 20000 }
  );
  await page.evaluate(
    (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
    sourceDir
  );

  await expect
    .poll(async () => (await queryManagedWorkspaceByOrigin(page, sourceDir))?.path ?? null, {
      timeout: 20000,
      message: 'managed workspace row was not created from the source folder',
    })
    .toBeTruthy();

  const row = await queryManagedWorkspaceByOrigin(page, sourceDir);
  expect(row).not.toBeNull();
  await expect(page.locator(`button[role="treeitem"][data-entry-path="${row!.path}"]`)).toBeVisible(
    {
      timeout: 15000,
    }
  );
  return row!;
}

async function acceptInAppConfirm(page: Page, expected: string | RegExp): Promise<void> {
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await expect(dialog).toContainText(expected);
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(dialog).not.toBeVisible({ timeout: 5000 });
}

async function requestProjectTrash(page: Page, app: ElectronApplication, path: string) {
  if (process.env.DNAFORGE_E2E_PUBLIC_SOURCE_SHA) {
    await page.evaluate(async (repoPath) => {
      await window.__test!.waitForNativeDocumentReadiness();
      await window.electronAPI.fs.assertFileDocumentsClean(repoPath);
    }, path);
  }
  const stderr = app.process().stderr;
  let nativeErrors = '';
  const collect = (chunk: Buffer) => {
    nativeErrors += chunk.toString();
  };
  stderr?.on('data', collect);
  try {
    await openProjectRootMenu(page, path);
    await page.getByRole('menuitem', { name: 'Move to Trash…' }).click();
    await acceptInAppConfirm(
      page,
      /without retained records or history.*deleted after 30 days.*restore/i
    );
    if (process.env.DNAFORGE_E2E_PUBLIC_SOURCE_SHA) {
      await expect(
        page.locator('[data-toast-definition="app-couldn-t-move-example-to-trash"]')
      ).toBeVisible();
      await expect
        .poll(() => nativeErrors)
        .toContain(
          "Error occurred in handler for 'workspace:transitionLifecycle': Error: SAVED_ENTITY_CONTENT:"
        );
      await expect(
        page.locator(`button[role="treeitem"][data-entry-path="${path}"]`)
      ).toBeVisible();
    }
  } finally {
    stderr?.off('data', collect);
  }
}

async function loadPreviouslyTrashedProject(
  page: Page,
  electronApp: ElectronApplication,
  row: WorkspaceRow
) {
  const changes = await electronApp.evaluate(async ({ app }, { path, repo_uuid }) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const profile = app.getPath('userData');
    if (path !== join(profile, 'managed-workspaces', repo_uuid, 'repo')) {
      throw new Error('Expected a managed project in the disposable Electron profile.');
    }
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(profile, 'dnaforge.db'), { fileMustExist: true });
    try {
      return db
        .prepare(
          'UPDATE workspaces SET trashed_at = ? WHERE path = ? AND repo_uuid = ? AND trashed_at IS NULL AND archived_at IS NULL'
        )
        .run(Date.now(), path, repo_uuid).changes;
    } finally {
      db.close();
    }
  }, row);
  expect(changes).toBe(1);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Manage projects' })).toBeVisible();
  await page.evaluate(() => window.__test!.waitForNativeDocumentReadiness());
}

async function archiveWorkspaceFolder(page: Page, workspaceDir: string) {
  const rootFolderButton = page.locator(
    `button[role="treeitem"][data-entry-path="${workspaceDir}"]`
  );
  await expect(rootFolderButton).toBeVisible({ timeout: 15000 });
  await rootFolderButton.click({ button: 'right' });

  await expect(page.getByRole('menuitem', { name: 'Remove from Workspace' })).toHaveCount(0);
  const archiveItem = page.getByRole('menuitem', { name: /archive project/i });
  await expect(archiveItem).toBeVisible({ timeout: 5000 });

  await archiveItem.click();
  await acceptInAppConfirm(page, 'Archive');

  try {
    await expect(rootFolderButton).not.toBeVisible({ timeout: 10000 });
  } catch (error) {
    const debug = await page.evaluate(async (repoPath) => {
      const win = window as unknown as {
        __workspaceStore?: {
          getState: () => {
            folders: Array<{ path: string; name: string; pinned?: boolean }>;
          };
        };
        electronAPI: {
          db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
        };
      };
      const settingRows = await win.electronAPI.db.select<Array<{ value: string }>>(
        'SELECT value FROM settings WHERE key = ?',
        ['current_workspace_path']
      );
      const workspaceRows = await win.electronAPI.db.select<WorkspaceRow[]>(
        `SELECT path, name, repo_uuid, origin_path, archived_at
         FROM workspaces
         WHERE path = ?`,
        [repoPath]
      );
      return {
        folders: win.__workspaceStore?.getState().folders ?? [],
        currentWorkspacePath: settingRows[0]?.value ?? null,
        row: workspaceRows[0] ?? null,
      } satisfies ArchiveDebugState;
    }, workspaceDir);
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nArchive debug: ${JSON.stringify(
        debug
      )}`
    );
  }
}

async function getSettingValue(page: Page, key: string) {
  return page.evaluate(async (k) => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
        };
      }
    ).electronAPI;
    const rows = await api.db.select<Array<{ value: string }>>(
      'SELECT value FROM settings WHERE key = ?',
      [k]
    );
    return rows.length > 0 ? rows[0].value : null;
  }, key);
}

test.describe('Workspace Archive (replaces casual Remove)', () => {
  test('managed workspace folder appears in file tree after import mount', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    const fileItem = noWorkspacePage.locator('[data-testid="file-tree-item"]').first();
    await expect(fileItem).toBeVisible({ timeout: 15000 });

    const rootFolder = noWorkspacePage.locator(
      `button[role="treeitem"][data-entry-path="${row.path}"]`
    );
    await expect(rootFolder).toBeVisible({ timeout: 5000 });
    expect(row.origin_path).toBe(workspace.dir);
    expect(row.repo_uuid).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('Archive removes the managed folder from the file tree', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    await archiveWorkspaceFolder(noWorkspacePage, row.path);

    const removedFolder = noWorkspacePage.locator(
      `button[role="treeitem"][data-entry-path="${row.path}"]`
    );
    await expect(removedFolder).not.toBeVisible({ timeout: 5000 });
  });

  test('Archive clears current_workspace_path in SQLite', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    const pathBefore = await getSettingValue(noWorkspacePage, 'current_workspace_path');
    expect(pathBefore).toBe(row.path);

    await archiveWorkspaceFolder(noWorkspacePage, row.path);

    const pathAfter = await getSettingValue(noWorkspacePage, 'current_workspace_path');
    expect(pathAfter).toBeNull();
  });

  test('startup refuses an archived current-project pointer instead of mounting a broken root', async ({
    noWorkspacePage,
    noWorkspaceElectronApp,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    expect(await archiveWorkspaceRowFixture(noWorkspaceElectronApp, row.path)).toBe(1);
    await noWorkspacePage.evaluate(async (repoPath) => {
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
        [repoPath, Date.now()]
      );
    }, row.path);

    await noWorkspacePage.reload();
    await noWorkspacePage.waitForSelector('body', { timeout: 20_000 });

    await expect
      .poll(() => getSettingValue(noWorkspacePage, 'current_workspace_path'))
      .not.toBe(row.path);
    await expect.poll(() => mountedManagedProjectPaths(noWorkspacePage)).not.toContain(row.path);
    await expect(noWorkspacePage.locator('body')).not.toContainText(
      'WORKSPACE_BROWSER_NOT_MOUNTED'
    );
    await expect(noWorkspacePage.locator('body')).not.toContainText(
      "Error invoking remote method 'workspace:listChildren'"
    );
  });

  test('managed workspace row is preserved and archived after Archive', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    await archiveWorkspaceFolder(noWorkspacePage, row.path);

    const workspaceRow = await queryWorkspaceByPath(noWorkspacePage, row.path);

    expect(workspaceRow).not.toBeNull();
    expect(workspaceRow?.path).toBe(row.path);
    expect(workspaceRow?.repo_uuid).toBe(row.repo_uuid);
    expect(workspaceRow?.origin_path).toBe(workspace.dir);
    expect(workspaceRow?.archived_at).toEqual(expect.any(Number));
  });

  test('AppBar project library keeps multiple managed projects mounted and usable', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({ name: 'second-project', fixture: 'largeCircular' });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);

      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);
      expect(await getSettingValue(noWorkspacePage, 'current_workspace_path')).toBe(first.path);
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${first.path}"]`)
      ).toBeVisible({ timeout: 15000 });
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${second.path}"]`)
      ).toBeVisible({ timeout: 15000 });

      const manageProjects = noWorkspacePage.getByRole('button', { name: 'Manage projects' });
      await expect(manageProjects).toBeVisible({ timeout: 15000 });
      await manageProjects.click();

      const firstRow = noWorkspacePage
        .getByTestId('project-switcher-current')
        .getByTestId(`project-switcher-row-${first.repo_uuid}`);
      await expect(firstRow).toBeVisible({ timeout: 10000 });
      await expect(firstRow).toContainText('Open');
      await noWorkspacePage.getByRole('button', { name: 'Close project switcher' }).click();

      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${first.path}"]`)
      ).toBeVisible({ timeout: 15000 });
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${second.path}"]`)
      ).toBeVisible({ timeout: 15000 });
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);
      await expect
        .poll(async () => getSettingValue(noWorkspacePage, 'current_workspace_path'), {
          timeout: 10000,
          message: 'opening a project from the library must not redefine the open set',
        })
        .toBe(first.path);

      const firstSequence = managedPlasmidPaths(first.path, workspace.gbFile);
      const secondSequence = managedPlasmidPaths(second.path, alternate.gbFile);
      await openFileFromTree(noWorkspacePage, firstSequence.packageRoot);
      await openFileFromTree(noWorkspacePage, secondSequence.packageRoot);
      const firstDocumentId = managedPlasmidDocumentId(firstSequence.packageRoot);
      const secondDocumentId = managedPlasmidDocumentId(secondSequence.packageRoot);
      await expect
        .poll(async () => sequenceTabEntityIds(noWorkspacePage), {
          timeout: 20000,
          message: 'sequence tabs from both mounted projects should coexist',
        })
        .toEqual(expect.arrayContaining([firstDocumentId, secondDocumentId]));
    } finally {
      alternate.cleanup();
    }
  });

  test('Manage projects searches for and opens an active project that is outside Files', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({
      name: 'closed-active-project',
      fixture: 'largeCircular',
    });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);

      await noWorkspacePage.evaluate((path) => {
        const store = (
          window as unknown as {
            __workspaceStore: { getState: () => { removeFolder: (path: string) => void } };
          }
        ).__workspaceStore.getState();
        store.removeFolder(path);
      }, second.path);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path]);
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${second.path}"]`)
      ).toHaveCount(0);

      await noWorkspacePage.getByRole('button', { name: 'Manage projects' }).click();
      const search = noWorkspacePage.getByPlaceholder('Search projects');
      await search.fill('does-not-match-any-project');
      await expect(
        noWorkspacePage.getByTestId('project-switcher-current').getByText('No matching projects')
      ).toBeVisible();
      await search.fill(second.name.slice(0, Math.max(3, Math.floor(second.name.length / 2))));
      const row = noWorkspacePage.getByTestId(`project-switcher-row-${second.repo_uuid}`);
      await expect(row).toBeVisible();
      await row.click();

      await expect(noWorkspacePage.getByTestId('project-switcher-popover')).toHaveCount(0);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${second.path}"]`)
      ).toBeVisible({ timeout: 15_000 });

      await noWorkspacePage.getByRole('button', { name: 'Manage projects' }).click();
      await expect(
        noWorkspacePage
          .getByTestId('project-switcher-current')
          .getByTestId(`project-switcher-row-${second.repo_uuid}`)
      ).toContainText('Open');
    } finally {
      alternate.cleanup();
    }
  });

  test('Manage projects creates an empty named project without importing a folder', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    await expectManagedProjectsMounted(noWorkspacePage, [first.path]);
    await expect(noWorkspacePage.getByRole('button', { name: 'New…', exact: true })).toHaveCount(0);

    await noWorkspacePage.getByRole('button', { name: 'Manage projects' }).click();
    await noWorkspacePage.getByTestId('project-switcher-new-project').click();
    await noWorkspacePage.getByLabel('New project name').fill('E2E-2985 empty project');
    await noWorkspacePage.getByTestId('project-switcher-new-project-create').click();
    await expect(noWorkspacePage.getByTestId('project-switcher-popover')).toHaveCount(0);

    const created = await noWorkspacePage.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> } };
        }
      ).electronAPI;
      return api.db.select<WorkspaceRow[]>(
        `SELECT path, name, repo_uuid, origin_path, archived_at, trashed_at
         FROM workspaces WHERE name = ? AND repo_uuid IS NOT NULL`,
        ['E2E-2985 empty project']
      );
    });
    expect(created).toHaveLength(1);
    expect(created[0].origin_path).toBeNull();
    expect(existsSync(join(created[0].path, '.git'))).toBe(true);
    await expectManagedProjectsMounted(noWorkspacePage, [first.path, created[0].path]);
    await expect(
      noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${created[0].path}"]`)
    ).toContainText('E2E-2985 empty project', { timeout: 15_000 });
  });

  test('sequence save in a managed project root is committed to that project git history', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({ name: 'managed-save-history' });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);
      await noWorkspacePage.evaluate(
        async (roots) => {
          const bridge = (window as unknown as { __test: TestBridge }).__test;
          await Promise.all(roots.map((root) => bridge.waitForWorkspaceReconcileIdle!(root)));
        },
        [first.path, second.path]
      );
      const firstHeadBeforeSave = execSync('git rev-parse HEAD', {
        cwd: first.path,
        encoding: 'utf8',
      }).trim();

      const secondSequence = managedPlasmidPaths(second.path, alternate.gbFile);
      const original = readFileSync(secondSequence.productPath, 'utf8');

      await openFileFromTree(noWorkspacePage, secondSequence.packageRoot);
      await expect(
        noWorkspacePage.locator('[data-testid="sequence-viewer-container"]')
      ).toBeVisible({ timeout: 10000 });

      await enterSequenceEditMode(noWorkspacePage);
      const canvas = noWorkspacePage
        .locator('[data-testid="sequence-viewer-container"] canvas')
        .first();
      await canvas.click({ position: { x: 100, y: 50 }, force: true });
      await noWorkspacePage.keyboard.type('AAA');
      await noWorkspacePage.click('[data-testid="edit-mode-save-btn"]');
      await expect(noWorkspacePage.locator('[data-testid="edit-mode-bar"]')).not.toBeVisible({
        timeout: 10000,
      });

      await expect
        .poll(() => readFileSync(secondSequence.productPath, 'utf8'), {
          timeout: 10000,
          message: 'sequence save should update the managed repo file on disk',
        })
        .not.toBe(original);
      await expect
        .poll(
          () =>
            execSync('git status --porcelain', {
              cwd: second.path,
              encoding: 'utf8',
            }).trim(),
          {
            timeout: 20000,
            message: 'editor save should auto-commit sequence drift in the owning project',
          }
        )
        .toBe('');

      const log = execSync('git log --oneline', { cwd: second.path, encoding: 'utf8' });
      expect(log.split('\n').filter(Boolean).length).toBeGreaterThanOrEqual(2);
      expect(log).toMatch(/Auto-save|reconcile: capture working changes/);
      expect(execSync('git rev-parse HEAD', { cwd: first.path, encoding: 'utf8' }).trim()).toBe(
        firstHeadBeforeSave
      );

      await noWorkspacePage.locator('[data-testid="toolbar-git-history"]').click();
      await expect(noWorkspacePage.getByText('This file is not in a git repository.')).toHaveCount(
        0
      );

      await expect(
        noWorkspacePage.getByRole('button', { name: /^Sequence saved / }).first()
      ).toBeVisible({
        timeout: 10000,
      });
    } finally {
      alternate.cleanup();
    }
  });

  test('Project Home shows repo-wide history from the managed git repo', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    await expect(noWorkspacePage.getByRole('button', { name: 'Manage projects' })).toBeVisible({
      timeout: 15000,
    });
    const workspaceMain = noWorkspacePage.getByTestId('workspace-main');
    await expect(workspaceMain).not.toHaveClass(/invisible/);

    await openProjectRootMenu(noWorkspacePage, row.path);
    await noWorkspacePage.getByRole('menuitem', { name: /project history/i }).click();

    const projectHome = noWorkspacePage.getByTestId('project-home');
    await expect(projectHome).toBeVisible({ timeout: 10000 });
    await expect(workspaceMain).toHaveClass(/invisible/);
    await expect(projectHome.getByRole('heading', { name: row.name })).toBeVisible();
    await expect(noWorkspacePage.getByTestId('project-history-timeline')).toBeVisible({
      timeout: 10000,
    });
    await expect(projectHome.getByText('Initial import')).toBeVisible({ timeout: 10000 });

    await noWorkspacePage.getByTestId('project-home-close').click();
    await expect(projectHome).not.toBeVisible({ timeout: 10000 });
    await expect(workspaceMain).not.toHaveClass(/invisible/);
  });

  test('Project Home archive removes only that mounted project and preserves the other', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({
      name: 'archive-preserve-other',
      fixture: 'largeCircular',
    });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);
      expect(await getSettingValue(noWorkspacePage, 'current_workspace_path')).toBe(first.path);

      await expect(noWorkspacePage.getByRole('button', { name: 'Manage projects' })).toBeVisible({
        timeout: 15000,
      });
      await openProjectRootMenu(noWorkspacePage, second.path);
      await noWorkspacePage.getByRole('menuitem', { name: /project history/i }).click();
      await expect(noWorkspacePage.getByTestId('project-home')).toBeVisible({ timeout: 10000 });
      await expect(
        noWorkspacePage.getByTestId('project-home').getByRole('heading', { name: second.name })
      ).toBeVisible();

      await noWorkspacePage.getByTestId('project-home-archive').click();
      await acceptInAppConfirm(noWorkspacePage, 'Archive');

      await expect(noWorkspacePage.getByTestId('project-home')).not.toBeVisible({
        timeout: 10000,
      });
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${second.path}"]`)
      ).not.toBeVisible({ timeout: 15000 });
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${first.path}"]`)
      ).toBeVisible({ timeout: 15000 });
      await expectManagedProjectsMounted(noWorkspacePage, [first.path]);
      await expect
        .poll(async () => getSettingValue(noWorkspacePage, 'current_workspace_path'), {
          timeout: 10000,
          message: 'archiving a non-compatibility project should preserve the compatibility root',
        })
        .toBe(first.path);

      expect(existsSync(second.path)).toBe(true);
      const archivedRow = await queryWorkspaceByPath(noWorkspacePage, second.path);
      const remainingRow = await queryWorkspaceByPath(noWorkspacePage, first.path);
      expect(archivedRow?.archived_at).toEqual(expect.any(Number));
      expect(remainingRow?.archived_at).toBeNull();
    } finally {
      alternate.cleanup();
    }
  });

  test('project root menus are keyed to the clicked managed project root', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({
      name: 'root-menu-specific-project',
      fixture: 'largeCircular',
    });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);

      await openProjectRootMenu(noWorkspacePage, second.path);

      await expect(
        noWorkspacePage.getByRole('menuitem', { name: /project history/i })
      ).toBeVisible();
      await noWorkspacePage.getByRole('menuitem', { name: /project history/i }).click();
      await expect(noWorkspacePage.getByTestId('project-home')).toBeVisible({ timeout: 10000 });
      await expect(
        noWorkspacePage.getByTestId('project-home').getByRole('heading', { name: second.name })
      ).toBeVisible();
      await expect(
        noWorkspacePage.getByTestId('project-home').getByRole('heading', { name: first.name })
      ).toHaveCount(0);

      await noWorkspacePage.getByTestId('project-home-close').click();
      await expect(noWorkspacePage.getByTestId('project-home')).not.toBeVisible({
        timeout: 10000,
      });

      await openProjectRootMenu(noWorkspacePage, first.path);
      await expect(
        noWorkspacePage.getByRole('menuitem', { name: /project history/i })
      ).toBeVisible();
      await noWorkspacePage.getByRole('menuitem', { name: /project history/i }).click();
      await expect(noWorkspacePage.getByTestId('project-home')).toBeVisible({ timeout: 10000 });
      await expect(
        noWorkspacePage.getByTestId('project-home').getByRole('heading', { name: first.name })
      ).toBeVisible();
      await expect(
        noWorkspacePage.getByTestId('project-home').getByRole('heading', { name: second.name })
      ).toHaveCount(0);
    } finally {
      alternate.cleanup();
    }
  });

  test('project root plus scopes shared entity creation to the clicked managed project root', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({
      name: 'root-create-specific-project',
      fixture: 'largeCircular',
    });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);

      await openFileFromTree(
        noWorkspacePage,
        managedPlasmidPaths(first.path, workspace.gbFile).packageRoot
      );
      await openProjectRootAddPicker(noWorkspacePage, second.path);

      const picker = noWorkspacePage.getByTestId('explorer-add-picker');
      await expect(picker.getByRole('menuitem', { name: 'New text file' })).toHaveCount(0);
      await picker.getByRole('menuitem', { name: 'Strains' }).click();
      const create = noWorkspacePage
        .getByRole('menu', { name: 'Strains actions' })
        .getByRole('menuitem', { name: 'Create' });
      await expect(create).toBeEnabled();
      await create.click();

      await expect(noWorkspacePage.getByRole('dialog', { name: 'Create strain' })).toBeVisible({
        timeout: 5000,
      });
      await expect(noWorkspacePage.getByTestId('strain-save-location-picker')).toContainText(
        second.name
      );
    } finally {
      alternate.cleanup();
    }
  });

  test('Restore: archived workspace is discoverable in the switcher and returns to active', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    await archiveWorkspaceFolder(noWorkspacePage, row.path);

    const archivedRow = await queryWorkspaceByPath(noWorkspacePage, row.path);
    expect(archivedRow?.archived_at).toEqual(expect.any(Number));
    const repoUuid = archivedRow!.repo_uuid;

    const manageProjects = noWorkspacePage.getByRole('button', { name: 'Manage projects' });
    await expect(manageProjects).toBeVisible({ timeout: 15000 });
    await manageProjects.click();
    await expect(noWorkspacePage.getByTestId('project-switcher-popover')).toBeVisible({
      timeout: 10000,
    });

    const archivedSection = noWorkspacePage.getByTestId('project-switcher-archived');
    await expect(archivedSection).toBeVisible({ timeout: 10000 });

    await expect(archivedSection.getByTestId(`project-switcher-row-${repoUuid}`)).toBeVisible({
      timeout: 10000,
    });
    const restoreButton = noWorkspacePage.getByTestId(`project-switcher-restore-${repoUuid}`);
    await expect(restoreButton).toBeVisible({ timeout: 10000 });

    await restoreButton.click();

    await expect(noWorkspacePage.getByTestId('project-switcher-archived')).toContainText(
      'No archived projects',
      { timeout: 10000 }
    );
    await expect(
      noWorkspacePage
        .getByTestId('project-switcher-current')
        .getByTestId(`project-switcher-row-${repoUuid}`)
    ).toBeVisible({
      timeout: 10000,
    });

    await expect
      .poll(async () => (await queryWorkspaceByPath(noWorkspacePage, row.path))?.archived_at, {
        timeout: 10000,
        message: 'restore must clear archived_at in SQLite',
      })
      .toBeNull();

    const restoredRow = await queryWorkspaceByPath(noWorkspacePage, row.path);
    expect(restoredRow?.repo_uuid).toBe(repoUuid);
    expect(existsSync(row.path)).toBe(true);
  });

  test('Move to Trash refuses permanent deletion of saved records, then Restore reopens the same document', async ({
    noWorkspacePage,
    noWorkspaceElectronApp,
    workspace,
  }) => {
    const failures: string[] = [];
    noWorkspacePage.on('pageerror', (error) => failures.push(error.message));
    noWorkspacePage.on('console', (message) => {
      if (message.type() === 'error' && /workspace|project|retention/i.test(message.text())) {
        failures.push(message.text());
      }
    });
    const originalPath = await noWorkspacePage.evaluate(async () => {
      const original = await window.electronAPI.workspace.createEmptyWorkspace({
        name: 'My Project',
        originalDefaultProject: true,
      });
      await (window as unknown as { __test: TestBridge }).__test.mountFolderInPlace!(
        original.rootPath
      );
      return original.rootPath;
    });
    const row = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
    await expectManagedProjectsMounted(noWorkspacePage, [originalPath, row.path]);
    const sequence = managedPlasmidPaths(row.path, workspace.gbFile);
    await openFileFromTree(noWorkspacePage, sequence.packageRoot);
    await noWorkspacePage.evaluate(
      (path) =>
        (window as unknown as { __test: TestBridge }).__test.waitForWorkspaceReconcileIdle!(path),
      row.path
    );
    const documentId = managedPlasmidDocumentId(sequence.packageRoot);
    await expect(noWorkspacePage.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect
      .poll(() =>
        noWorkspacePage.evaluate(
          (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence.length ?? 0,
          documentId
        )
      )
      .toBeGreaterThan(0);
    const savedBytes = readFileSync(sequence.productPath);
    await expect
      .poll(() => queryCatalogSequenceByPath(noWorkspacePage, sequence.packageRoot))
      .toMatchObject({
        status: 'current',
        entity_type: 'sequence',
      });
    const catalogBefore = await queryCatalogSequenceByPath(noWorkspacePage, sequence.packageRoot);
    await requestProjectTrash(noWorkspacePage, noWorkspaceElectronApp, row.path);
    if (process.env.DNAFORGE_E2E_PUBLIC_SOURCE_SHA) {
      expect(await queryWorkspaceByPath(noWorkspacePage, row.path)).toEqual(row);
      expect(await queryCatalogSequenceByPath(noWorkspacePage, sequence.packageRoot)).toEqual(
        catalogBefore
      );
      expect(readFileSync(sequence.productPath)).toEqual(savedBytes);
      expect(managedPlasmidDocumentId(sequence.packageRoot)).toBe(documentId);
      await loadPreviouslyTrashedProject(noWorkspacePage, noWorkspaceElectronApp, row);
    }
    await expect(
      noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${row.path}"]`)
    ).not.toBeVisible({ timeout: 15_000 });
    const trashedRow = await queryWorkspaceByPath(noWorkspacePage, row.path);
    expect(trashedRow).toMatchObject({
      repo_uuid: row.repo_uuid,
      archived_at: null,
      trashed_at: expect.any(Number),
    });
    expect(existsSync(row.path)).toBe(true);
    expect(existsSync(workspace.dir)).toBe(true);

    await noWorkspacePage.getByRole('button', { name: 'Manage projects' }).click();
    const trash = noWorkspacePage.getByTestId('project-switcher-trashed');
    await expect(trash).toBeVisible({ timeout: 10_000 });
    const trashRow = trash.getByTestId(`project-switcher-row-${row.repo_uuid}`);
    await expect(trashRow).toContainText('deletion check in 30 days');
    const retainedState = async () => {
      const retained = await noWorkspacePage.evaluate(async (repoPath) => {
        const api = window.electronAPI;
        const [owner] = await api.db.select<Array<{ id: number }>>(
          'SELECT id FROM workspaces WHERE path = ?',
          [repoPath]
        );
        if (!owner) throw new Error('The project lost its identity.');
        const [catalog, files] = await Promise.all([
          api.db.select('SELECT * FROM catalog_entities WHERE workspace_id = ? ORDER BY id', [
            owner.id,
          ]),
          api.db.select('SELECT * FROM catalog_entity_files WHERE workspace_id = ? ORDER BY id', [
            owner.id,
          ]),
        ]);
        return { ownerId: owner.id, catalog, files };
      }, row.path);
      return {
        ...retained,
        ...(await readLimsWorkspaceRetentionSnapshot(noWorkspaceElectronApp, retained.ownerId)),
      };
    };
    const retainedBefore = await retainedState();
    expect(retainedBefore.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: sequence.packageRoot,
          workspace_id: retainedBefore.ownerId,
          status: 'current',
        }),
      ])
    );
    await noWorkspacePage.getByTestId(`project-switcher-purge-${row.repo_uuid}`).click();
    await acceptInAppConfirm(noWorkspacePage, /Permanently delete/);
    await expect(noWorkspacePage.getByTestId('toast-container')).toContainText(
      /retained records or history.*cannot be permanently deleted/i
    );
    await expect(trashRow).toBeVisible();
    expect(await queryWorkspaceByPath(noWorkspacePage, row.path)).toEqual(trashedRow);
    expect(await retainedState()).toEqual(retainedBefore);
    expect(readFileSync(sequence.productPath)).toEqual(savedBytes);
    await noWorkspacePage.getByTestId(`project-switcher-restore-${row.repo_uuid}`).click();

    await expect(noWorkspacePage.getByTestId('project-switcher-trashed')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(
      noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${row.path}"]`)
    ).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await queryWorkspaceByPath(noWorkspacePage, row.path))?.trashed_at)
      .toBeNull();
    expect(existsSync(row.path)).toBe(true);
    expect(existsSync(workspace.dir)).toBe(true);
    await openFileFromTree(noWorkspacePage, sequence.packageRoot);
    await expect.poll(() => sequenceTabEntityIds(noWorkspacePage)).toContain(documentId);
    await expect(noWorkspacePage.getByTestId('sequence-viewer-container')).toBeVisible();
    expect(managedPlasmidDocumentId(sequence.packageRoot)).toBe(documentId);
    expect(readFileSync(sequence.productPath)).toEqual(savedBytes);
    expect(failures).toEqual([]);
  });

  test('Delete permanently protects the renamed original project and Restore retains its identity', async ({
    noWorkspacePage,
    noWorkspaceElectronApp,
  }) => {
    const failures: string[] = [];
    noWorkspacePage.on('pageerror', (error) => failures.push(error.message));
    noWorkspacePage.on('console', (message) => {
      if (message.type() === 'error' && /workspace|project|retention/i.test(message.text())) {
        failures.push(message.text());
      }
    });
    await noWorkspacePage.waitForFunction(() =>
      Boolean((window as unknown as { __test?: TestBridge }).__test?.mountFolderInPlace)
    );
    const { original, otherPath } = await noWorkspacePage.evaluate(async () => {
      const api = window.electronAPI;
      const created = await api.workspace.createEmptyWorkspace({
        name: 'My Project',
        originalDefaultProject: true,
      });
      await api.workspace.rename({ repoPath: created.rootPath, name: 'Renamed original project' });
      const other = await api.workspace.createEmptyWorkspace({ name: 'My Project' });
      const bridge = (window as unknown as { __test: TestBridge }).__test;
      await bridge.mountFolderInPlace!(created.rootPath);
      await bridge.mountFolderInPlace!(other.rootPath);
      const resolved = await api.workspace.getOriginalDefaultProject();
      if (resolved.status !== 'ready') throw new Error(resolved.message);
      return { original: resolved.project, otherPath: other.rootPath };
    });
    const originalSetting = await getSettingValue(
      noWorkspacePage,
      'original_default_project_identity_v1'
    );
    await expectManagedProjectsMounted(noWorkspacePage, [original.rootPath, otherPath]);
    const active = await queryWorkspaceByPath(noWorkspacePage, original.rootPath);
    expect(active).toMatchObject({
      repo_uuid: original.repoUuid,
      name: 'Renamed original project',
      trashed_at: null,
    });
    if (process.env.DNAFORGE_E2E_PUBLIC_SOURCE_SHA) {
      await loadPreviouslyTrashedProject(noWorkspacePage, noWorkspaceElectronApp, active!);
    } else {
      await requestProjectTrash(noWorkspacePage, noWorkspaceElectronApp, original.rootPath);
    }
    await expect(
      noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${original.rootPath}"]`)
    ).not.toBeVisible({ timeout: 15_000 });
    const before = await queryWorkspaceByPath(noWorkspacePage, original.rootPath);
    expect(before).toMatchObject({
      name: 'Renamed original project',
      repo_uuid: original.repoUuid,
      trashed_at: expect.any(Number),
    });
    await noWorkspacePage.getByRole('button', { name: 'Manage projects' }).click();
    const trashRow = noWorkspacePage
      .getByTestId('project-switcher-trashed')
      .getByTestId(`project-switcher-row-${original.repoUuid}`);
    await expect(trashRow).toBeVisible();
    await noWorkspacePage.getByTestId(`project-switcher-purge-${original.repoUuid}`).click();
    await acceptInAppConfirm(noWorkspacePage, /Permanently delete/);
    await expect(noWorkspacePage.getByTestId('toast-container')).toContainText(
      /original My Project.*cannot be permanently deleted/i
    );
    expect(await queryWorkspaceByPath(noWorkspacePage, original.rootPath)).toEqual(before);
    expect(await getSettingValue(noWorkspacePage, 'original_default_project_identity_v1')).toBe(
      originalSetting
    );
    expect(existsSync(original.rootPath)).toBe(true);
    await expect(trashRow).toBeVisible();
    await noWorkspacePage.getByTestId(`project-switcher-restore-${original.repoUuid}`).click();
    await expect(
      noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${original.rootPath}"]`)
    ).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(() =>
        noWorkspacePage.evaluate(() => window.electronAPI.workspace.getOriginalDefaultProject())
      )
      .toMatchObject({ status: 'ready', project: original });
    expect(await queryWorkspaceByPath(noWorkspacePage, otherPath)).toMatchObject({
      name: 'My Project',
      archived_at: null,
      trashed_at: null,
    });
    expect(failures).toEqual([]);
  });

  test('root-menu archive unmounts only that managed project and preserves its catalog entries', async ({
    noWorkspacePage,
    workspace,
  }) => {
    const alternate = createTestWorkspace({
      name: 'root-menu-archive-catalog',
      fixture: 'largeCircular',
    });
    try {
      const first = await mountManagedWorkspace(noWorkspacePage, workspace.dir);
      const second = await mountManagedWorkspace(noWorkspacePage, alternate.dir);
      await expectManagedProjectsMounted(noWorkspacePage, [first.path, second.path]);

      const archivedSequence = managedPlasmidPaths(second.path, alternate.gbFile);
      await openFileFromTree(noWorkspacePage, archivedSequence.packageRoot);
      await expect
        .poll(
          async () => queryCatalogSequenceByPath(noWorkspacePage, archivedSequence.packageRoot),
          {
            timeout: 20000,
            message: 'imported sequence should be indexed in the workspace catalog before archive',
          }
        )
        .toMatchObject({
          path: archivedSequence.packageRoot,
          status: 'current',
          entity_name: basename(archivedSequence.packageRoot),
          entity_type: 'sequence',
          workspace_archived_at: null,
        });
      const beforeArchiveCatalogRow = await queryCatalogSequenceByPath(
        noWorkspacePage,
        archivedSequence.packageRoot
      );
      expect(beforeArchiveCatalogRow?.object_uuid).toMatch(/^[0-9a-f-]{36}$/);

      await openProjectRootMenu(noWorkspacePage, second.path);
      await noWorkspacePage.getByRole('menuitem', { name: /archive project/i }).click();
      await acceptInAppConfirm(noWorkspacePage, 'Archive');

      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${second.path}"]`)
      ).not.toBeVisible({ timeout: 15000 });
      await expect(
        noWorkspacePage.locator(`button[role="treeitem"][data-entry-path="${first.path}"]`)
      ).toBeVisible({ timeout: 15000 });
      await expectManagedProjectsMounted(noWorkspacePage, [first.path]);

      const archivedWorkspace = await queryWorkspaceByPath(noWorkspacePage, second.path);
      expect(archivedWorkspace?.archived_at).toEqual(expect.any(Number));
      await expect
        .poll(
          async () => queryCatalogSequenceByPath(noWorkspacePage, archivedSequence.packageRoot),
          {
            timeout: 10000,
            message: 'archived project sequence should remain searchable in the catalog',
          }
        )
        .toMatchObject({
          path: archivedSequence.packageRoot,
          status: 'current',
          entity_name: basename(archivedSequence.packageRoot),
          entity_type: 'sequence',
          object_uuid: beforeArchiveCatalogRow?.object_uuid,
          workspace_archived_at: expect.any(Number),
        });

      const remainingSequence = managedPlasmidPaths(first.path, workspace.gbFile);
      await openFileFromTree(noWorkspacePage, remainingSequence.packageRoot);
      const remainingDocumentId = managedPlasmidDocumentId(remainingSequence.packageRoot);
      await expect
        .poll(async () => sequenceTabEntityIds(noWorkspacePage), {
          timeout: 20000,
          message: 'remaining project should still be usable after archiving the other root',
        })
        .toEqual(expect.arrayContaining([remainingDocumentId]));
    } finally {
      alternate.cleanup();
    }
  });
});

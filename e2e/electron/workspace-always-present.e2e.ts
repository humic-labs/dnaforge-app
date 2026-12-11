// @electron-lane linux
import type { AppDevTestWindow } from '../../apps/desktop/src/test/app-dev-bridge';
import type { Page } from '@playwright/test';
import { join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { DEFAULT_PROJECT_DISPLAY_NAME } from '../../apps/desktop/src/shared/first-project';
import { test, expect, openSequenceDocument } from './electron-fixtures';

const RENAMED = 'Lab Notebook';
test.use({ startupMode: 'production-empty' });

let projectDiagnosticFailure:
  | { primaryPresent: true; primary: unknown; secondary: unknown }
  | undefined;

type FolderShape = { path: string; name: string; pinned?: boolean };
type WorkspaceRow = { path: string; name: string; archived_at: number | null };
type TestBridge = { openWorkspaceFolder?: (path: string) => Promise<unknown> };

async function openWorkspaceFolders(page: Page): Promise<FolderShape[]> {
  return page.evaluate(() => {
    const store = (window as unknown as AppDevTestWindow).__workspaceStore;
    return (store?.getState().folders ?? []).filter((f) => !f.pinned);
  });
}

async function dbSelect<T>(page: Page, sql: string, params: unknown[] = []): Promise<T[]> {
  return page.evaluate(
    ({ sql, params }) =>
      (
        window as unknown as {
          electronAPI: { db: { select: <R>(sql: string, params?: unknown[]) => Promise<R[]> } };
        }
      ).electronAPI.db.select<T>(sql, params),
    { sql, params }
  );
}

async function managedRows(page: Page): Promise<WorkspaceRow[]> {
  return dbSelect<WorkspaceRow>(
    page,
    'SELECT path, name, archived_at FROM workspaces WHERE repo_uuid IS NOT NULL ORDER BY created_at'
  );
}

async function openRootContextMenu(page: Page, repoPath: string, item: RegExp): Promise<void> {
  const rootButton = page.locator(`button[role="treeitem"][data-entry-path="${repoPath}"]`);
  await expect(rootButton).toBeVisible({ timeout: 15_000 });
  await rootButton.click({ button: 'right' });
  const menuItem = page.getByRole('menuitem', { name: item });
  await expect(menuItem).toBeVisible({ timeout: 5_000 });
  await menuItem.click();
}

async function waitForFirstProject(page: Page): Promise<FolderShape> {
  await expect
    .poll(
      async () =>
        (await openWorkspaceFolders(page)).some(
          (folder) => folder.name === DEFAULT_PROJECT_DISPLAY_NAME
        ),
      { timeout: 40_000, intervals: [500, 1000, 2000] }
    )
    .toBe(true);
  const first = (await openWorkspaceFolders(page)).find(
    (folder) => folder.name === DEFAULT_PROJECT_DISPLAY_NAME
  );
  if (!first) throw new Error(`"${DEFAULT_PROJECT_DISPLAY_NAME}" never mounted`);
  return first;
}

async function waitForSampleReady(page: Page, repoPath: string): Promise<void> {
  await expect(page.getByTestId('pending-import-row')).toHaveCount(0, { timeout: 40_000 });
  await page.waitForFunction(
    () => typeof window.__test?.waitForWorkspaceReconcileIdle === 'function'
  );
  await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), repoPath);
}

async function openGeneticCodeMetadata(page: Page) {
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();

  const analyticsNotice = page.locator(
    '[data-testid="toast-info"][data-toast-definition="data-privacy"]'
  );
  if (await analyticsNotice.isVisible()) {
    await expect(analyticsNotice).toHaveAttribute('data-toast-dismiss-on', 'surface');
    await analyticsNotice.click({ position: { x: 8, y: 8 } });
  }
  await expect(analyticsNotice).toHaveCount(0);
  const drawer = page.getByTestId('sequence-metadata-drawer');
  if (!(await drawer.isVisible())) await page.getByTestId('toolbar-metadata').click();
  const code = drawer.getByTestId('sequence-metadata-genetic-code');

  if (!(await code.isVisible()))
    await drawer.getByRole('button', { name: 'Edit Genetic code', exact: true }).click();
  await expect(code).toBeVisible();
  return code;
}

test('the first project is created once, is ordinary, and the app never reaches zero', async ({
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  test.setTimeout(240_000);
  const secondSource = mkdtempSync(join(workspace.dir, 'second-project-'));
  writeFileSync(join(secondSource, 'notes.txt'), 'second project\n');

  let app = electronApp;
  const page = await app.firstWindow();

  const first = await waitForFirstProject(page);
  expect(
    await dbSelect<{ value: string }>(page, 'SELECT value FROM settings WHERE key = ?', [
      'default_workspace_path',
    ])
  ).toEqual([]);

  await expect
    .poll(
      async () =>
        (await openWorkspaceFolders(page)).some(
          (folder) =>
            folder.name === 'DNAForge Samples' && existsSync(join(folder.path, 'sequences'))
        ),
      { timeout: 40_000, intervals: [500, 1000, 2000] }
    )
    .toBe(true);
  expect(
    (await managedRows(page)).filter((row) => row.name === DEFAULT_PROJECT_DISPLAY_NAME)
  ).toEqual([{ path: first.path, name: DEFAULT_PROJECT_DISPLAY_NAME, archived_at: null }]);

  await openRootContextMenu(page, first.path, /rename project/i);
  const field = page.getByTestId('confirm-dialog-input');
  await expect(field).toBeVisible({ timeout: 5_000 });
  await expect(field).toHaveValue(DEFAULT_PROJECT_DISPLAY_NAME);
  await field.fill(RENAMED);
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect
    .poll(
      async () =>
        (await openWorkspaceFolders(page)).find((folder) => folder.path === first.path)?.name ??
        null,
      { timeout: 10_000 }
    )
    .toBe(RENAMED);
  expect((await managedRows(page)).find((row) => row.path === first.path)).toEqual({
    path: first.path,
    name: RENAMED,
    archived_at: null,
  });

  const sample = (await openWorkspaceFolders(page)).find((f) => f.name === 'DNAForge Samples');
  if (!sample) throw new Error('sample project never mounted');
  await waitForSampleReady(page, sample.path);
  await openRootContextMenu(page, sample.path, /archive project/i);
  await expect(page.getByTestId('confirm-dialog')).toBeVisible({ timeout: 5_000 });
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect
    .poll(async () => (await openWorkspaceFolders(page)).map((f) => f.path), { timeout: 15_000 })
    .toEqual([first.path]);

  await openRootContextMenu(page, first.path, /archive project/i);
  const toast = page.getByTestId('toast-warning');
  await expect(toast).toBeVisible({ timeout: 5_000 });
  await expect(toast).toContainText(/only project/i);
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  expect((await openWorkspaceFolders(page)).some((f) => f.path === first.path)).toBe(true);

  await page.waitForFunction(
    () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
    null,
    { timeout: 20_000 }
  );
  await page.evaluate(
    (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder?.(src),
    secondSource
  );
  await expect
    .poll(async () => (await openWorkspaceFolders(page)).length, { timeout: 30_000 })
    .toBe(2);
  const second = (await openWorkspaceFolders(page)).find((f) => f.path !== first.path);
  if (!second) throw new Error('second project never mounted');

  await openRootContextMenu(page, first.path, /archive project/i);
  const confirm = page.getByTestId('confirm-dialog');
  await expect(confirm).toBeVisible({ timeout: 5_000 });
  await expect(confirm).toContainText('Archive');
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect
    .poll(async () => (await openWorkspaceFolders(page)).map((f) => f.path), { timeout: 15_000 })
    .toEqual([second.path]);
  expect((await managedRows(page)).find((row) => row.path === first.path)?.archived_at).toEqual(
    expect.any(Number)
  );

  const rowsBeforeRelaunch = await managedRows(page);
  app = await relaunchElectron(undefined, 'app');
  const relaunched = await app.firstWindow();
  await expect
    .poll(async () => (await openWorkspaceFolders(relaunched)).map((f) => f.path), {
      timeout: 40_000,
      intervals: [500, 1000, 2000],
    })
    .toContain(second.path);
  expect((await openWorkspaceFolders(relaunched)).some((f) => f.path === first.path)).toBe(false);
  expect(await managedRows(relaunched)).toEqual(rowsBeforeRelaunch);
});

test('six active projects persist independently of tabs and a restored sequence remains writable', async ({
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  test.setTimeout(240_000);
  const sources = mkdtempSync(join(workspace.dir, 'persistent-project-sources-'));
  const failures: string[] = [];
  let app = electronApp;

  let observerFailure: { value: unknown } | undefined;
  const observe = (page: Page): void => {
    page.on('pageerror', (error) => {
      try {
        failures.push(error.message);
      } catch (value) {
        observerFailure ??= { value };
      }
    });
    page.on('console', (message) => {
      try {
        if (
          /Failed to reconcile workspace on mount|Failed to restore.*project/i.test(message.text())
        ) {
          failures.push(message.text());
        }
      } catch (value) {
        observerFailure ??= { value };
      }
    });
  };
  const openSource = async (page: Page, source: string): Promise<FolderShape> => {
    await page.evaluate(
      (path) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(path),
      source
    );
    const rows = await dbSelect<{ path: string }>(
      page,
      'SELECT path FROM workspaces WHERE origin_path = ?',
      [source]
    );
    expect(rows).toHaveLength(1);
    const folder = (await openWorkspaceFolders(page)).find((root) => root.path === rows[0].path);
    if (!folder) throw new Error(`Imported project is missing: ${source}`);
    return folder;
  };

  try {
    let page = await app.firstWindow();

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 1000)
    );
    observe(page);
    const first = await waitForFirstProject(page);
    await expect
      .poll(
        async () =>
          (await openWorkspaceFolders(page)).some((folder) => folder.name === 'DNAForge Samples'),
        { timeout: 40_000 }
      )
      .toBe(true);
    const sample = (await openWorkspaceFolders(page)).find(
      (folder) => folder.name === 'DNAForge Samples'
    )!;
    await waitForSampleReady(page, sample.path);
    if (observerFailure) throw observerFailure.value;
    expect(failures).toEqual([]);
    await openRootContextMenu(page, sample.path, /archive project/i);
    await page.getByTestId('confirm-dialog-confirm').click();
    await expect
      .poll(async () => (await openWorkspaceFolders(page)).map((folder) => folder.path))
      .toEqual([first.path]);
    await page.waitForFunction(() => Boolean(window.__test?.openWorkspaceFolder));

    const projects = [first];
    for (let index = 0; index < 5; index += 1) {
      const source = join(
        sources,
        `source-${index}`,
        index >= 3 ? 'Same name' : `Project ${index}`
      );
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'notes.txt'), `project ${index}\n`);
      if (index === 0)
        writeFileSync(
          join(source, 'sequence.gb'),
          readFileSync(join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'))
        );
      projects.push(await openSource(page, source));
    }

    const hiddenRoots: string[] = [sample.path];
    for (const action of ['archive', 'trash'] as const) {
      const source = join(sources, action);
      mkdirSync(source);
      writeFileSync(join(source, 'notes.txt'), `${action}\n`);
      const hidden = await openSource(page, source);
      hiddenRoots.push(hidden.path);
      await openRootContextMenu(
        page,
        hidden.path,
        action === 'archive' ? /archive project/i : /trash/i
      );
      await page.getByTestId('confirm-dialog-confirm').click();
      await expect
        .poll(async () =>
          (await openWorkspaceFolders(page)).some((folder) => folder.path === hidden.path)
        )
        .toBe(false);
    }

    const productPath = join(projects[1].path, 'sequence', 'sequence.gb');
    await openSequenceDocument(page, productPath);
    await openGeneticCodeMetadata(page);
    const beforeSave = readFileSync(productPath, 'utf8');
    const rowsBefore = await managedRows(page);
    expect(
      await dbSelect<{ value: string }>(page, 'SELECT value FROM settings WHERE key = ?', [
        'current_workspace_path',
      ])
    ).toEqual([{ value: first.path }]);

    app = await relaunchElectron(undefined, 'app');
    page = await app.firstWindow();
    observe(page);
    const expectedPaths = projects.map((folder) => folder.path).sort();
    await expect
      .poll(async () => (await openWorkspaceFolders(page)).map((folder) => folder.path).sort(), {
        timeout: 40_000,
        message:
          'every active project must survive restart, including projects with no document tabs',
      })
      .toEqual(expectedPaths);
    for (const project of projects) {
      await expect(page.locator(`[data-workspace-root-path="${project.path}"]`)).toBeVisible();
    }
    expect(
      (await openWorkspaceFolders(page)).filter((folder) => folder.name === 'Same name')
    ).toHaveLength(2);
    for (const path of hiddenRoots) expect(expectedPaths).not.toContain(path);
    expect(await managedRows(page)).toEqual(rowsBefore);

    const code = await openGeneticCodeMetadata(page);
    await page.getByTestId('genetic-code-option-3').click();
    await page.getByTestId('sequence-metadata-save').click();
    await openGeneticCodeMetadata(page);
    await expect(code).toHaveAttribute('data-value', '3');
    await expect.poll(() => readFileSync(productPath, 'utf8') !== beforeSave).toBe(true);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    const saved = readFileSync(productPath, 'utf8');

    app = await relaunchElectron(undefined, 'app');
    page = await app.firstWindow();
    observe(page);
    await expect
      .poll(async () => (await openWorkspaceFolders(page)).map((folder) => folder.path).sort(), {
        timeout: 40_000,
      })
      .toEqual(expectedPaths);
    const restoredCode = await openGeneticCodeMetadata(page);
    await expect(restoredCode).toHaveAttribute('data-value', '3');
    expect(readFileSync(productPath, 'utf8')).toBe(saved);
    expect(await managedRows(page)).toEqual(rowsBefore);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    if (observerFailure) throw observerFailure.value;
    expect(failures).toEqual([]);
    await test.info().attach('restored-project-collection', {
      body: JSON.stringify({
        projects: await openWorkspaceFolders(page),
        geneticCode: await restoredCode.getAttribute('data-value'),
        failures,
      }),
      contentType: 'application/json',
    });
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed()) {
        await test.info().attach('project-startup-failure', {
          body: JSON.stringify({
            folders: await openWorkspaceFolders(page),
            rows: await managedRows(page),
            compatibility: await dbSelect(page, 'SELECT value FROM settings WHERE key = ?', [
              'current_workspace_path',
            ]),
            pending: await page.evaluate(() => window.__workspaceStore.getState().pendingImports),
            toasts: await page.locator('[data-testid^="toast-"]').allTextContents(),
            failures,
          }),
          contentType: 'application/json',
        });
      }
    } catch (secondary) {
      if (!projectDiagnosticFailure)
        projectDiagnosticFailure = { primaryPresent: true, primary: error, secondary };
    }
    throw error;
  }
});

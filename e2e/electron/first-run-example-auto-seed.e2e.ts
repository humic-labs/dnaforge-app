// @electron-lane linux
import { test as base, expect } from './electron-fixtures';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

type SampleStartup = {
  app: ElectronApplication | null;
  page: Page;
  userData: string;
  exampleRoot: string;
};

const test = base.extend<{ sampleStartup: SampleStartup }>({
  sampleStartup: [
    async ({ electronApp, userDataProfile }, use) => {
      const userData = userDataProfile.path;
      const app = electronApp;
      const page = await app.firstWindow();
      const readManagedRoots = (): Promise<string[]> =>
        page.evaluate(() => {
          const s = (
            window as unknown as {
              __workspaceStore?: { getState: () => { folders: { path: string }[] } };
            }
          ).__workspaceStore;
          return (s?.getState().folders.map((f) => f.path) ?? []).filter((p) =>
            p.includes('managed-workspaces')
          );
        });

      let exampleRoot = '';
      await expect
        .poll(
          async () => {
            const roots = await readManagedRoots();
            exampleRoot = roots.find((p) => existsSync(join(p, 'sequences'))) ?? '';
            return exampleRoot;
          },
          { timeout: 40_000, intervals: [500, 1000, 2000] }
        )
        .not.toBe('');

      await expect(page.getByTestId('pending-import-row')).toHaveCount(0, { timeout: 40_000 });
      await page.waitForFunction(
        () => typeof window.__test?.waitForWorkspaceReconcileIdle === 'function'
      );
      await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), exampleRoot);
      await use({ app, page, userData, exampleRoot });
    },
    { timeout: 120_000 },
  ],
});

test.use({ startupMode: 'production-first-run' });

test('first launch mounts one sample project and consolidates superseded copies on restart', async ({
  sampleStartup,
  relaunchElectron,
}) => {
  const { exampleRoot } = sampleStartup;
  let { app, page } = sampleStartup;
  if (!app) throw new Error('First-run Samples fixture did not launch');

  expect(
    await page.evaluate(() => localStorage.getItem('dnaforge:first_product_action_completed'))
  ).toBeNull();

  expect(existsSync(join(exampleRoot, '.git')), `${exampleRoot} should be a git repo`).toBe(true);
  expect(existsSync(join(exampleRoot, 'sequences')), 'sequences/ present').toBe(true);
  expect(existsSync(join(exampleRoot, 'notebooks')), 'notebooks/ present').toBe(true);
  expect(existsSync(join(exampleRoot, 'designs')), 'designs/ present').toBe(true);
  expect(
    existsSync(join(exampleRoot, 'sequences/genomes/scerevisiae-s288c')),
    'S288C genome assembly present (bacterial+fungal genome requirement)'
  ).toBe(true);

  const duplicateUuid = '00000000-0000-4000-8000-000000000224';
  const duplicateRoot = join(dirname(dirname(exampleRoot)), duplicateUuid, 'repo');
  mkdirSync(duplicateRoot, { recursive: true });
  const duplicateOrigin = await app.evaluate(
    async ({ app: electronApp }, { currentRoot, oldRoot, oldUuid }) => {
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
      const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
      const Database = createRequire(join(electronApp.getAppPath(), 'package.json'))(
        'better-sqlite3'
      ) as typeof import('better-sqlite3');
      const db = new Database(join(electronApp.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.pragma('foreign_keys = ON');
        const current = db
          .prepare('SELECT origin_path, last_opened_at FROM workspaces WHERE path = ?')
          .all(currentRoot) as Array<{ origin_path: string; last_opened_at: number }>;
        if (!current[0]) throw new Error('Current sample project row is missing');
        const oldOrigin = current[0].origin_path.replace(/\/v\d+\//, '/v2/');
        if (oldOrigin === current[0].origin_path) {
          throw new Error(`Sample origin is not versioned: ${current[0].origin_path}`);
        }
        db.prepare(
          `INSERT INTO workspaces
             (name, path, created_at, last_opened_at, repo_uuid, origin_path)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(
          'DNAForge Samples',
          oldRoot,
          Math.floor((Date.now() - 60_000) / 1000),
          Math.floor((Date.now() - 60_000) / 1000),
          oldUuid,
          oldOrigin
        );
        db.prepare(
          `UPDATE workspaces
           SET name = ?
           WHERE origin_path IS NULL AND repo_uuid IS NOT NULL`
        ).run('My Workspace');
        db.prepare(
          `INSERT INTO settings (key, value, updated_at)
           SELECT 'default_workspace_path', path, ? FROM workspaces
           WHERE origin_path IS NULL AND repo_uuid IS NOT NULL`
        ).run(Date.now());
        db.pragma('user_version = 36');
        return oldOrigin;
      } finally {
        db.close();
      }
    },
    { currentRoot: exampleRoot, oldRoot: duplicateRoot, oldUuid: duplicateUuid }
  );
  writeFileSync(
    join(duplicateRoot, '.dnaforge-workspace.json'),
    `${JSON.stringify(
      {
        schema: 1,
        workspaceUuid: duplicateUuid,
        originPath: duplicateOrigin,
        importedAt: Date.now() - 60_000,
      },
      null,
      2
    )}\n`
  );
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=DNAForge E2E',
        '-c',
        'user.email=e2e@dnaforge.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: duplicateRoot, stdio: 'pipe' }
    );
  git('init', '-q');
  git('add', '.dnaforge-workspace.json');
  git('commit', '-q', '-m', 'Superseded DNAForge Samples');

  app = await relaunchElectron(undefined, 'app');
  sampleStartup.app = app;
  page = await app.firstWindow();

  expect(
    await page.evaluate(() => localStorage.getItem('dnaforge:first_product_action_completed'))
  ).toBeNull();

  type SampleRow = {
    path: string;
    repo_uuid: string;
    origin_path: string;
    archived_at: number | null;
    last_opened_at: number | null;
  };
  const readSampleRows = (): Promise<SampleRow[]> =>
    page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: {
            db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
          };
        }
      ).electronAPI;
      return api.db.select<SampleRow[]>(
        `SELECT path, repo_uuid, origin_path, archived_at, last_opened_at
           FROM workspaces
           WHERE origin_path LIKE '%/Sample Workspaces/standard-samples/%'
           ORDER BY origin_path`
      );
    });

  await expect
    .poll(
      async () => {
        const rows = await readSampleRows();
        return {
          total: rows.length,
          active: rows.filter((row) => row.archived_at == null).length,
          archivedOld: rows.some(
            (row) => row.repo_uuid === duplicateUuid && row.archived_at != null
          ),
        };
      },
      { timeout: 40_000, intervals: [500, 1000, 2000] }
    )
    .toEqual({ total: 2, active: 1, archivedOld: true });

  const rows = await readSampleRows();
  const activeRow = rows.find((row) => row.archived_at == null);
  const archivedOldRow = rows.find((row) => row.repo_uuid === duplicateUuid);
  expect(activeRow?.path).toBe(exampleRoot);
  expect(activeRow?.last_opened_at).toBeGreaterThan(1_000_000_000_000);
  expect(archivedOldRow?.last_opened_at).toBeGreaterThan(1_000_000_000_000);
  const mountedSamplePaths = await page.evaluate(
    (samplePaths) => {
      const store = (
        window as unknown as {
          __workspaceStore?: { getState: () => { folders: Array<{ path: string }> } };
        }
      ).__workspaceStore;
      return (store?.getState().folders ?? [])
        .map((folder) => folder.path)
        .filter((path) => samplePaths.includes(path));
    },
    rows.map((row) => row.path)
  );
  expect(mountedSamplePaths).toEqual([exampleRoot]);
  expect(existsSync(duplicateRoot), 'superseded copy is archived, never deleted').toBe(true);

  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const api = (
            window as unknown as {
              electronAPI: {
                db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
              };
            }
          ).electronAPI;
          const rows = await api.db.select<Array<{ name: string }>>(
            `SELECT name FROM workspaces
               WHERE origin_path IS NULL AND repo_uuid IS NOT NULL`
          );
          return rows.map((row) => row.name);
        }),
      { timeout: 15_000 }
    )
    .toContain('My Project');

  const filesSidebar = page.getByTestId('files-sidebar');
  if ((await filesSidebar.getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  const visibleRoots = page.locator('[data-workspace-root-path]');
  await expect(filesSidebar.getByText('Projects', { exact: true })).toBeVisible();
  await expect(visibleRoots.filter({ hasText: 'My Project' })).toHaveCount(1);
  await expect(visibleRoots.filter({ hasText: 'DNAForge Samples' })).toHaveCount(1);

  await expect(page.getByTestId('pending-import-row')).toHaveCount(0, { timeout: 40_000 });
  await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), exampleRoot);

  const sampleRoot = visibleRoots.filter({ hasText: 'DNAForge Samples' });
  const sampleRootButton = sampleRoot.getByRole('treeitem').first();
  if ((await sampleRootButton.getAttribute('aria-expanded')) !== 'true') {
    await sampleRootButton.click();
  }
  for (const directory of ['sequences', 'plasmids']) {
    const row = sampleRoot.locator(`[data-entry-name="${directory}"]`).first();
    await expect(row).toBeVisible();
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  }

  const openBundledPlasmid = async (packageName: string, length: string) => {
    const packageRow = sampleRoot.locator(`[data-entry-name="${packageName}"]`).first();
    await expect(packageRow).toBeVisible();
    await packageRow.dblclick();
    await expect(page.getByRole('tab', { name: new RegExp(`^${packageName}\\b`) })).toBeVisible();
    await expect(page.getByText(length, { exact: true })).toBeVisible();
  };

  await openBundledPlasmid('pUC19', '2,686 bp');
  await openBundledPlasmid('pBR322', '4,361 bp');
  for (const view of [/^Sequence$/, /^Map$/, /^Side by side,/, /^Top and bottom,/]) {
    const button = page.getByRole('button', { name: view }).first();
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
});

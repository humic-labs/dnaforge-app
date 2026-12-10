// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { join } from 'path';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
} from 'fs';
import { homedir } from 'os';
import { execFileSync } from 'node:child_process';
import { resolveEmbeddedGitDir, resolveGitBinary } from 'dugite';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import {
  closeAndVerifyExited,
  launchFixtureElectron,
  fileTreeItemByName,
} from './electron-fixtures';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';

const TEST_API_PORT = '8099';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const PUC19 = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
  'utf8'
);

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

async function launchElectron(userDataDir: string): Promise<ElectronApplication> {
  const app = await launchFixtureElectron(userDataDir, {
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
  return app;
}

type TestBridge = { openWorkspaceFolder?: (path: string) => Promise<unknown> };

async function bootAndEnableManagedMount(
  app: ElectronApplication,
  sourceDir: string,
  reconciliationFailures: string[]
): Promise<import('@playwright/test').Page> {
  const page = await app.firstWindow();
  page.on('console', (message) => {
    const text = message.text();
    if (
      text.includes('[App] Failed to reconcile workspace on mount') ||
      text.includes('[App] Failed to open workspace source')
    ) {
      reconciliationFailures.push(text);
      console.error(`[managed-workspace reconcile failure] ${text}`);
    }
  });
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
    null,
    { timeout: 20_000 }
  );
  await page.evaluate(
    (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
    sourceDir
  );
  return page;
}

test('@tripwire managed workspace: mount imports a private git copy, indexes HEAD, opens a sequence, and survives restart', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-ws-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  let firstUuid = '';
  const reconciliationFailures: string[] = [];
  try {
    app = await launchElectron(userDataDir);
    let page = await bootAndEnableManagedMount(app, sourceDir, reconciliationFailures);
    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');

    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
        message: 'managed repo was not created on mount',
      })
      .toBeGreaterThan(0);
    firstUuid = readdirSync(managedRoot)[0];
    const repoPath = join(managedRoot, firstUuid, 'repo');

    const packageRoot = join(repoPath, 'pUC19');
    const managedGb = join(packageRoot, 'pUC19.gb');
    expect(existsSync(join(repoPath, '.git'))).toBe(true);
    expect(existsSync(join(repoPath, '.dnaforge-workspace.json'))).toBe(true);
    expect(existsSync(managedGb)).toBe(true);
    expect(existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);
    expect(existsSync(join(sourceDir, '.git'))).toBe(false);
    expect(existsSync(join(sourceDir, '.dnaforge-workspace.json'))).toBe(false);

    const readRow = () =>
      page.evaluate(
        (p) =>
          (
            window as unknown as {
              electronAPI: {
                db: {
                  select: (
                    sql: string,
                    params: unknown[]
                  ) => Promise<
                    Array<{
                      entity_id: string;
                      name: string;
                      file_kind: string;
                      object_uuid: string | null;
                      status: string;
                    }>
                  >;
                };
              };
            }
          ).electronAPI.db.select(
            `SELECT f.entity_id, e.name, f.file_kind, f.object_uuid, f.status
             FROM catalog_entity_files f
             JOIN catalog_entities e ON e.id = f.entity_id
             WHERE f.path = ?`,
            [p]
          ),
        packageRoot
      );
    await expect
      .poll(async () => (await readRow())[0]?.file_kind ?? null, {
        timeout: 20_000,
        message: 'managed sequence package was not projected into the catalog',
      })
      .toBe('waypoint-sequence');
    const row = (await readRow())[0];
    expect(row.name).toBe('pUC19');
    expect(row.object_uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.status).toBe('current');
    const payloadRows = await page.evaluate(
      (p) =>
        (
          window as unknown as {
            electronAPI: {
              db: { select: (sql: string, params: unknown[]) => Promise<Array<{ id: string }>> };
            };
          }
        ).electronAPI.db.select('SELECT id FROM catalog_entity_files WHERE path = ?', [p]),
      managedGb
    );
    expect(payloadRows).toEqual([]);
    expect(reconciliationFailures).toEqual([]);

    const projectTree = page.locator(`[data-workspace-root-path="${repoPath}"]`);
    if (!(await projectTree.isVisible())) await page.getByTestId('files-button').click();
    await expect(projectTree).toBeVisible();
    const projectHeader = projectTree.getByRole('treeitem').first();
    if ((await projectHeader.getAttribute('aria-expanded')) !== 'true') await projectHeader.click();
    const sequenceRow = projectTree.locator(
      '[data-testid="file-tree-item"][data-entry-name="pUC19"]'
    );
    await expect(sequenceRow).toHaveCount(1);
    await sequenceRow.dblclick();
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="sequence-wrap-mode"]');
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 5_000 });
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
        minNonBackground: 500,
      },
      { timeout: 15_000 }
    );

    const previousApp = app;
    app = null;
    await closeAndVerifyExited(previousApp);

    app = await launchElectron(userDataDir);
    page = await bootAndEnableManagedMount(app, sourceDir, reconciliationFailures);
    // A fixed wait gives a duplicate import time to appear; polling for one entry would pass at once.
    await page.waitForTimeout(2_000);
    const uuidsAfterRestart = readdirSync(join(realUserData, 'managed-workspaces')).sort();
    expect(uuidsAfterRestart).toEqual([firstUuid]);
    expect(reconciliationFailures).toEqual([]);
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('managed workspace: a loose structure file becomes a molecular view package', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-pdb-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-pdb-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
  const coordinates = readFileSync(
    join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
    'utf8'
  );
  writeFileSync(join(sourceDir, '1FS0.pdb'), coordinates);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  const reconciliationFailures: string[] = [];
  try {
    app = await launchElectron(userDataDir);
    await bootAndEnableManagedMount(app, sourceDir, reconciliationFailures);
    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');
    const viewPath = join(repoPath, '1FS0.dnaforge-molecular.json');

    await expect.poll(() => existsSync(viewPath), { timeout: 30_000 }).toBe(true);
    await expect
      .poll(() => existsSync(join(repoPath, '1FS0.pdb')), { timeout: 30_000 })
      .toBe(false);
    expect(existsSync(join(sourceDir, '1FS0.pdb'))).toBe(true);
    const view = JSON.parse(readFileSync(viewPath, 'utf8'));
    expect(view).toMatchObject({
      schema: expect.stringMatching(/^dnaforge\.molecular-document\.v\d+$/),
      name: '1FS0',
    });
    expect(Object.values(view.coordinateAssets)).toEqual([coordinates]);
    expect(reconciliationFailures).toEqual([]);
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('managed workspace: a binary CIF file becomes a molecular view with its exact bytes', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-bcif-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-bcif-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
  const bytes = readFileSync(
    join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.bcif')
  );
  writeFileSync(join(sourceDir, '1FS0.bcif'), bytes);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  const reconciliationFailures: string[] = [];
  try {
    app = await launchElectron(userDataDir);
    const page = await bootAndEnableManagedMount(app, sourceDir, reconciliationFailures);
    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');
    const viewName = '1FS0.dnaforge-molecular.json';
    const viewPath = join(repoPath, viewName);

    await expect.poll(() => existsSync(viewPath), { timeout: 30_000 }).toBe(true);
    await expect
      .poll(() => existsSync(join(repoPath, '1FS0.bcif')), { timeout: 30_000 })
      .toBe(false);
    const view = JSON.parse(readFileSync(viewPath, 'utf8'));
    const current = view.history.find(
      (entry: { referenceId: string }) => entry.referenceId === view.currentReferenceId
    );
    expect(current.snapshot.coordinates.format).toBe('bcif');
    expect(
      Buffer.from(view.coordinateAssets[current.snapshot.coordinates.sha256], 'base64')
    ).toEqual(bytes);
    await expect(fileTreeItemByName(page, viewName).first()).toBeVisible({ timeout: 30_000 });
    await fileTreeItemByName(page, viewName).first().dblclick();
    await expect(
      page.getByTestId(/^tab-content-container-(?:structure-view|molecular-document):/).first()
    ).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.molstar-viewer-container canvas:visible').first()).toBeVisible({
      timeout: 60_000,
    });
    await expectScientificMolstarDraw(page);
    await expect(page.getByTestId('structure-file-error')).toHaveCount(0);
    expect(existsSync(join(sourceDir, '1FS0.bcif'))).toBe(true);
    expect(reconciliationFailures).toEqual([]);
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('managed workspace: an old compute result folder stays indexed in place and its structure opens', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-compute-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'managed-compute-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
  const jobDir = join(sourceDir, 'compute', 'boltz', 'r1');
  mkdirSync(jobDir, { recursive: true });
  const coordinates = readFileSync(
    join(__dirname, '../../test-fixtures/structure-complexes/alphafold/AF-P0AD86-F1-model_v6.cif'),
    'utf8'
  );
  const scores = '{"confidence_score":0.91}';
  const record = JSON.stringify({
    schemaVersion: 1,
    provider: 'boltz',
    tool: 'boltz-2',
    remoteId: 'r1',
    label: 'M744 · Boltz-2 · 1a2b3c4d',
    testMode: false,
  });
  writeFileSync(join(jobDir, 'r1_model_0.cif'), coordinates);
  writeFileSync(join(jobDir, 'scores.json'), scores);
  writeFileSync(join(jobDir, 'compute-job.json'), record);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  const reconciliationFailures: string[] = [];
  try {
    app = await launchElectron(userDataDir);
    const page = await bootAndEnableManagedMount(app, sourceDir, reconciliationFailures);
    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');
    const modelPath = 'compute/boltz/r1/r1_model_0.cif';
    const git = resolveGitBinary(resolveEmbeddedGitDir());
    const committed = (path: string) => {
      try {
        return execFileSync(git, ['show', `HEAD:${path}`], { cwd: repoPath, encoding: 'utf8' });
      } catch {
        return '';
      }
    };

    await expect.poll(() => committed(modelPath), { timeout: 30_000 }).toBe(coordinates);
    expect(committed('compute/boltz/r1/scores.json')).toBe(scores);
    expect(committed('compute/boltz/r1/compute-job.json')).toBe(record);
    expect(readFileSync(join(repoPath, modelPath), 'utf8')).toBe(coordinates);
    await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), repoPath);
    expect(existsSync(join(repoPath, 'M744 prediction.dnaforge-molecular.json'))).toBe(false);
    expect(readFileSync(join(repoPath, modelPath), 'utf8')).toBe(coordinates);
    await expect(fileTreeItemByName(page, 'compute').first()).toBeVisible({ timeout: 30_000 });
    for (const name of ['compute', 'boltz', 'r1']) {
      const folder = fileTreeItemByName(page, name).first();
      await expect(folder).toBeVisible({ timeout: 30_000 });
      if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
      await expect(folder).toHaveAttribute('aria-expanded', 'true');
    }
    await fileTreeItemByName(page, 'r1_model_0.cif').first().dblclick();
    await expect(
      page.getByTestId(/^tab-content-container-(?:structure-view|molecular-document):/).first()
    ).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.molstar-viewer-container canvas:visible').first()).toBeVisible({
      timeout: 60_000,
    });
    await expectScientificMolstarDraw(page);
    await expect(page.getByTestId('structure-file-error')).toHaveCount(0);
    expect(readFileSync(join(sourceDir, 'compute', 'boltz', 'r1', 'r1_model_0.cif'), 'utf8')).toBe(
      coordinates
    );
    expect(readFileSync(join(repoPath, modelPath), 'utf8')).toBe(coordinates);
    expect(reconciliationFailures).toEqual([]);
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('managed workspace: imports and retains a real long Unicode notebook path without a renderer error', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'long-notebook-ws-'));
  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'long-notebook-source-'));
  const folder = [
    ...Array(3).fill('qualification-parent-with-retained-original-names'),
    'notebooks',
    '01 — Programme charter — burden-aware three-input logic in E. coli',
  ].join('/');
  const relativePath = `${folder}/Programme charter — burden-aware three-input logic in E. coli.md`;
  expect(relativePath.length).toBeGreaterThan(260);
  const contents = '# Retained notebook\nExact authored bytes.\n';
  mkdirSync(join(sourceDir, folder), { recursive: true });
  writeFileSync(join(sourceDir, relativePath), contents);
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
  let app: ElectronApplication | null = null;
  let realUserData = '';
  const failures: string[] = [];
  try {
    app = await launchElectron(userDataDir);
    const page = await bootAndEnableManagedMount(app, sourceDir, failures);
    realUserData = await app.evaluate(({ app }) => app.getPath('userData'));
    const managedRoot = join(realUserData, 'managed-workspaces');
    let repo = '';
    await expect
      .poll(
        () => {
          if (!existsSync(managedRoot)) return '';
          const ready = readdirSync(managedRoot).find(
            (name) =>
              /^[a-f0-9-]{36}$/u.test(name) &&
              existsSync(join(managedRoot, name, 'repo', '.git', 'HEAD'))
          );
          repo = ready ? join(managedRoot, ready, 'repo') : '';
          return repo;
        },
        { timeout: 20_000 }
      )
      .not.toBe('');
    expect(join(repo, relativePath).length).toBeGreaterThan(260);
    await expect.poll(() => existsSync(join(repo, '.git', 'HEAD')), { timeout: 20_000 }).toBe(true);
    const git = resolveGitBinary(resolveEmbeddedGitDir());
    await expect
      .poll(
        () => {
          try {
            return execFileSync(git, ['show', `HEAD:${relativePath}`], {
              cwd: repo,
              encoding: 'utf8',
            });
          } catch {
            return '';
          }
        },
        { timeout: 20_000 }
      )
      .toBe(contents);
    expect(readFileSync(join(repo, relativePath), 'utf8')).toBe(contents);
    expect(readFileSync(join(sourceDir, relativePath), 'utf8')).toBe(contents);
    expect(existsSync(join(sourceDir, '.git'))).toBe(false);
    expect(failures).toEqual([]);
    await expect(page.getByTestId('files-button')).toBeVisible();
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

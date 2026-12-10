// @electron-lane linux
import { ELECTRON_MAIN } from './helpers/electron-application-paths';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { buildSyntheticNativeExportZip } from '../../apps/desktop/src/main/benchling-migration/__fixtures__/native-export-zip-fixture';
import { MIGRATION_LOCAL_IGNORE_BLOCK } from '../../apps/desktop/src/main/benchling-migration/migration-local-ignore';
import {
  nativeWorkspaceEntityPhysicalRoot,
  nativeWorkspaceEntityPrimaryFile,
  type NativeWorkspaceManifest,
  type NativeWorkspaceManifestAnyEntity,
} from '../../apps/desktop/src/shared/native-workspace-manifest';
import { stripWorkspaceScope } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const FOLDER_NAME = 'ZIP Only Lab Notebook';
const ENTRY_TITLE = 'ZIP only entry';
const NEEDS_SEQUENCE_ID = 'seq_NEEDS001';

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

async function launchOffline(userDataDir: string): Promise<ElectronApplication> {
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

async function readyPage(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
  return page;
}

function buildExportZip(downloadDirectory: string): string {
  const sourcePath = join(downloadDirectory, `${FOLDER_NAME}.zip`);
  const fixture = buildSyntheticNativeExportZip([
    {
      path: `${FOLDER_NAME}/ZIP only entry (etr_ZIPONLY1).html`,
      bytes: [
        '<html><body>',
        `<h1>${ENTRY_TITLE}</h1>`,
        '<p>Transformation worked at <mark>37 degrees</mark>.</p>',
        '<p><a href="https://benchling.com/example/f/lib_OTHER-folder/prt_OTHER-protocol">External protocol</a></p>',
        '<ul><li>First step<ul><li>Nested step</li></ul></li></ul>',
        '</body></html>',
      ].join('\n'),
    },
    {
      path: `${FOLDER_NAME}/Cross references (etr_ZIPONLY2).html`,
      bytes: '<html><body><h1>Cross references</h1><p>Local bytes only.</p></body></html>',
    },
    {
      path: `${FOLDER_NAME}/Direct DNA (seq_ZIPDNA).gb`,
      bytes:
        'LOCUS       seq_ZIPDNA        8 bp    DNA     linear\nDEFINITION  Direct DNA.\nORIGIN\n        1 acgtacgt\n//\n',
    },
    {
      path: `${FOLDER_NAME}/Direct RNA (seq_ZIPRNA).gb`,
      bytes:
        'LOCUS       seq_ZIPRNA        8 bp    RNA     linear\nDEFINITION  Direct RNA.\nORIGIN\n        1 acguacgu\n//\n',
    },
    {
      path: `${FOLDER_NAME}/Direct Protein (prtn_ZIPPROTEIN).fasta`,
      bytes: '>prtn_ZIPPROTEIN Direct Protein\nMKWVTF\n',
    },
    {
      path: `${FOLDER_NAME}/Awaiting sequence (${NEEDS_SEQUENCE_ID}).gb`,
      bytes: [
        `LOCUS       ${NEEDS_SEQUENCE_ID}        0 bp    DNA     linear`,
        'DEFINITION  Sequence data is unavailable.',
        'ORIGIN',
        '//',
        '',
      ].join('\n'),
    },
  ]);
  writeFileSync(sourcePath, fixture.bytes);
  return sourcePath;
}

function managedWorkspacePath(userDataDir: string): string {
  const managedRoot = join(userDataDir, 'managed-workspaces');
  const workspaceIds = readdirSync(managedRoot);
  expect(workspaceIds).toHaveLength(1);
  return join(managedRoot, workspaceIds[0], 'repo');
}

function readNativeCatalog(workspacePath: string): NativeWorkspaceManifest {
  return JSON.parse(
    readFileSync(join(workspacePath, '.forge', 'catalog.json'), 'utf8')
  ) as NativeWorkspaceManifest;
}

function requiredEntityPhysicalRoot(entity: NativeWorkspaceManifestAnyEntity): string {
  const path = nativeWorkspaceEntityPhysicalRoot(entity);
  if (!path) throw new Error(`Native entity ${entity.id} has no physical workspace path.`);
  return path;
}

function requiredEntityPrimaryFile(entity: NativeWorkspaceManifestAnyEntity): string {
  const path = nativeWorkspaceEntityPrimaryFile(entity);
  if (!path) throw new Error(`Native entity ${entity.id} has no primary workspace file.`);
  return path;
}

function sqliteText(databasePath: string, sql: string): string {
  return execFileSync('sqlite3', [databasePath, sql], { encoding: 'utf8' }).trim();
}

function workspaceText(workspacePath: string): string {
  const contents: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.(?:json|md|html?|txt|gb|fasta)$/iu.test(path)) {
        contents.push(readFileSync(path, 'utf8'));
      }
    }
  };
  visit(workspacePath);
  return contents.join('\n');
}

async function activeCanvasTab(page: Page): Promise<{
  type: string;
  entityId: string;
  label: string;
} | null> {
  return page.evaluate(() => {
    const store = (
      window as unknown as {
        __canvasStore: {
          getState(): {
            focusedPanelId: string | null;
            panels: Record<
              string,
              {
                activeTabId: string;
                tabs: Array<{ id: string; type: string; entityId: string; label: string }>;
              }
            >;
          };
        };
      }
    ).__canvasStore.getState();
    const panel = store.focusedPanelId ? store.panels[store.focusedPanelId] : null;
    const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
    return tab ? { type: tab.type, entityId: tab.entityId, label: tab.label } : null;
  });
}

async function openNativeEntity(input: {
  page: Page;
  workspacePath: string;
  entity: NativeWorkspaceManifestAnyEntity;
  expectedType: string;
}): Promise<void> {
  await input.page.evaluate(
    ({ workspaceRoot, targetRawId, label }) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:open-entity', {
          detail: {
            entityType: 'native-catalog',
            entityId: targetRawId,
            label,
            owningRoot: workspaceRoot,
          },
        })
      );
    },
    {
      workspaceRoot: input.workspacePath,
      targetRawId: stripWorkspaceScope(input.entity.id),
      label: input.entity.name,
    }
  );
  await expect
    .poll(() => activeCanvasTab(input.page), { timeout: 30_000 })
    .toMatchObject({ type: input.expectedType, label: input.entity.name })
    .catch(async (error: unknown) => {
      const toasts = await input.page
        .locator('[data-testid="toast-stack-item"]')
        .allTextContents()
        .catch((reason: unknown) => [`toasts unavailable: ${String(reason)}`]);
      throw new Error(
        `${input.entity.name} did not open from its native catalog reference. Visible toasts: ${JSON.stringify(toasts)}`,
        { cause: error }
      );
    });
}

test('ZIP-only migration unlocks into native objects that survive without migration runtime data', async () => {
  test.setTimeout(300_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'zip-only-'));
  const downloadDirectory = mkdtempSync(join(TEST_USERDATA_ROOT, 'zip-only-download-'));
  const sourcePath = buildExportZip(downloadDirectory);
  let app: ElectronApplication | null = null;

  try {
    app = await launchOffline(userDataDir);
    const runningApp = app;
    const page = await readyPage(runningApp);
    await runningApp.evaluate(({ shell }) => {
      const state = globalThis as unknown as { dnaforgeOpenedBenchlingUrls: string[] };
      state.dnaforgeOpenedBenchlingUrls = [];
      (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = async (
        url
      ) => {
        state.dnaforgeOpenedBenchlingUrls.push(url);
      };
    });
    await installOpenDialogQueue(runningApp, [[sourcePath]]);

    await page.getByTestId('home-migrate-benchling').click();
    await expect(page.getByTestId('benchling-migration-local-export-intake')).toBeVisible();
    await expect(page.getByText('Drop your Benchling export here')).toBeVisible();
    await expect(page.getByTestId('benchling-migration-file-url')).toHaveCount(0);
    await expect(page.getByTestId('benchling-migration-folder-url')).toHaveCount(0);
    await page.getByTestId('benchling-migration-choose-export').click();

    const destination = page.getByTestId('benchling-import-destination-step');
    await expect(destination).toBeVisible({ timeout: 30_000 });
    await expect(destination).toContainText(`6 entities found in ${FOLDER_NAME}.zip`);
    await destination.getByTestId('benchling-import-confirm-destination').click();
    await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible({
      timeout: 120_000,
    });
    await expect(page.getByTestId('benchling-migration-import-complete')).toContainText(
      '6 entities in this export were checked.'
    );
    await expect(page.getByTestId('import-receipt-added')).toContainText('6');
    await expect(page.getByTestId('benchling-migration-incomplete-dna')).toContainText('1');
    await expect(page.getByRole('button', { name: 'Import linked items' })).toHaveCount(0);
    await expect(page.getByTestId('benchling-migration-linked-item-recovery')).toHaveCount(0);
    await expect(page.getByTestId('benchling-migration-open-workspace')).toBeEnabled();
    await expect
      .poll(() =>
        runningApp.evaluate(() => {
          const state = globalThis as unknown as { dnaforgeOpenedBenchlingUrls: string[] };
          return state.dnaforgeOpenedBenchlingUrls;
        })
      )
      .toEqual([]);

    const workspacePath = managedWorkspacePath(userDataDir);
    const migrationDatabase = join(workspacePath, '.dnaforge', 'migration', 'migration.sqlite');
    const catalog = readNativeCatalog(workspacePath);
    const nativeEntities = catalog.entities.filter((entity) => entity.type !== 'folder');
    expect(nativeEntities).toHaveLength(6);
    expect(nativeEntities.filter((entity) => entity.type === 'notebook')).toHaveLength(2);
    expect(nativeEntities.filter((entity) => entity.type === 'sequence')).toHaveLength(3);
    expect(nativeEntities.filter((entity) => entity.type === 'protein')).toHaveLength(1);
    expect(nativeEntities.every((entity) => !entity.id.startsWith('benchling-'))).toBe(true);

    const unresolvedSequence = nativeEntities.find((entity) =>
      entity.sourceIdentities?.some(
        (identity) =>
          identity.provider === 'benchling' && identity.stableObjectId === NEEDS_SEQUENCE_ID
      )
    );
    if (!unresolvedSequence) throw new Error('The unresolved DNA record was not materialized.');
    expect(unresolvedSequence).toMatchObject({
      type: 'sequence',
      lims: {
        kind: 'dna_sequence',
        registrationStatus: 'unresolved',
        fields: { sequence: { mode: 'unresolved' } },
      },
    });

    expect(await readOpenDialogCalls(runningApp)).toEqual([
      {
        title: 'Choose a Benchling export',
        properties: ['openFile', 'openDirectory'],
        filters: [{ name: 'Benchling ZIP exports', extensions: ['zip'] }],
        returnedPaths: [sourcePath],
      },
    ]);
    await restoreOpenDialog(runningApp);

    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect
      .poll(() => sqliteText(migrationDatabase, 'SELECT state FROM migration_run LIMIT 1;'), {
        timeout: 30_000,
      })
      .toBe('unlocked');
    await expect
      .poll(async () => (await activeCanvasTab(page))?.type, { timeout: 30_000 })
      .toBe('page');

    const landingTab = await activeCanvasTab(page);
    if (!landingTab) throw new Error('No imported notebook tab opened.');
    const landingNotebook = nativeEntities.find(
      (entity) => entity.type === 'notebook' && entity.name === landingTab.label
    );
    if (!landingNotebook) throw new Error('The opened notebook is absent from the native catalog.');
    const notebookRow = page.locator(
      `[data-entry-path=${JSON.stringify(
        join(workspacePath, requiredEntityPhysicalRoot(landingNotebook))
      )}]`
    );
    await expect(notebookRow).toBeVisible({ timeout: 30_000 });
    await expect(notebookRow).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.ProseMirror').first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.locator(`[data-entry-path=${JSON.stringify(workspacePath)}]`)
    ).toHaveAttribute('aria-expanded', 'true');
    await expect(
      page.locator(`[data-entry-path=${JSON.stringify(join(workspacePath, 'Benchling Imports'))}]`)
    ).toHaveCount(0);

    const serializedWorkspace = workspaceText(workspacePath);
    expect(serializedWorkspace).toContain('Nested step');
    expect(serializedWorkspace).toContain('bulletList');
    const catalogText = readFileSync(join(workspacePath, '.forge', 'catalog.json'), 'utf8');
    expect(catalogText).not.toContain(workspacePath);

    const dnaEntity = nativeEntities.find(
      (entity) => entity.type === 'sequence' && entity.name === 'Direct DNA'
    );
    const proteinEntity = nativeEntities.find(
      (entity) => entity.type === 'protein' && entity.name === 'Direct Protein'
    );
    if (!dnaEntity || !proteinEntity) throw new Error('Native sequence or protein is missing.');
    const dnaPath = join(workspacePath, requiredEntityPrimaryFile(dnaEntity));
    const proteinPath = join(workspacePath, requiredEntityPrimaryFile(proteinEntity));
    const originalDnaFile = readFileSync(dnaPath, 'utf8');
    const originalProteinFile = readFileSync(proteinPath, 'utf8');
    expect(originalDnaFile).toContain('LOCUS       Direct%20DNA');
    expect(originalDnaFile).toContain('DEFINITION  Direct DNA.');
    expect(originalDnaFile).toContain('COMMENT     DNAForge locus-name encoding: percent-v1');
    expect(originalProteinFile).toContain(proteinEntity.id);

    const migrationRuntimePaths = MIGRATION_LOCAL_IGNORE_BLOCK.split('\n')
      .filter((entry) => !entry.startsWith('#'))
      .map((entry) => join(workspacePath, entry));
    expect(migrationRuntimePaths).toContain(migrationDatabase);
    for (const path of migrationRuntimePaths) rmSync(path, { recursive: true, force: true });
    expect(migrationRuntimePaths.filter((path) => existsSync(path))).toEqual([]);
    await openNativeEntity({ page, workspacePath, entity: dnaEntity, expectedType: 'sequence' });
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 30_000 });
    await openNativeEntity({ page, workspacePath, entity: proteinEntity, expectedType: 'protein' });
    await expect(page.getByTestId('protein-sequence-tab')).toBeVisible({ timeout: 30_000 });

    await runningApp.close();
    app = null;
    app = await launchOffline(userDataDir);
    const restartedPage = await readyPage(app);
    await openNativeEntity({
      page: restartedPage,
      workspacePath,
      entity: proteinEntity,
      expectedType: 'protein',
    });
    await expect(restartedPage.getByText('· 6 aa', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await openNativeEntity({
      page: restartedPage,
      workspacePath,
      entity: dnaEntity,
      expectedType: 'sequence',
    });
    await expect(restartedPage.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 30_000,
    });
    await openNativeEntity({
      page: restartedPage,
      workspacePath,
      entity: landingNotebook,
      expectedType: 'page',
    });
    await expect(restartedPage.locator('.ProseMirror').first()).toBeVisible({
      timeout: 30_000,
    });
    expect(readFileSync(dnaPath, 'utf8')).toBe(originalDnaFile);
    expect(readFileSync(proteinPath, 'utf8')).toBe(originalProteinFile);
    expect(migrationRuntimePaths.filter((path) => existsSync(path))).toEqual([]);
  } finally {
    if (app) await app.close().catch(() => undefined);
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(downloadDirectory, { recursive: true, force: true });
  }
});

test('ZIP import converts a notebook whose title contains #', async () => {
  test.setTimeout(180_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'hash-title-'));
  const downloadDirectory = mkdtempSync(join(TEST_USERDATA_ROOT, 'hash-title-download-'));
  const title =
    '[ENTRY 9] Lysis and Buffer Exchange for Asparaginase Activity Assay #1 (on lysate)';
  const sourcePath = join(downloadDirectory, 'Assay_hash_title.zip');
  writeFileSync(
    sourcePath,
    buildSyntheticNativeExportZip([
      {
        path: `ASPG Lab Notebook/${title} 2024-06-07 (etr_HASHTTL).html`,
        bytes: [
          '<html><body>',
          `<h1>${title}</h1>`,
          '<p>Lysate assay number one.</p>',
          '</body></html>',
        ].join('\n'),
      },
    ]).bytes
  );
  const evidenceDir = join(__dirname, '../../.evidence/E2E-2781');
  mkdirSync(evidenceDir, { recursive: true });
  let app: ElectronApplication | null = null;

  try {
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    app = await launchOffline(userDataDir);
    const page = await readyPage(app);
    await installOpenDialogQueue(app, [[sourcePath]]);
    const whatsNew = page.getByTestId('whats-new-dialog');
    if (await whatsNew.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
    }

    await page.getByTestId('home-migrate-benchling').click();
    await page.getByTestId('benchling-migration-choose-export').click();
    const destination = page.getByTestId('benchling-import-destination-step');
    await expect(destination).toBeVisible({ timeout: 30_000 });
    await destination.getByTestId('benchling-import-confirm-destination').click();
    await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible({
      timeout: 120_000,
    });
    await page.screenshot({
      path: join(evidenceDir, 'electron-hash-title-complete.png'),
      fullPage: true,
    });
    await expect(page.getByText('ZIP verification failed', { exact: true })).toHaveCount(0);
    await expect(page.getByText('preserved as a file', { exact: false })).toHaveCount(0);
    await expect(page.getByTestId('benchling-migration-open-workspace')).toBeEnabled();

    const workspacePath = managedWorkspacePath(userDataDir);
    const catalog = readNativeCatalog(workspacePath);
    const notebooks = catalog.entities.filter((entity) => entity.type === 'notebook');
    expect(notebooks).toHaveLength(1);
    expect(notebooks[0]?.name).toContain('#1');
    const notebookRoot = join(workspacePath, requiredEntityPhysicalRoot(notebooks[0]!));
    expect(notebookRoot).toContain('#1');
    expect(existsSync(join(notebookRoot, '.forge', 'notebook.json'))).toBe(true);
    const markdown = workspaceText(notebookRoot);
    expect(markdown).toContain('Lysate assay number one.');
    expect(markdown).not.toContain('Native conversion exception');

    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    await expect(page.locator('.ProseMirror').first()).toBeVisible({ timeout: 30_000 });
    await page.screenshot({
      path: join(evidenceDir, 'electron-hash-title-opened.png'),
      fullPage: true,
    });
  } finally {
    if (app) await app.close().catch(() => undefined);
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(downloadDirectory, { recursive: true, force: true });
  }
});

const PRODUCTION_ASPG_ZIP = join(homedir(), 'Downloads', 'Export_-_2026-08-05 (1).zip');
const PRODUCTION_ASSAY_TITLE =
  '[ENTRY 9] Lysis and Buffer Exchange for Asparaginase Activity Assay #1 (on lysate)';

test('imports the production 0.8.10 ASPG notebook ZIP', async () => {
  test.skip(!existsSync(PRODUCTION_ASPG_ZIP), 'production ZIP is not on this machine');
  test.setTimeout(600_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'aspg-production-'));
  const evidenceDir = join(__dirname, '../../.evidence/E2E-2781');
  mkdirSync(evidenceDir, { recursive: true });
  let app: ElectronApplication | null = null;

  try {
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    app = await launchOffline(userDataDir);
    const page = await readyPage(app);
    await installOpenDialogQueue(app, [[PRODUCTION_ASPG_ZIP]]);
    const whatsNew = page.getByTestId('whats-new-dialog');
    if (await whatsNew.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
    }

    await page.getByTestId('home-migrate-benchling').click();
    await page.getByTestId('benchling-migration-choose-export').click();
    const destination = page.getByTestId('benchling-import-destination-step');
    await expect(destination).toBeVisible({ timeout: 60_000 });
    await destination.getByTestId('benchling-import-confirm-destination').click();

    await expect
      .poll(
        async () => {
          if (await page.getByTestId('benchling-migration-import-complete').isVisible()) {
            return 'complete';
          }
          if (await page.getByText('Your notebook came across complete').isVisible()) {
            return 'complete';
          }
          if (await page.getByText('Retry blocked step', { exact: true }).isVisible()) {
            return 'blocked';
          }
          if (await page.getByText('ZIP verification failed', { exact: true }).isVisible()) {
            return 'zip-failed';
          }
          return 'running';
        },
        { timeout: 300_000 }
      )
      .toBe('complete');
    await expect(page.getByText('ZIP verification failed', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Retry blocked step', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Action required before migration can continue')).toHaveCount(0);
    await page.screenshot({
      path: join(evidenceDir, 'electron-aspg-production-complete.png'),
      fullPage: true,
    });

    const workspacePath = managedWorkspacePath(userDataDir);
    const migrationDatabase = join(workspacePath, '.dnaforge', 'migration', 'migration.sqlite');
    expect(sqliteText(migrationDatabase, 'select passed from validation_report;')).toBe('1');
    expect(
      sqliteText(
        migrationDatabase,
        "select json_extract(body_json, '$.projection') from projection_receipt where source_object_id = 'etr_4IpHkVtD';"
      )
    ).toBe('native');
    expect(
      sqliteText(
        migrationDatabase,
        "select json_extract(body_json, '$.exception') from projection_receipt where source_object_id = 'etr_4IpHkVtD';"
      )
    ).toBe('');

    const catalog = readNativeCatalog(workspacePath);
    const assay = catalog.entities.find(
      (entity) => entity.type === 'notebook' && entity.name.includes('#1')
    );
    if (!assay) throw new Error('Assay #1 was not materialized as a native notebook.');
    const assayRoot = join(workspacePath, requiredEntityPhysicalRoot(assay));
    expect(assayRoot).toContain('#1');
    expect(workspaceText(assayRoot)).not.toContain('Native conversion exception');
    expect(workspaceText(assayRoot)).not.toContain('notebookPackagePath must be a safe');

    const openControl = page.getByTestId('benchling-migration-open-workspace');
    if (await openControl.isVisible().catch(() => false)) {
      await expect(openControl).toBeEnabled();
      await openControl.click();
      await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    }
    await openNativeEntity({
      page,
      workspacePath,
      entity: assay,
      expectedType: 'page',
    });
    await expect(page.locator('.ProseMirror').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(PRODUCTION_ASSAY_TITLE, { exact: false }).first()).toBeVisible();
    await page.screenshot({
      path: join(evidenceDir, 'electron-aspg-production-opened.png'),
      fullPage: true,
    });
  } finally {
    if (app) await app.close().catch(() => undefined);
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

import { ELECTRON_FIXTURE_DIRECTORY } from '../benchling-layout-profile-context.cjs';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { WorkspaceSyncBundle } from '@waypoint/share-bundle';
import {
  parseNativeWorkspaceManifest,
  type NativeWorkspaceManifestEntityV2,
} from '../../../apps/desktop/src/shared/native-workspace-manifest';
import { notebookPayloadPathsFromMarkdown } from '../../../apps/desktop/src/db/notebook-markdown-codec';
import { installOpenDialogQueue } from '../custom-reference-import/native-open-dialog';
import { closeAndVerifyExited, launchFixtureElectron } from '../electron-fixtures';
import { openLimsRegistry, expandLimsRegistry } from '../lims-shared';
import {
  readLimsEntityProjectionById,
  readLimsEntityProjectionByStableObjectId,
  readLimsReviewedTableRecords,
} from '../helpers/lims-audit-oracle';
import {
  genbank,
  gitAt,
  seedOrdinaryNativeWorkspace,
  writeNativeLayoutExport,
  writeNativeZip,
  writeNotebookFidelityExport,
} from './benchling-native-layout';
const TEST_ROOT = join(homedir(), '.waypoint-test');
const MAIN = join(ELECTRON_FIXTURE_DIRECTORY, '../../apps/desktop/out/main/index.js');
const appLogs = new WeakMap<ElectronApplication, string[]>();
type MigrationTestBridge = {
  pauseMigrationFinalization(): void;
  migrationFinalizationBarrierHit(): boolean;
  releaseMigrationFinalizationBarrier(): void;
  pauseMigrationAtJournalState(workspacePath: string, state: string): void;
  migrationJournalBarrierHit(): boolean;
  releaseMigrationJournalBarrier(): void;
  stopSidecarBeforeCrashTest(): Promise<void>;
  buildWorkspaceSyncSnapshot(workspaceUuid: string): Promise<{
    bundle: WorkspaceSyncBundle;
  }>;
  restoreWorkspaceSyncSnapshot(
    bundle: WorkspaceSyncBundle,
    managedRootDir: string
  ): Promise<string>;
};
async function launch(userData: string): Promise<{
  app: ElectronApplication;
  page: Page;
}> {
  const { DESKTOP_DEV_PORT: _port, ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
  const softwareRendering = process.platform === 'linux' && !!process.env.CI;
  const app = await launchFixtureElectron(userData, {
    args: [
      MAIN,
      `--user-data-dir=${userData}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...env,
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
      ...(softwareRendering ? { WAYPOINT_E2E_FORCE_SWIFTSHADER: '1' } : {}),
    },
  });
  const output: string[] = [];
  appLogs.set(app, output);
  app.process().stdout?.on('data', (bytes) => output.push(String(bytes)));
  app.process().stderr?.on('data', (bytes) => output.push(String(bytes)));
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) =>
      output.push(`[renderer-error] ${error.stack ?? error.message}`)
    );
    page.on('console', (message) => {
      if (!message.text().startsWith('[Table')) return;
      void Promise.all(
        message.args().map((argument) => argument.jsonValue().catch(() => '<unavailable>'))
      ).then((values) => output.push(JSON.stringify(values)));
    });
    if (process.platform === 'linux' && process.env.CI) {
      const window = await app.browserWindow(page);
      await window.evaluate((browserWindow) => browserWindow.showInactive());
      expect(await window.evaluate((browserWindow) => browserWindow.isVisible())).toBe(true);
    }
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 30000 });
    if (softwareRendering) {
      const renderer = await page.evaluate(() => {
        const context = document.createElement('canvas').getContext('webgl');
        if (!context) throw new Error('Linux test renderer has no WebGL context.');
        const debug = context.getExtension('WEBGL_debug_renderer_info');
        if (!debug) throw new Error('Linux test renderer identity is unavailable.');
        const name = String(context.getParameter(debug.UNMASKED_RENDERER_WEBGL));
        context.getExtension('WEBGL_lose_context')?.loseContext();
        return name;
      });
      expect(renderer).toMatch(/SwiftShader/u);
    }
    return { app, page };
  } catch (error) {
    console.error(
      '[benchling-boot-state]',
      await app
        .evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((window) => ({
            visible: window.isVisible(),
            url: window.webContents.getURL(),
            loading: window.webContents.isLoading(),
            crashed: window.webContents.isCrashed(),
          }))
        )
        .catch(() => 'Main-process diagnostics unavailable')
    );
    console.error(output.join('').slice(-12000));
    await closeAndVerifyExited(app);
    throw error;
  }
}
async function mount(page: Page, root: string): Promise<number> {
  await page.evaluate(async (path) => {
    const bridge = window.__test as typeof window.__test & {
      mountFolderInPlace(path: string): Promise<void>;
    };
    await bridge.mountFolderInPlace(path);
  }, root);
  return page.evaluate(async (path) => {
    const rows = await window.electronAPI.db.select<
      Array<{
        id: number;
      }>
    >('SELECT id FROM workspaces WHERE path = ?', [path]);
    if (rows.length !== 1) throw new Error('Expected one registered workspace.');
    return rows[0].id;
  }, root);
}
function manifestEntities(root: string): NativeWorkspaceManifestEntityV2[] {
  const manifest = parseNativeWorkspaceManifest(
    readFileSync(join(root, '.forge/catalog.json'), 'utf8')
  );
  if (manifest.schema !== 'dnaforge.native-workspace-manifest.v2')
    throw new Error('Expected native manifest v2.');
  return manifest.entities;
}
function bySource(root: string, id: string): NativeWorkspaceManifestEntityV2 {
  const result = manifestEntities(root).filter((entity) =>
    entity.sourceIdentities?.some((identity) => identity.stableObjectId === id)
  );
  expect(result).toHaveLength(1);
  return result[0];
}
function sourceLifecycleState(root: string, id: string): string | undefined {
  try {
    return bySource(root, id).lifecycle?.state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
async function openImport(page: Page, app: ElectronApplication, zip: string): Promise<void> {
  await installOpenDialogQueue(app, [[zip]]);
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-migrate-benchling').click();
  const closeVideo = page.getByRole('button', { name: 'Close video' });
  if (await closeVideo.isVisible()) await closeVideo.click();
  await page.getByTestId('benchling-migration-choose-export').click();
  await expect(page.getByTestId('benchling-import-destination-step')).toBeVisible({
    timeout: 30000,
  });
}
async function importUntilComplete(
  page: Page,
  choices: {
    exact?: 'link' | 'separate';
    versions?: 'keep' | 'incoming';
    structural?: 'rename' | 'replace';
  } = {}
): Promise<{
  exact: number;
  versions: number;
  structural: number;
}> {
  const decisions = { exact: 0, versions: 0, structural: 0 };
  let failure: string | null = null;
  const previousAttemptIds = await page.evaluate(async () =>
    (await window.electronAPI.benchlingMigration.getHistory()).flatMap((item) =>
      item.run.linkedItemRecovery ? [item.run.linkedItemRecovery.attemptId] : []
    )
  );
  await page.getByTestId('benchling-import-confirm-destination').click();
  await expect
    .poll(
      async () => {
        const visibleError = page.getByTestId('benchling-migration-error');
        if (await visibleError.isVisible()) {
          failure =
            (await visibleError.innerText()).trim() ||
            'Import failed before issuing an attempt receipt';
          return true;
        }
        const link = page.getByRole('button', {
          name: choices.exact === 'separate' ? 'Import separate copy' : 'Link existing item',
          exact: true,
        });
        const keep = page.getByRole('button', {
          name:
            choices.versions === 'incoming' ? 'Use incoming versions' : 'Keep existing versions',
          exact: true,
        });
        const structural = page.getByRole('button', {
          name: choices.structural === 'replace' ? 'Replace existing' : 'Rename incoming',
          exact: true,
        });
        if (await link.isVisible()) {
          await link.click();
          decisions.exact += 1;
        }
        if (await keep.isVisible()) {
          await keep.click();
          decisions.versions += 1;
        }
        if (await structural.isVisible()) {
          await structural.click();
          decisions.structural += 1;
        }
        if (await page.getByTestId('benchling-migration-open-workspace').isVisible()) {
          const completed = await page.evaluate(async (priorAttemptIds) => {
            const history = await window.electronAPI.benchlingMigration.getHistory();
            const fresh = history.filter(
              (item) =>
                item.run.linkedItemRecovery &&
                !priorAttemptIds.includes(item.run.linkedItemRecovery.attemptId)
            );
            if (fresh.length > 1) throw new Error('Ambiguous fresh import attempts');
            const latest = fresh[0];
            if (latest?.run.linkedItemRecovery?.state !== 'completed') return false;
            const detail = await window.electronAPI.benchlingMigration.getHistoryDetail(
              latest.run.id
            );
            return detail.report?.passed === true;
          }, previousAttemptIds);
          if (completed) return true;
        }
        const failures = await page.evaluate(async (priorAttemptIds) => {
          const history = await window.electronAPI.benchlingMigration.getHistory();
          const fresh = history.filter(
            (item) =>
              item.run.linkedItemRecovery &&
              !priorAttemptIds.includes(item.run.linkedItemRecovery.attemptId)
          );
          if (fresh.length > 1) throw new Error('Ambiguous fresh import attempts');
          const run = fresh[0]?.run;
          if (run?.linkedItemRecovery?.state === 'failed') {
            const detail = await window.electronAPI.benchlingMigration.getHistoryDetail(run.id);
            return JSON.stringify({
              error: run.linkedItemRecovery.errorMessage,
              issues: detail.report?.issues,
            });
          }
          return run?.lastError?.message ?? run?.linkedItemRecovery?.errorMessage ?? null;
        }, previousAttemptIds);
        failure = failures;
        return failure !== null;
      },
      {
        timeout: 30000,
        message: 'Import must complete with a validated receipt after decision gestures',
      }
    )
    .toBe(true);
  if (failure) throw new Error(failure);
  return decisions;
}
for (const crash of [false, true]) {
  test(`keeps finalization on the progress screen and opens only when complete (crash: ${crash})`, async () => {
    test.setTimeout(120000);
    mkdirSync(TEST_ROOT, { recursive: true });
    const root = mkdtempSync(join(TEST_ROOT, 'native-finalization-'));
    const userData = join(root, 'profile');
    mkdirSync(userData);
    const zip = writeNativeLayoutExport(root);
    const zipBytes = readFileSync(zip);
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch(userData);
      app = launched.app;
      let page = launched.page;
      await app.evaluate(() =>
        (
          globalThis as unknown as {
            __waypointTest: MigrationTestBridge;
          }
        ).__waypointTest.pauseMigrationFinalization()
      );
      await openImport(page, app, zip);
      await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
      await page.getByRole('textbox', { name: 'Project name' }).fill('Finalization proof');
      await page.getByTestId('benchling-import-confirm-destination').click();
      await expect
        .poll(() =>
          app!
            .evaluate(() =>
              (
                globalThis as unknown as {
                  __waypointTest: MigrationTestBridge;
                }
              ).__waypointTest.migrationFinalizationBarrierHit()
            )
            .catch((error: unknown) => {
              if (String(error).includes('Execution context was destroyed')) return false;
              throw error;
            })
        )
        .toBe(true);
      await expect(page.getByRole('heading', { name: 'Finishing up' })).toBeVisible();
      await expect(page.getByTestId('benchling-migration-import-complete')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Open project', exact: true })).toHaveCount(0);
      const run = await page.evaluate(
        async () =>
          (await window.electronAPI.benchlingMigration.getHistory()).find(
            (item) => item.run.displayName === 'Finalization proof'
          )?.run
      );
      if (!run) throw new Error('Missing finalizing run.');
      expect(run.state).toBe('ready_to_unlock');
      const image = test.info().outputPath('finishing-before-open.png');
      await page.getByTestId('benchling-migration-wizard').screenshot({ path: image });
      await test
        .info()
        .attach('Finalization remains in progress', { path: image, contentType: 'image/png' });
      if (crash) {
        await app.evaluate(() =>
          (
            globalThis as unknown as {
              __waypointTest: MigrationTestBridge;
            }
          ).__waypointTest.stopSidecarBeforeCrashTest()
        );
        const process = app.process();
        process.kill('SIGKILL');
        await expect
          .poll(() => process.exitCode !== null || process.signalCode !== null)
          .toBe(true);
        app = null;
        const restarted = await launch(userData);
        app = restarted.app;
        page = restarted.page;
      } else {
        await app.evaluate(() =>
          (
            globalThis as unknown as {
              __waypointTest: MigrationTestBridge;
            }
          ).__waypointTest.releaseMigrationFinalizationBarrier()
        );
      }
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.electronAPI.benchlingMigration.getHistory())).find(
              (item) => item.run.id === run.id
            )?.run.state,
          { timeout: 60000 }
        )
        .toBe('unlocked');
      if (crash) {
        await page.getByTestId('settings-button').click();
        await page.getByTestId('settings-nav-migrations').click();
        await page.getByTestId(`migration-history-benchling-${run.id}`).click();
      }
      await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible();
      await page.getByTestId('benchling-migration-open-workspace').click();
      await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
      await expect(page.locator('[data-entry-path][aria-selected="true"]').first()).toBeVisible();
      await expect(page.locator('.ProseMirror').first()).toBeVisible();
      expect(readFileSync(zip)).toEqual(zipBytes);
    } finally {
      if (app) await closeAndVerifyExited(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
test('creates a new workspace from a ZIP and opens its native editor after restart', async () => {
  test.setTimeout(120000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'native-layout-new-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  const zip = writeNativeLayoutExport(root);
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(userData);
    app = launched.app;
    let page = launched.page;
    await openImport(page, app, zip);
    await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
    await page.getByRole('textbox', { name: 'Project name' }).fill('New native import');
    await page.getByTestId('benchling-import-confirm-destination').click();
    await expect(
      page.getByRole('button', { name: /review undo|undo import|retry undo/i })
    ).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        Object.keys(window.electronAPI.benchlingMigration).filter((key) => /undo/i.test(key))
      )
    ).toEqual([]);
    await expect
      .poll(
        async () => {
          const history = await page.evaluate(() =>
            window.electronAPI.benchlingMigration.getHistory()
          );
          const run = history.find((item) => item.run.displayName === 'New native import')?.run;
          if (run?.lastError) throw new Error(run.lastError.message);
          return run?.state;
        },
        { timeout: 60000 }
      )
      .toBe('unlocked');
    await expect(page.getByText('ZIP verification failed', { exact: true })).toHaveCount(0);
    const run = await page.evaluate(
      async () =>
        (await window.electronAPI.benchlingMigration.getHistory()).find(
          (item) => item.run.displayName === 'New native import'
        )?.run
    );
    if (!run) throw new Error('New import has no run.');
    const detail = await page.evaluate(
      (id) => window.electronAPI.benchlingMigration.getHistoryDetail(id),
      run.id
    );
    expect(detail.report?.passed).toBe(true);
    await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible();
    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    const workspaces = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          path: string;
        }>
      >('SELECT path FROM workspaces WHERE name = ?', ['New native import'])
    );
    expect(workspaces).toHaveLength(1);
    const workspace = workspaces[0].path;
    expect(bySource(workspace, 'seq_V2YEN1').placement).toMatchObject({
      relativePath: 'Yeast/YEN1.gb',
    });
    expect(bySource(workspace, 'seq_V2EMPTY').placement.kind).toBe('catalog-record');
    expect(bySource(workspace, 'bfi_V2STRAIN').placement.kind).toBe('catalog-record');
    expect(existsSync(join(workspace, 'Benchling Imports'))).toBe(false);
    expect(existsSync(join(workspace, '.dnaforge/migration/archive'))).toBe(false);
    const image = page.locator('.ProseMirror img[alt="Native attachment"]').first();
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    await expect(page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`)).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    await closeAndVerifyExited(app);
    app = null;
    const restarted = await launch(userData);
    app = restarted.app;
    page = restarted.page;
    const rootRow = page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`);
    if (!(await rootRow.isVisible())) await page.getByTestId('files-button').click();
    await expect(rootRow).toBeVisible();
    if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
    const yeastRow = page.locator(`[data-entry-path=${JSON.stringify(join(workspace, 'Yeast'))}]`);
    if ((await yeastRow.getAttribute('aria-expanded')) !== 'true') await yeastRow.click();
    const dnaRow = page.locator(
      `[data-entry-path=${JSON.stringify(join(workspace, 'Yeast/YEN1.gb'))}]`
    );
    await dnaRow.dblclick();
    await expect(dnaRow).toHaveAttribute('aria-selected', 'true');
    expect(
      (
        await page.evaluate(
          (id) => window.electronAPI.benchlingMigration.getHistoryDetail(id),
          run.id
        )
      ).report?.passed
    ).toBe(true);
    const originalSequence = readFileSync(join(workspace, 'Yeast/YEN1.gb'));
    const appendedZip = writeNativeZip(root, 'Appended.zip', [
      {
        path: 'Incoming/Latest (seq_APPENDLATEST).gb',
        bytes: genbank('seq_APPENDLATEST', 'GGCCTTAA'),
      },
    ]);
    await openImport(page, app, appendedZip);
    await page.getByRole('radio', { name: /New native import/ }).check();
    await page.evaluate(
      async (path) => window.__test.waitForWorkspaceReconcileIdle(path),
      workspace
    );
    await expect
      .poll(
        () =>
          page.evaluate(async (archivePath) => {
            const survey = await window.electronAPI.benchlingMigration.surveyImportDestinations({
              archivePath,
            });
            const candidate = survey.candidates.find(
              (item) => item.workspaceName === 'New native import'
            );
            return candidate !== undefined && candidate.busy !== true;
          }, appendedZip),
        { timeout: 30000 }
      )
      .toBe(true);
    await importUntilComplete(page);
    await expect(page.getByText('ZIP verification failed', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible();
    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    await expect(
      page.locator(`[data-entry-path=${JSON.stringify(join(workspace, 'Incoming/Latest.gb'))}]`)
    ).toHaveAttribute('aria-selected', 'true');
    expect(readFileSync(join(workspace, 'Yeast/YEN1.gb'))).toEqual(originalSequence);
  } catch (error) {
    if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
test('imports normalized custom registry records through the real picker and opens them after restart', async () => {
  test.setTimeout(120000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'registry-fidelity-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  const zip = writeNativeZip(root, 'normalized-registry.zip', [
    {
      path: 'records.schema.json',
      bytes: JSON.stringify({
        schema: 'benchling.registry-schema.v1',
        sourceSchemaId: 'reagent',
        sourceRevisionId: 'r1',
        name: 'reagent',
        displayName: 'Reagent',
        recordPaths: ['records.csv'],
        fields: [
          {
            sourceFieldId: 'sequence',
            definition: { key: 'sequence', label: 'Sequence number', type: 'number' },
          },
          {
            sourceFieldId: 'amount',
            definition: { key: 'amount', label: 'Amount', type: 'number' },
          },
          {
            sourceFieldId: 'verified',
            definition: { key: 'verified', label: 'Verified', type: 'boolean' },
          },
          {
            sourceFieldId: 'parent',
            definition: { key: 'parent', label: 'Parent', type: 'record_relationship' },
          },
        ],
      }),
    },
    {
      path: 'records.csv',
      bytes:
        'id,name,registryid,amount,verified,parent,sequence\nbfi_UIREC01,Reagent Alpha,SOURCE-42,0,false,bfi_UIREC02,17\nbfi_UIREC02,Reagent Beta,SOURCE-43,12.5,true,,18\n',
    },
  ]);
  const originalZip = readFileSync(zip);
  let app: ElectronApplication | null = null;
  try {
    let launched = await launch(userData);
    app = launched.app;
    let page = launched.page;
    await openImport(page, app, zip);
    await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
    await page.getByRole('textbox', { name: 'Project name' }).fill('Registry fidelity');
    await page.getByTestId('benchling-import-confirm-destination').click();
    const openWorkspace = page.getByRole('button', { name: 'Open project', exact: true });
    await expect(openWorkspace).toBeEnabled({ timeout: 60000 });
    await page.screenshot({ path: test.info().outputPath('registry-import-complete.png') });
    await openWorkspace.click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    const workspaces = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          path: string;
        }>
      >('SELECT path FROM workspaces WHERE name = ?', ['Registry fidelity'])
    );
    expect(workspaces).toHaveLength(1);
    const workspace = workspaces[0].path;
    const alpha = bySource(workspace, 'bfi_UIREC01');
    const beta = bySource(workspace, 'bfi_UIREC02');
    expect(alpha.type).toBe('record');
    expect(alpha.placement).toMatchObject({ kind: 'catalog-record', displayName: 'Reagent Alpha' });
    expect(alpha.lims).toMatchObject({
      schemaSnapshot: { baseKind: 'record', displayName: 'Reagent' },
      fields: { amount: 0, verified: false, parent: { destinationEntityId: beta.id } },
    });
    const expectedName = 'Reagent Alpha';
    const expectedAmount = 0;
    const assertOriginalRow = async (
      sourceRecordId: string,
      recordNumber: number,
      amount: string,
      screenshot: string
    ) => {
      await page.getByRole('button', { name: 'View original source', exact: true }).click();
      const source = page.getByTestId('original-provider-source-dialog');
      await expect(source.getByTestId('original-provider-source-text')).toBeVisible();
      expect(
        JSON.parse(await source.getByTestId('original-provider-source-text').innerText())
      ).toMatchObject({ id: sourceRecordId, amount });
      await expect(source.getByTestId('original-provider-source-note')).toContainText(
        `Exported row ${recordNumber} from records.csv`
      );
      await page.screenshot({ path: test.info().outputPath(screenshot) });
      await source.getByRole('button', { name: 'Close original source', exact: true }).click();
      await expect(source).toHaveCount(0);
    };
    const assertRecord = async () => {
      if (!app) throw new Error('Expected running Electron app.');
      const rows = await readLimsEntityProjectionByStableObjectId(app, 'bfi_UIREC01');
      expect(rows).toHaveLength(1);
      expect(rows[0].schemaRevisionId).toBe(alpha.lims?.schemaRevisionId);
      expect(JSON.parse(rows[0].fields)).toMatchObject({ amount: expectedAmount, verified: false });
      const rootRow = page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`);
      if (!(await rootRow.isVisible())) await page.getByTestId('files-button').click();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      await page.locator(`[data-entry-id=${JSON.stringify(`catalog:${rows[0].id}`)}]`).dblclick();
      await expect(page.getByTestId('lims-registry-preview')).toHaveAttribute(
        'data-entity-id',
        rows[0].id
      );
      await expect(page.getByTestId('lims-registry-preview')).toContainText(expectedName);
      const fields = page.getByTestId('lims-registry-record-fields');
      await expect(fields).toContainText('Amount');
      await expect(fields).toContainText(String(expectedAmount));
      await expect(fields).toContainText('No');
    };
    await assertRecord();
    await assertOriginalRow('bfi_UIREC01', 1, '0', 'registry-original-row.png');
    await page.screenshot({ path: test.info().outputPath('registry-open.png') });
    await expect(page.getByRole('button', { name: 'Edit fields', exact: true })).toHaveCount(0);
    await closeAndVerifyExited(app);
    app = null;
    launched = await launch(userData);
    app = launched.app;
    page = launched.page;
    await expect.poll(() => existsSync(join(workspace, '.forge/catalog.json'))).toBe(true);
    await assertRecord();
    await page.screenshot({ path: test.info().outputPath('registry-after-restart.png') });
    await assertOriginalRow('bfi_UIREC01', 1, '0', 'registry-original-after-restart.png');
    await page.getByTestId('lims-registry-preview-archive').click();
    await expect.poll(() => sourceLifecycleState(workspace, 'bfi_UIREC01')).toBe('archived');
    await closeAndVerifyExited(app);
    app = null;
    const catalogPath = join(workspace, '.forge/catalog.json');
    const catalog = parseNativeWorkspaceManifest(readFileSync(catalogPath, 'utf8'));
    if (catalog.schema !== 'dnaforge.native-workspace-manifest.v2')
      throw new Error('Expected native v2');
    const external = catalog.entities.find((entity) => entity.id === alpha.id)!;
    external.name = 'Portable edited reagent';
    external.lims!.name = external.name;
    external.lims!.fields.amount = 77;
    if (external.placement.kind !== 'catalog-record') throw new Error('Expected catalog record');
    external.placement.displayName = external.name;
    writeFileSync(catalogPath, JSON.stringify(catalog));
    const archivedAt =
      external.lifecycle?.state === 'archived' ? external.lifecycle.archivedAt : null;
    const assertArchived = async () => {
      await page.evaluate(
        async (path) => window.__test.waitForWorkspaceReconcileIdle(path),
        workspace
      );
      if (!app) throw new Error('Expected running Electron app.');
      const rows = await readLimsEntityProjectionByStableObjectId(app, 'bfi_UIREC01');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ name: external.name, tombstone: 1, archivedAt });
      expect(JSON.parse(rows[0].fields)).toMatchObject({
        amount: 77,
        parent: { resolution: 'exact' },
      });
      await openLimsRegistry(page);
      await expandLimsRegistry(page);
      await page.getByTestId('lims-registry-show-archived').check();
      await page.getByTestId('lims-registry-search').fill(external.name);
      const row = page.getByTestId(`lims-registry-row-${rows[0].id}`);
      await expect(row).toHaveAttribute('data-archived', 'true');
      await row.click();
      await expect(page.getByTestId('lims-registry-record-fields')).toContainText('77');
      await expect(page.getByTestId('lims-registry-preview-restore')).toBeVisible();
      return rows[0];
    };
    launched = await launch(userData);
    app = launched.app;
    page = launched.page;
    await assertArchived();
    await page.screenshot({ path: test.info().outputPath('registry-archived-external-edit.png') });
    await closeAndVerifyExited(app);
    app = null;
    const freshProfile = join(root, 'fresh-profile');
    mkdirSync(freshProfile);
    launched = await launch(freshProfile);
    app = launched.app;
    page = launched.page;
    await mount(page, workspace);
    await assertArchived();
    await page.screenshot({ path: test.info().outputPath('registry-fresh-profile-archived.png') });
    await page.getByTestId('lims-registry-preview-restore').click();
    await expect.poll(() => sourceLifecycleState(workspace, 'bfi_UIREC01')).toBe('active');
    await expect(page.getByTestId('lims-registry-preview-archive')).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('registry-restored-from-fresh-profile.png'),
    });
    await assertOriginalRow('bfi_UIREC01', 1, '0', 'registry-original-fresh-profile.png');
    const betaRows = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          id: string;
        }>
      >('SELECT entity_id AS id FROM catalog_provider_bindings WHERE stable_object_id=?', [
        'bfi_UIREC02',
      ])
    );
    expect(betaRows).toHaveLength(1);
    await page.getByTestId('lims-registry-show-archived').uncheck();
    await page.getByTestId('lims-registry-search').fill('Reagent Beta');
    await page.getByTestId(`lims-registry-row-${betaRows[0].id}`).click();
    await assertOriginalRow('bfi_UIREC02', 2, '12.5', 'registry-original-second-row.png');
    expect(readFileSync(zip)).toEqual(originalZip);
  } catch (error) {
    if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
for (const destination of ['new', 'existing'] as const) {
  test(`reviews schema-less tables in a ${destination} workspace and preserves source rows through restart`, async () => {
    test.setTimeout(120000);
    mkdirSync(TEST_ROOT, { recursive: true });
    const root = mkdtempSync(join(TEST_ROOT, 'reviewed-table-fidelity-'));
    const userData = join(root, 'profile');
    mkdirSync(userData);
    const zip = writeNativeZip(root, 'reviewed-tables.zip', [
      { path: 'Records.csv', bytes: 'Name,Amount,Amount,\nSame,0,007,α\nSame,2,008,β\n' },
      { path: 'Notes.csv', bytes: 'Note\nKeep this source text\n' },
    ]);
    const originalZip = readFileSync(zip);
    let app: ElectronApplication | null = null;
    try {
      let launched = await launch(userData);
      app = launched.app;
      let page = launched.page;
      let workspace = join(root, 'existing-workspace');
      if (destination === 'existing') {
        mkdirSync(workspace);
        seedOrdinaryNativeWorkspace(workspace, true);
        await mount(page, workspace);
      }
      const startedAt = performance.now();
      await openImport(page, app, zip);
      await page.screenshot({ path: test.info().outputPath('reviewed-table-destination.png') });
      if (destination === 'new') {
        await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
        await page.getByRole('textbox', { name: 'Project name' }).fill('Reviewed table fidelity');
      } else {
        await page.getByRole('radio', { name: /existing-workspace/ }).check();
      }
      const confirm = page.getByTestId('benchling-import-confirm-destination');
      await expect(confirm).toBeDisabled();
      await page
        .getByRole('combobox', { name: 'How to import Notes.csv' })
        .selectOption('source_only');
      await page
        .getByRole('textbox', { name: 'Reason for keeping Notes.csv in the original ZIP' })
        .fill('Source notes, not records');
      await page
        .getByRole('combobox', { name: 'How to import Records.csv' })
        .selectOption('records');
      await page.getByRole('combobox', { name: 'Column 1 role' }).selectOption('name');
      await page.getByRole('combobox', { name: 'Column 2 role' }).selectOption('number');
      await page.getByRole('combobox', { name: 'Column 3 role' }).selectOption('text');
      await page.getByRole('textbox', { name: 'Column 3 field name' }).fill('Code');
      await page.getByRole('combobox', { name: 'Column 4 role' }).selectOption('source_only');
      await page.getByRole('textbox', { name: 'Column 4 reason' }).fill('Keep original note');
      await expect(confirm).toBeEnabled();
      await page.screenshot({ path: test.info().outputPath('reviewed-table-choices.png') });
      const importStartedAt = performance.now();
      await confirm.click();
      const openWorkspace = page.getByRole('button', { name: 'Open project', exact: true });
      await expect(openWorkspace).toBeEnabled({ timeout: 60000 });
      await page.screenshot({ path: test.info().outputPath('reviewed-table-complete.png') });
      await openWorkspace.click();
      await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
      if (destination === 'new') {
        const rows = await page.evaluate(() =>
          window.electronAPI.db.select<
            Array<{
              path: string;
            }>
          >('SELECT path FROM workspaces WHERE name=?', ['Reviewed table fidelity'])
        );
        expect(rows).toHaveLength(1);
        workspace = rows[0].path;
      }
      const localRows = manifestEntities(workspace).filter(
        (entity) => entity.migrationSource?.kind === 'reviewed_table_row'
      );
      expect(localRows).toHaveLength(2);
      const first = localRows.find(
        (entity) => entity.migrationSource?.reviewedTable?.rowOrdinal === 1
      )!;
      expect(first.lims?.fields).toEqual({ column_2: 0, column_3: '007' });
      expect(first.sourceIdentities ?? []).toEqual([]);
      const expectedAmount = 0;
      const openRecord = async () => {
        await page.evaluate(
          async (path) => window.__test.waitForWorkspaceReconcileIdle(path),
          workspace
        );
        if (!app) throw new Error('Expected running Electron app.');
        const records = await readLimsReviewedTableRecords(app, workspace);
        const record = records.find(
          (record) => JSON.parse(record.metadata).migrationSource?.reviewedTable?.rowOrdinal === 1
        );
        expect(record).toBeDefined();
        if (!record) throw new Error('Expected reviewed row one.');
        expect(JSON.parse(record.fields)).toEqual({ column_2: expectedAmount, column_3: '007' });
        await openLimsRegistry(page);
        await expandLimsRegistry(page);
        await page.getByTestId('lims-registry-search').fill('Same');
        await page.getByTestId(`lims-registry-row-${record.id}`).click();
        await expect(page.getByTestId('lims-registry-record-fields')).toContainText('007');
        return record.id;
      };
      const assertOriginalRow = async (screenshot: string) => {
        await page.getByRole('button', { name: 'View original source', exact: true }).click();
        const source = page.getByTestId('original-provider-source-dialog');
        const text = source.getByTestId('original-provider-source-text');
        await expect(text).toBeVisible();
        expect(JSON.parse(await text.innerText())).toEqual({
          row: 1,
          columns: [
            { column: 1, header: 'Name', value: 'Same' },
            { column: 2, header: 'Amount', value: '0' },
            { column: 3, header: 'Amount', value: '007' },
            { column: 4, header: '', value: 'α' },
          ],
        });
        await page.screenshot({ path: test.info().outputPath(screenshot) });
        await source.getByRole('button', { name: 'Close original source', exact: true }).click();
      };
      await openRecord();
      await page.screenshot({ path: test.info().outputPath('reviewed-table-open.png') });
      console.log(
        JSON.stringify({
          event: 'reviewed-table-timing',
          destination,
          importToOpenMs: Math.round(performance.now() - importStartedAt),
          fullReviewToOpenMs: Math.round(performance.now() - startedAt),
        })
      );
      await assertOriginalRow('reviewed-table-original.png');
      await expect(page.getByRole('button', { name: 'Edit fields', exact: true })).toHaveCount(0);
      await closeAndVerifyExited(app);
      app = null;
      launched = await launch(userData);
      app = launched.app;
      page = launched.page;
      await openRecord();
      await assertOriginalRow('reviewed-table-original-after-restart.png');
      await closeAndVerifyExited(app);
      app = null;
      const fresh = join(root, 'fresh-profile');
      mkdirSync(fresh);
      launched = await launch(fresh);
      app = launched.app;
      page = launched.page;
      await mount(page, workspace);
      await openRecord();
      await assertOriginalRow('reviewed-table-original-fresh-profile.png');
      expect(readFileSync(zip)).toEqual(originalZip);
      if (destination === 'existing')
        expect(readFileSync(join(workspace, 'unstaged.txt'), 'utf8')).toBe(
          'unrelated unstaged edit'
        );
    } catch (error) {
      if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
      throw error;
    } finally {
      if (app) await closeAndVerifyExited(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
test('reviews oligo evidence, applies a choice, and preserves it through restart and fresh-profile reconstruction', async () => {
  test.setTimeout(150000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'classification-fidelity-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  const sourceId = 'seq_OLIGOUI01';
  const bases = 'ACGTACGTACGTACGTACGTACGT';
  const zip = writeNativeZip(root, 'classification.zip', [
    { path: `Oligos/Candidate (${sourceId}).gb`, bytes: genbank('Candidate', bases) },
    {
      path: 'Experiment (etr_OLIGOUI01).html',
      bytes: `<html><body><h1>Experiment</h1><p>Forward primer: <span class="internalLink" data-internal-link='{"id":"${sourceId}","iconId":"oligo"}'>Candidate</span></p></body></html>`,
    },
  ]);
  const sourceBytes = readFileSync(zip);
  let app: ElectronApplication | null = null;
  try {
    let launched = await launch(userData);
    app = launched.app;
    let page = launched.page;
    await openImport(page, app, zip);
    await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
    await page.getByRole('textbox', { name: 'Project name' }).fill('Classification fidelity');
    await page.getByTestId('benchling-import-confirm-destination').click();
    const open = page.getByRole('button', { name: 'Open project', exact: true });
    await expect(open).toBeEnabled({ timeout: 60000 });
    await open.click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    const workspaces = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          path: string;
        }>
      >('SELECT path FROM workspaces WHERE name=?', ['Classification fidelity'])
    );
    expect(workspaces).toHaveLength(1);
    const workspace = workspaces[0].path;
    const portable = bySource(workspace, sourceId);
    if (portable.placement.kind !== 'file') throw new Error('Expected sequence file');
    const sequencePath = join(workspace, portable.placement.relativePath);
    const sequenceBytes = readFileSync(sequencePath);
    const readRow = async () => {
      if (!app) throw new Error('Expected running Electron app.');
      const rows = await readLimsEntityProjectionByStableObjectId(app, sourceId);
      expect(rows).toHaveLength(1);
      return rows[0];
    };
    const original = await readRow();
    expect(original.kind).toBe('dna_sequence');
    const showRow = async (archived = false) => {
      await openLimsRegistry(page);
      await expandLimsRegistry(page);
      if (archived) await page.getByTestId('lims-registry-show-archived').check();
      await page.getByTestId('lims-registry-search').fill('Candidate');
      const row = page.getByTestId(`lims-registry-row-${(await readRow()).id}`);
      await expect(row).toBeVisible();
      await row.click();
      await expect(page.getByTestId('lims-registry-preview')).toBeVisible();
    };
    await showRow();
    await page.getByRole('button', { name: 'Review classification', exact: true }).click();
    const review = page.getByTestId('registry-classification-review');
    await expect(review).toContainText('Source suggests DNA oligo, used as primer.');
    await expect(review.getByRole('button', { name: 'Save choice', exact: true })).toBeDisabled();
    await review.getByText(/Original export evidence/).click();
    await expect(review).toContainText('Source role: Forward primer');
    await page.screenshot({ path: test.info().outputPath('classification-review.png') });
    await review.getByRole('radio', { name: 'Classify as DNA oligo', exact: true }).check();
    await review.getByRole('button', { name: 'Save choice', exact: true }).click();
    await expect(review).toHaveCount(0);
    await expect.poll(async () => (await readRow()).kind).toBe('oligo');
    expect((await readRow()).registryId).toBe(original.registryId);
    expect(bySource(workspace, sourceId).lims?.kind).toBe('oligo');
    expect(readFileSync(sequencePath)).toEqual(sequenceBytes);
    await page.screenshot({ path: test.info().outputPath('classification-applied.png') });
    await closeAndVerifyExited(app);
    app = null;
    launched = await launch(userData);
    app = launched.app;
    page = launched.page;
    await page.evaluate((path) => window.__test.waitForWorkspaceReconcileIdle(path), workspace);
    await showRow();
    expect(await readRow()).toMatchObject({
      kind: 'oligo',
      registryId: original.registryId,
      tombstone: 0,
    });
    await page.getByTestId('lims-registry-preview-archive').click();
    await expect.poll(() => sourceLifecycleState(workspace, sourceId)).toBe('archived');
    await closeAndVerifyExited(app);
    app = null;
    const freshProfile = join(root, 'fresh-profile');
    mkdirSync(freshProfile);
    launched = await launch(freshProfile);
    app = launched.app;
    page = launched.page;
    await mount(page, workspace);
    await page.evaluate((path) => window.__test.waitForWorkspaceReconcileIdle(path), workspace);
    await showRow(true);
    expect(await readRow()).toMatchObject({ kind: 'oligo', tombstone: 1 });
    await expect(page.getByTestId('lims-registry-preview-restore')).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('classification-fresh-profile-archived.png'),
    });
    await page.getByTestId('lims-registry-preview-restore').click();
    await expect.poll(() => sourceLifecycleState(workspace, sourceId)).toBe('active');
    await expect.poll(async () => (await readRow()).tombstone).toBe(0);
    expect(JSON.parse((await readRow()).fields)).toMatchObject({
      use: 'primer',
      sequence: { mode: 'file', relPath: sequencePath, length: bases.length },
    });
    expect(readFileSync(sequencePath)).toEqual(sequenceBytes);
    expect(readFileSync(zip)).toEqual(sourceBytes);
    await page.screenshot({ path: test.info().outputPath('classification-restored.png') });
  } catch (error) {
    if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
test('preserves imported SVG and saved formula status through editing and restart', async () => {
  const testInfo = test.info();
  test.setTimeout(120000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'notebook-fidelity-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  const zip = writeNotebookFidelityExport(root);
  const originalZip = readFileSync(zip);
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(userData);
    app = launched.app;
    let page = launched.page;
    await openImport(page, app, zip);
    await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
    await page.getByRole('textbox', { name: 'Project name' }).fill('Notebook fidelity');
    await page.getByTestId('benchling-import-confirm-destination').click();
    const openWorkspace = page.getByRole('button', { name: 'Open project', exact: true });
    await expect(openWorkspace).toBeEnabled({
      timeout: 60000,
    });
    await openWorkspace.click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    const workspaces = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          path: string;
        }>
      >('SELECT path FROM workspaces WHERE name = ?', ['Notebook fidelity'])
    );
    expect(workspaces).toHaveLength(1);
    const workspace = workspaces[0].path;
    const notebook = bySource(workspace, 'etr_FIDELITY');
    if (notebook.placement.kind !== 'package') throw new Error('Expected a notebook package.');
    const notebookPath = join(workspace, notebook.placement.rootRelativePath);
    const notebookRowSelector = `[data-entry-path=${JSON.stringify(notebookPath)}]`;
    const assertNotebookProvenance = async (currentPage: Page) => {
      await currentPage.evaluate(
        async (path) => window.__test.waitForWorkspaceReconcileIdle(path),
        workspace
      );
      const rows = await currentPage.evaluate(() =>
        window.electronAPI.db.select<
          Array<{
            metadata: string;
          }>
        >(
          "SELECT c.metadata FROM catalog_entities c JOIN catalog_provider_bindings b ON b.entity_id=c.id WHERE b.stable_object_id='etr_FIDELITY'"
        )
      );
      expect(rows).toHaveLength(1);
      expect(notebook.migrationSource).toBeDefined();
      expect(JSON.parse(rows[0].metadata)).toMatchObject({
        migrationSource: notebook.migrationSource,
      });
    };
    await expect(page.locator(notebookRowSelector)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`)).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    const assertFigureAndResult = async (currentPage: Page, outdated: boolean): Promise<void> => {
      const editor = currentPage.locator('.ProseMirror:visible');
      const image = editor.getByRole('img', { name: 'Imported SVG figure', exact: true });
      await expect(image).toBeVisible();
      await expect
        .poll(() =>
          image.evaluate((element: HTMLImageElement) => ({
            complete: element.complete,
            width: element.naturalWidth,
            height: element.naturalHeight,
          }))
        )
        .toEqual({ complete: true, width: 120, height: 60 });
      const result = editor.locator('[data-cell-position="0,1"]');
      await expect(result).toContainText('42');
      const status = result.getByRole('img', {
        name: outdated ? /^May be outdated\./u : /^Saved result\./u,
      });
      await expect(status).toHaveAttribute('title', /Source formula: =BENCHLING_ONLY\(A1\)/u);
      const geometry = await status.evaluate((element) => {
        const value = element.previousElementSibling;
        const cell = element.closest('td');
        if (!value || !cell) throw new Error('Formula result is missing its value or cell.');
        const statusRect = element.getBoundingClientRect();
        const valueRect = value.getBoundingClientRect();
        const cellRect = cell.getBoundingClientRect();
        const statusText = element.firstChild;
        if (!(statusText instanceof Text)) throw new Error('Formula status text is missing.');
        const wordStart = statusText.data.indexOf('outdated');
        let outdatedWordLines = 0;
        if (wordStart >= 0) {
          const word = document.createRange();
          word.setStart(statusText, wordStart);
          word.setEnd(statusText, wordStart + 'outdated'.length);
          outdatedWordLines = word.getClientRects().length;
        }
        return {
          valueBottom: valueRect.bottom,
          statusTop: statusRect.top,
          statusBottom: statusRect.bottom,
          cellBottom: cellRect.bottom,
          outdatedWordLines,
        };
      });
      expect(geometry.statusTop).toBeGreaterThanOrEqual(geometry.valueBottom - 1);
      expect(geometry.statusBottom).toBeLessThanOrEqual(geometry.cellBottom + 1);
      if (outdated) expect(geometry.outdatedWordLines).toBe(1);
      await expect(editor.getByText(/^SVG figure unavailable:/u)).toContainText(
        'The original remains in the source ZIP.'
      );
      await expect(
        editor.getByRole('img', { name: 'Unavailable imported SVG', exact: true })
      ).toHaveCount(0);
    };
    await assertFigureAndResult(page, false);
    await assertNotebookProvenance(page);
    await testInfo.attach('fidelity-after-import', {
      body: await page.screenshot({ path: testInfo.outputPath('fidelity-after-import.png') }),
      contentType: 'image/png',
    });
    const inputCell = page.locator('.ProseMirror [data-cell-position="0,0"]');
    await inputCell.dblclick();
    await inputCell.getByRole('textbox').fill('8');
    await expect(inputCell.getByRole('textbox')).toHaveValue('8');
    await inputCell.getByRole('textbox').press('Enter');
    await expect(inputCell).toContainText('8');
    await assertFigureAndResult(page, true);
    const markdownFiles = readdirSync(notebookPath).filter((name) => name.endsWith('.md'));
    expect(markdownFiles).toHaveLength(1);
    const activeBlockText = (): string => {
      const markdown = readFileSync(join(notebookPath, markdownFiles[0]), 'utf8');
      return [...notebookPayloadPathsFromMarkdown(markdown)]
        .map((path) => readFileSync(join(notebookPath, path), 'utf8'))
        .join('\n');
    };
    await expect.poll(activeBlockText, { timeout: 30000 }).toContain('"stale": true');
    expect(activeBlockText()).toContain('"sourceFormula": "=BENCHLING_ONLY(A1)"');
    expect(activeBlockText()).toContain('"sourceRenderedValue": "42"');
    expect(activeBlockText()).toContain('"value": "8"');
    expect(readFileSync(zip)).toEqual(originalZip);
    await testInfo.attach('fidelity-after-input-edit', {
      body: await page.screenshot({ path: testInfo.outputPath('fidelity-after-input-edit.png') }),
      contentType: 'image/png',
    });
    await page.getByRole('button', { name: 'Close Notebook fidelity', exact: true }).click();
    await expect(page.locator('.ProseMirror:visible')).toHaveCount(0);
    await page.locator(notebookRowSelector).dblclick();
    await assertFigureAndResult(page, true);
    await expect(page.locator(notebookRowSelector)).toHaveAttribute('aria-selected', 'true');
    await closeAndVerifyExited(app);
    app = null;
    const markdownPath = join(notebookPath, markdownFiles[0]);
    const metadataPath = join(notebookPath, '.forge/notebook.json');
    const oldMetadata = readFileSync(metadataPath);
    const metadataMtime = statSync(metadataPath).mtimeMs;
    writeFileSync(
      markdownPath,
      `${readFileSync(markdownPath, 'utf8')}\nExternal source revision after close.\n`
    );
    const externalMtime = new Date(Date.now() + 2000);
    utimesSync(markdownPath, externalMtime, externalMtime);
    expect(readFileSync(metadataPath)).toEqual(oldMetadata);
    expect(statSync(metadataPath).mtimeMs).toBe(metadataMtime);
    const restarted = await launch(userData);
    app = restarted.app;
    page = restarted.page;
    const rootRow = page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`);
    if (!(await rootRow.isVisible())) await page.getByTestId('files-button').click();
    await expect(rootRow).toBeVisible();
    if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
    await page.locator(notebookRowSelector).dblclick();
    await expect(page.locator(notebookRowSelector)).toHaveAttribute('aria-selected', 'true');
    await assertFigureAndResult(page, true);
    await expect(page.locator('.ProseMirror:visible')).toContainText(
      'External source revision after close.'
    );
    await assertNotebookProvenance(page);
    await expect(page.locator('.ProseMirror [data-cell-position="0,0"]')).toContainText('8');
    expect(readFileSync(zip)).toEqual(originalZip);
    await testInfo.attach('fidelity-after-restart', {
      body: await page.screenshot({ path: testInfo.outputPath('fidelity-after-restart.png') }),
      contentType: 'image/png',
    });
  } catch (error) {
    if (app) {
      console.error(appLogs.get(app)?.join('').slice(-14000));
      const failedPage = app.windows()[0];
      if (failedPage) {
        const visibleText = await failedPage
          .locator('body')
          .innerText({ timeout: 3000 })
          .catch(() => 'The failed renderer was unavailable for text capture.');
        await testInfo.attach('fidelity-failure-visible-text', {
          body: visibleText,
          contentType: 'text/plain',
        });
        await failedPage
          .screenshot({ timeout: 5000 })
          .then((body) =>
            testInfo.attach('fidelity-failure-window', { body, contentType: 'image/png' })
          )
          .catch(() => undefined);
      }
    }
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
test('opens an optional real local ZIP notebook with one click after finalization finishes', async () => {
  const zip = process.env.DNAFORGE_BENCHLING_REGRESSION_ZIP;
  test.skip(!zip, 'Set DNAFORGE_BENCHLING_REGRESSION_ZIP to test a private local export.');
  if (!zip) return;
  test.setTimeout(300000);
  const sourceSha256 = createHash('sha256').update(readFileSync(zip)).digest('hex');
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'native-layout-corpus-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(userData);
    app = launched.app;
    const page = launched.page;
    await openImport(page, app, zip);
    await page.getByRole('button', { name: 'Create a new project', exact: true }).click();
    await page.getByRole('textbox', { name: 'Project name' }).fill('Local ZIP regression');
    await page.getByTestId('benchling-import-confirm-destination').click();
    const openNotebook = page.getByTestId('benchling-migration-open-workspace');
    await expect(openNotebook).toBeVisible({ timeout: 240000 });
    await expect(openNotebook).toHaveText('Open project');
    await expect(page.getByTestId('benchling-migration-backdrop')).not.toContainText(
      'Source preview requires the unchanged ZIP'
    );
    const openingStarted = Date.now();
    await openNotebook.click();
    await expect(page.getByRole('button', { name: 'Opening', exact: true })).toBeDisabled();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0, {
      timeout: 120000,
    });
    const run = await page.evaluate(
      async () =>
        (await window.electronAPI.benchlingMigration.getHistory()).find(
          (item) => item.run.displayName === 'Local ZIP regression'
        )?.run
    );
    if (!run) throw new Error('Local ZIP import has no run.');
    const detail = await page.evaluate(
      (id) => window.electronAPI.benchlingMigration.getHistoryDetail(id),
      run.id
    );
    expect(detail.report?.passed).toBe(true);
    expect(run.state).toBe('unlocked');
    await expect(page.locator('[data-entry-path][aria-selected="true"]').first()).toBeVisible();
    await expect(page.locator('.ProseMirror').first()).toBeVisible();
    await expect.poll(() => page.locator('.ProseMirror').first().innerText()).not.toBe('');
    const openingMs = Date.now() - openingStarted;
    console.log(`Open notebook rendered and selected after ${openingMs}ms with one click.`);
    expect(openingMs).toBeLessThan(20000);
    if (zip.endsWith('/suntag_export_2.zip')) {
      const workspace = await page.evaluate(async () => {
        const rows = await window.electronAPI.db.select<
          Array<{
            path: string;
          }>
        >('SELECT path FROM workspaces WHERE name=?', ['Local ZIP regression']);
        if (rows.length !== 1) throw new Error('Expected real-export workspace');
        return rows[0].path;
      });
      const target = bySource(workspace, 'seq_4ZZuucAo');
      if (target.placement.kind !== 'file') throw new Error('Expected real oligo candidate file');
      const targetPath = join(workspace, target.placement.relativePath);
      const targetBytes = readFileSync(targetPath);
      const rows = await readLimsEntityProjectionByStableObjectId(app, 'seq_4ZZuucAo');
      expect(rows).toHaveLength(1);
      expect(rows[0].kind).toBe('dna_sequence');
      await openLimsRegistry(page);
      await expandLimsRegistry(page);
      await page.getByTestId('lims-registry-search').fill('oPNC1192');
      await page.getByTestId(`lims-registry-row-${rows[0].id}`).click();
      await page.getByRole('button', { name: 'Review classification', exact: true }).click();
      const review = page.getByTestId('registry-classification-review');
      await expect(review).toContainText('Source suggests DNA oligo, used as primer.');
      await review.getByText(/Original export evidence/).click();
      await expect(review).toContainText('Redesigned forward primer');
      await page.screenshot({ path: test.info().outputPath('suntag-real-oligo-review.png') });
      await review.getByRole('radio', { name: 'Classify as DNA oligo', exact: true }).check();
      if (process.env.DNAFORGE_PROFILE_CLASSIFICATION) {
        await app.evaluate(async ({ ipcMain }) => {
          const { Session } = process.getBuiltinModule('node:inspector');
          const session = new Session();
          session.connect();
          (
            globalThis as {
              classificationProfiler?: typeof session;
            }
          ).classificationProfiler = session;
          await new Promise<void>((resolve, reject) =>
            session.post('Profiler.enable', (error) => (error ? reject(error) : resolve()))
          );
          await new Promise<void>((resolve, reject) =>
            session.post('Profiler.start', (error) => (error ? reject(error) : resolve()))
          );
          type Handler = (...args: unknown[]) => unknown;
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<string, Handler>;
            }
          )._invokeHandlers;
          const originals = new Map(handlers);
          const start = performance.now();
          const timings: Array<{
            channel: string;
            startMs: number;
            durationMs: number;
          }> = [];
          for (const [channel, handler] of originals) {
            handlers.set(channel, async (...args) => {
              const called = performance.now();
              try {
                return await handler(...args);
              } finally {
                timings.push({
                  channel,
                  startMs: called - start,
                  durationMs: performance.now() - called,
                });
              }
            });
          }
          (
            globalThis as {
              classificationIpcProfile?: () => typeof timings;
            }
          ).classificationIpcProfile = () => {
            for (const [channel, handler] of originals) handlers.set(channel, handler);
            return timings;
          };
        });
      }
      const savingStarted = Date.now();
      await review.getByRole('button', { name: 'Save choice', exact: true }).click();
      await expect(review).toHaveCount(0);
      await expect(
        page.getByTestId(`lims-registry-row-${rows[0].id}`).getByText('oligo', { exact: true })
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.electronAPI.db.select<
              Array<{
                n: number;
              }>
            >('SELECT count(*) AS n FROM native_catalog_publication_outbox', [])
          )
        )
        .toEqual([{ n: 0 }]);
      const savingMs = Date.now() - savingStarted;
      console.log(`Real Suntag classification saved and displayed after ${savingMs}ms.`);
      if (process.env.DNAFORGE_PROFILE_CLASSIFICATION) {
        const profile = await app.evaluate(async () => {
          const session = (
            globalThis as {
              classificationProfiler?: import('node:inspector').Session;
            }
          ).classificationProfiler;
          if (!session) throw new Error('Expected active classification profiler.');
          try {
            return await new Promise<string>((resolve, reject) =>
              session.post('Profiler.stop', (error, result) =>
                error ? reject(error) : resolve(JSON.stringify(result.profile))
              )
            );
          } finally {
            session.disconnect();
            delete (
              globalThis as {
                classificationProfiler?: typeof session;
              }
            ).classificationProfiler;
          }
        });
        writeFileSync(test.info().outputPath('classification.cpuprofile'), profile);
        const timings = await app.evaluate(() => {
          const target = globalThis as {
            classificationIpcProfile?: () => unknown;
          };
          const result = target.classificationIpcProfile?.();
          delete target.classificationIpcProfile;
          return result;
        });
        writeFileSync(
          test.info().outputPath('classification-ipc-timing.json'),
          JSON.stringify(timings, null, 2)
        );
      }
      expect(savingMs).toBeLessThan(5000);
      expect(bySource(workspace, 'seq_4ZZuucAo').lims?.kind).toBe('oligo');
      const applied = await readLimsEntityProjectionById(app, rows[0].id);
      expect(applied).toHaveLength(1);
      expect(applied[0]).toMatchObject({ kind: 'oligo', registryId: rows[0].registryId });
      expect(readFileSync(targetPath)).toEqual(targetBytes);
      await page.screenshot({ path: test.info().outputPath('suntag-real-oligo-applied.png') });
    }
    expect(createHash('sha256').update(readFileSync(zip)).digest('hex')).toBe(sourceSha256);
    if (process.env.DNAFORGE_BENCHLING_MIGRATION_TIMING === '1') {
      const timings = (appLogs.get(app)?.join('') ?? '')
        .split('\n')
        .filter((line) => line.includes('[benchling-local-bundle-timing]'))
        .join('\n');
      await test.info().attach('real-export-phase-timings', {
        body: timings,
        contentType: 'text/plain',
      });
    }
  } catch (error) {
    if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
    if (app) {
      const page = app.windows()[0];
      if (page) {
        const runningApp = app;
        const persisted = await Promise.race([
          Promise.all([
            readLimsEntityProjectionByStableObjectId(runningApp, 'seq_4ZZuucAo'),
            page.evaluate(() =>
              window.electronAPI.db.select('SELECT * FROM native_catalog_publication_outbox', [])
            ),
          ]).then(([entity, pending]) => ({ entity, pending })),
          new Promise<string>((resolve) =>
            setTimeout(() => resolve('Database diagnostic timed out'), 2000)
          ),
        ]).catch(String);
        console.error('Real-export saved state:', persisted);
        const body = await page.locator('body').innerText({ timeout: 5000 }).catch(String);
        console.error('Real-export failure DOM:', body);
        await test.info().attach('real-export-failure-dom', { body, contentType: 'text/plain' });
        await page
          .screenshot({ timeout: 5000 })
          .then((body) =>
            test.info().attach('real-export-failure-window', { body, contentType: 'image/png' })
          )
          .catch(() => undefined);
      }
    }
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
test('adopts an ordinary workspace, preserves dirty files, opens native rows, and verifies external source', async () => {
  test.setTimeout(180000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'native-layout-v2-'));
  const workspace = join(root, 'Ordinary lab');
  const userData = join(root, 'profile');
  mkdirSync(userData);
  seedOrdinaryNativeWorkspace(workspace, true);
  const zip = writeNativeLayoutExport(root);
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(userData);
    app = launched.app;
    let page = launched.page;
    const snapshotWorkspaceUuid = '41eb904a-40c8-49a5-81cc-4fed033bb140';
    await page.evaluate(
      async ({ workspace, uuid }) => {
        await window.electronAPI.db.execute(
          'INSERT INTO workspaces (name, path, repo_uuid, created_at) VALUES (?, ?, ?, ?)',
          ['Ordinary lab', workspace, uuid, Date.now()]
        );
      },
      { workspace, uuid: snapshotWorkspaceUuid }
    );
    const workspaceId = await mount(page, workspace);
    expect(existsSync(join(workspace, '.dnaforge/migration/migration.sqlite'))).toBe(false);
    const before = gitAt(workspace, 'rev-parse', 'HEAD');
    const stagedBefore = gitAt(workspace, 'diff', '--cached', '--', 'staged.txt');
    await openImport(page, app, zip);
    const picker = page.getByTestId('benchling-import-destination-step');
    const choice = picker.getByRole('radio', { name: /Ordinary lab/ });
    await expect(choice).toBeChecked();
    await expect(picker).toContainText('2');
    await importUntilComplete(page);
    expect(gitAt(workspace, 'diff', '--cached', '--', 'staged.txt')).toBe(stagedBefore);
    expect(readFileSync(join(workspace, 'staged.txt'), 'utf8')).toBe('unrelated staged edit');
    expect(readFileSync(join(workspace, 'unstaged.txt'), 'utf8')).toBe('unrelated unstaged edit');
    const committed = gitAt(workspace, 'diff', '--name-only', before, 'HEAD').split('\n');
    expect(committed).not.toContain('staged.txt');
    expect(committed).not.toContain('unstaged.txt');
    expect(readFileSync(join(workspace, 'Yeast/Collision.gb'), 'utf8')).toBe(
      'unmanaged unrelated file'
    );
    expect(bySource(workspace, 'seq_V2YEN1').placement).toEqual({
      kind: 'file',
      relativePath: 'Yeast/YEN1.gb',
      fileKind: 'genbank',
    });
    expect(bySource(workspace, 'seq_V2EXACT')).toMatchObject({
      id: 'native-exact',
      name: 'Keep my native name',
      sourceIdentities: [{ bindingKind: 'reviewed' }],
    });
    expect(bySource(workspace, 'seq_V2CHANGED')).toMatchObject({
      name: 'Changed provider name',
      lims: { fields: { sequence: { bases: 'TTGGCC' } } },
    });
    const siblings = readdirSync(join(workspace, 'Yeast')).filter((name) =>
      name.startsWith('Same')
    );
    expect(siblings).toHaveLength(2);
    expect(siblings).toContain('Same.gb');
    expect(siblings.filter((name) => /^Same--seq_V2SAME[12]\.gb$/u.test(name))).toHaveLength(1);
    expect(existsSync(join(workspace, 'Benchling Imports'))).toBe(false);
    expect(existsSync(join(workspace, 'Folders'))).toBe(false);
    expect(existsSync(join(workspace, '.dnaforge/migration/archive'))).toBe(false);
    for (const id of ['bfi_V2STRAIN', 'seq_V2EMPTY'])
      expect(bySource(workspace, id).placement.kind).toBe('catalog-record');
    const shared = bySource(workspace, 'seq_V2SHARED');
    const portable = parseNativeWorkspaceManifest(
      readFileSync(join(workspace, '.forge/catalog.json'), 'utf8')
    );
    expect(
      portable.links.filter((link) => link.targetId === shared.id && link.relation === 'contains')
    ).toHaveLength(2);
    const history = await page.evaluate(async () =>
      window.electronAPI.benchlingMigration.getHistory()
    );
    expect(history).toHaveLength(1);
    const entry = history[0];
    if (!entry) throw new Error('Adopted import has no history.');
    const actionPaths = readdirSync(join(workspace, '.dnaforge/migration/actions')).filter((name) =>
      name.endsWith('.json')
    );
    expect(actionPaths).toHaveLength(1);
    const action = JSON.parse(
      readFileSync(join(workspace, '.dnaforge/migration/actions', actionPaths[0]), 'utf8')
    );
    expect(action.workspace.workspaceDbId).toBe(workspaceId);
    expect(entry.run.state).toBe('unlocked');
    await expect(page.getByText('ZIP verification failed', { exact: true })).toHaveCount(0);
    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    const rootRow = page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`);
    await expect(rootRow).toBeVisible();
    await expect(rootRow).toHaveAttribute('aria-expanded', 'true');
    const notebookImage = page.locator('.ProseMirror img[alt="Native attachment"]').first();
    await expect(notebookImage).toBeVisible();
    await expect
      .poll(() =>
        notebookImage.evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
        )
      )
      .toBe(true);
    const yeast = page.locator(`[data-entry-path=${JSON.stringify(join(workspace, 'Yeast'))}]`);
    if ((await yeast.getAttribute('aria-expanded')) !== 'true') await yeast.click();
    const strain = bySource(workspace, 'bfi_V2STRAIN');
    const emptyId = await page.evaluate(async () => {
      const rows = await window.electronAPI.db.select<
        Array<{
          entity_id: string;
        }>
      >('SELECT entity_id FROM catalog_provider_bindings WHERE stable_object_id = ?', [
        'seq_V2EMPTY',
      ]);
      return rows[0].entity_id;
    });
    await page.locator(`[data-entry-id=${JSON.stringify(`catalog:${emptyId}`)}]`).dblclick();
    await expect(page.getByTestId('lims-registry-preview')).toHaveAttribute(
      'data-entity-id',
      emptyId
    );
    await page.getByTestId('files-button').click();
    const strainId = await page.evaluate(async (input) => {
      const rows = await window.electronAPI.db.select<
        Array<{
          entity_id: string;
        }>
      >('SELECT entity_id FROM catalog_provider_bindings WHERE stable_object_id = ?', [input]);
      return rows[0].entity_id;
    }, 'bfi_V2STRAIN');
    const strainRow = page.locator(`[data-entry-id=${JSON.stringify(`catalog:${strainId}`)}]`);
    await strainRow.dblclick();
    await expect(page.getByTestId('lims-registry-preview')).toHaveAttribute(
      'data-entity-id',
      strainId
    );
    await page.getByTestId('lims-registry-view-original-source').click();
    await expect(page.getByTestId('original-provider-source-text')).toBeVisible();
    await page.getByRole('button', { name: 'Close original source' }).click();
    const source = { workspaceId, entityId: strainId, sourceRecordId: 'bfi_V2STRAIN' };
    const original = await page.evaluate(
      async (request) => window.electronAPI.benchlingMigration.viewExternalSource(request),
      source
    );
    expect(original.status).toBe('ready');
    renameSync(zip, `${zip}.moved`);
    expect(
      (
        await page.evaluate(
          async (request) => window.electronAPI.benchlingMigration.viewExternalSource(request),
          source
        )
      ).status
    ).toBe('source_unavailable');
    await page.getByTestId('lims-registry-view-original-source').click();
    await expect(page.getByTestId('original-provider-source-source_unavailable')).toBeVisible();
    await expect(page.getByTestId('original-provider-source-text')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close original source' }).click();
    writeFileSync(zip, 'different bytes at the original path');
    expect(
      (
        await page.evaluate(
          async (request) => window.electronAPI.benchlingMigration.viewExternalSource(request),
          source
        )
      ).status
    ).toBe('source_changed');
    await page.getByTestId('lims-registry-view-original-source').click();
    await expect(page.getByTestId('original-provider-source-source_changed')).toBeVisible();
    await page.getByRole('button', { name: 'Close original source' }).click();
    const beforeMove = bySource(workspace, 'seq_V2YEN1');
    const movedPath = join(workspace, 'Other/Renamed YEN1.gb');
    await page.evaluate(
      async (request) => window.electronAPI.workspace.relocateEntityFile(request),
      {
        workspaceRoot: workspace,
        oldPath: join(workspace, 'Yeast/YEN1.gb'),
        newPath: movedPath,
      }
    );
    expect(bySource(workspace, 'seq_V2YEN1')).toMatchObject({
      id: beforeMove.id,
      placement: { kind: 'file', relativePath: 'Other/Renamed YEN1.gb' },
    });
    await closeAndVerifyExited(app);
    app = null;
    const restarted = await launch(userData);
    app = restarted.app;
    page = restarted.page;
    await mount(page, workspace);
    expect(bySource(workspace, 'bfi_V2STRAIN').id).toBe(strain.id);
    const afterHistory = await page.evaluate(async () =>
      window.electronAPI.benchlingMigration.getHistory()
    );
    expect(afterHistory.filter((item) => item.run.id === entry.run.id)).toHaveLength(1);
    expect(bySource(workspace, 'seq_V2YEN1').id).toBe(beforeMove.id);
    await page.evaluate(async (root) => {
      await (
        window.__test as typeof window.__test & {
          waitForWorkspaceReconcileIdle(root: string): Promise<void>;
        }
      ).waitForWorkspaceReconcileIdle(root);
    }, workspace);
    const snapshot = await app.evaluate(
      (_electron, uuid) =>
        (
          globalThis as unknown as {
            __waypointTest: MigrationTestBridge;
          }
        ).__waypointTest.buildWorkspaceSyncSnapshot(uuid),
      snapshotWorkspaceUuid
    );
    const snapshotPaths = snapshot.bundle.files.map((file) => file.relativePath);
    expect(snapshotPaths).toContain('.forge/catalog.json');
    expect(snapshotPaths).toContain('Other/Renamed YEN1.gb');
    expect(snapshotPaths.some((path) => path.includes('/assets/') && path.endsWith('.png'))).toBe(
      true
    );
    expect(
      snapshotPaths.some((path) =>
        /(?:\.sqlite|\.db|\.dnaforge\/migration|rollback|projection-staging|\.tmp$)/.test(path)
      )
    ).toBe(false);
    expect(JSON.stringify(snapshot.bundle)).not.toContain(root);
    await closeAndVerifyExited(app);
    app = null;
    const copiedWorkspace = join(root, 'Copied lab');
    cpSync(workspace, copiedWorkspace, {
      recursive: true,
      filter: (path) => path !== join(workspace, '.git') && path !== join(workspace, '.dnaforge'),
    });
    const copiedProfile = join(root, 'copied-profile');
    mkdirSync(copiedProfile);
    const fresh = await launch(copiedProfile);
    app = fresh.app;
    page = fresh.page;
    await mount(page, copiedWorkspace);
    await page.evaluate(async (root) => {
      const bridge = window.__test as typeof window.__test & {
        waitForWorkspaceReconcileIdle(root: string): Promise<void>;
        reconcileWorkspaceRootForTest(root: string): Promise<unknown>;
      };
      await bridge.waitForWorkspaceReconcileIdle(root);
      return bridge.reconcileWorkspaceRootForTest(root);
    }, copiedWorkspace);
    expect(bySource(copiedWorkspace, 'seq_V2YEN1')).toMatchObject({
      id: beforeMove.id,
      placement: { relativePath: 'Other/Renamed YEN1.gb' },
    });
    expect(bySource(copiedWorkspace, 'bfi_V2STRAIN').id).toBe(strain.id);
    await expect
      .poll(
        async () => {
          const reconstructed = await page.evaluate(async () =>
            window.electronAPI.db.select<
              Array<{
                stable_object_id: string;
              }>
            >('SELECT stable_object_id FROM catalog_provider_bindings ORDER BY stable_object_id')
          );
          return reconstructed.map((binding) => binding.stable_object_id);
        },
        { timeout: 15000 }
      )
      .toEqual(expect.arrayContaining(['seq_V2YEN1', 'bfi_V2STRAIN', 'seq_V2EMPTY']));
    expect(await page.evaluate(() => window.electronAPI.benchlingMigration.getHistory())).toEqual(
      []
    );
    await closeAndVerifyExited(app);
    app = null;
    const syncProfile = join(root, 'sync-profile');
    mkdirSync(syncProfile);
    const synced = await launch(syncProfile);
    app = synced.app;
    page = synced.page;
    const restoredPath = await app.evaluate(
      (_electron, input) =>
        (
          globalThis as unknown as {
            __waypointTest: MigrationTestBridge;
          }
        ).__waypointTest.restoreWorkspaceSyncSnapshot(input.bundle, input.managedRoot),
      { bundle: snapshot.bundle, managedRoot: join(root, 'sync-restores') }
    );
    await mount(page, restoredPath);
    await page.evaluate(async (root) => {
      const bridge = window.__test as typeof window.__test & {
        waitForWorkspaceReconcileIdle(root: string): Promise<void>;
        reconcileWorkspaceRootForTest(root: string): Promise<unknown>;
      };
      await bridge.waitForWorkspaceReconcileIdle(root);
      await bridge.reconcileWorkspaceRootForTest(root);
    }, restoredPath);
    expect(bySource(restoredPath, 'seq_V2YEN1')).toMatchObject({
      id: beforeMove.id,
      placement: { relativePath: 'Other/Renamed YEN1.gb' },
    });
    expect(bySource(restoredPath, 'bfi_V2STRAIN').id).toBe(strain.id);
    expect(readFileSync(join(restoredPath, 'Other/Renamed YEN1.gb'), 'utf8')).toContain('ACGTACGT');
    const restoredBindings = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          stable_object_id: string;
        }>
      >('SELECT stable_object_id FROM catalog_provider_bindings')
    );
    expect(restoredBindings.map((binding) => binding.stable_object_id)).toEqual(
      expect.arrayContaining(['seq_V2YEN1', 'bfi_V2STRAIN', 'seq_V2EMPTY'])
    );
    expect(await page.evaluate(() => window.electronAPI.benchlingMigration.getHistory())).toEqual(
      []
    );
    expect(existsSync(join(restoredPath, '.dnaforge/migration'))).toBe(false);
  } catch (error) {
    console.error('Native layout journey failed:', error);
    if (app) {
      console.error(appLogs.get(app)?.join('').slice(-14000));
      const window = app.windows()[0];
      if (window) {
        console.error('Visible UI:', await window.locator('body').innerText());
        console.error(
          'Images:',
          await window.locator('img').evaluateAll((images) =>
            images.map((image) => ({
              src: image.getAttribute('src'),
              alt: image.getAttribute('alt'),
            }))
          )
        );
        await test
          .info()
          .attach('failed-window', { body: await window.screenshot(), contentType: 'image/png' });
      }
      const notebook = join(workspace, 'Yeast/Growth protocol');
      if (existsSync(notebook)) {
        console.error('Notebook files:', readdirSync(notebook));
        console.error(
          'Notebook metadata:',
          readFileSync(join(notebook, '.forge/notebook.json'), 'utf8').slice(0, 5000)
        );
      }
    }
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
test('imports a separate exact match and applies one incoming-version policy to two native records', async () => {
  test.setTimeout(120000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'native-layout-decisions-'));
  const workspace = join(root, 'Decisions lab');
  const userData = join(root, 'profile');
  mkdirSync(userData);
  seedOrdinaryNativeWorkspace(workspace, true);
  const zip = writeNativeZip(root, 'Decisions.zip', [
    {
      path: 'Registry/Keep my native name (seq_V2EXACT).gb',
      bytes: genbank('seq_V2EXACT', 'AACCGG'),
    },
    {
      path: 'Registry/Equal provider name (seq_V2EQUAL).gb',
      bytes: genbank('seq_V2EQUAL', 'ATGCATGC'),
    },
    {
      path: 'Registry/Changed provider name (seq_V2CHANGED).gb',
      bytes: genbank('seq_V2CHANGED', 'CCGGAATT'),
    },
    { path: 'Other/New arrival (seq_V2NEW001).gb', bytes: genbank('seq_V2NEW001', 'GATTACAG') },
  ]);
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(userData);
    app = launched.app;
    const page = launched.page;
    await mount(page, workspace);
    await openImport(page, app, zip);
    await page.getByRole('radio', { name: /Decisions lab/ }).check();
    expect(await importUntilComplete(page, { exact: 'separate', versions: 'incoming' })).toEqual({
      exact: 1,
      versions: 1,
      structural: 0,
    });
    const separate = bySource(workspace, 'seq_V2EXACT');
    expect(separate.id).not.toBe('native-exact');
    expect(separate.placement.kind).toBe('file');
    expect(
      manifestEntities(workspace).find((entity) => entity.id === 'native-exact')
    ).toMatchObject({
      name: 'Keep my native name',
      lims: { fields: { sequence: { bases: 'AACCGG' } } },
    });
    expect(bySource(workspace, 'seq_V2EQUAL')).toMatchObject({
      id: 'provider-equal',
      lims: { fields: { sequence: { bases: 'ATGCATGC' } } },
    });
    expect(bySource(workspace, 'seq_V2CHANGED')).toMatchObject({
      id: 'provider-changed',
      lims: { fields: { sequence: { bases: 'CCGGAATT' } } },
    });
    expect(bySource(workspace, 'seq_V2NEW001').placement).toMatchObject({
      kind: 'file',
      relativePath: 'Other/New arrival.gb',
    });
    const report = await page.evaluate(async () => {
      const history = await window.electronAPI.benchlingMigration.getHistory();
      return (await window.electronAPI.benchlingMigration.getHistoryDetail(history[0].run.id))
        .report;
    });
    expect(report).toMatchObject({
      nativeImport: { providerVersions: { policy: 'use_incoming', affectedCount: 2 } },
    });
    const beforeRetry = JSON.stringify(
      manifestEntities(workspace).map((entity) => [entity.id, entity.placement])
    );
    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
    await openImport(page, app, zip);
    expect(await importUntilComplete(page)).toEqual({ exact: 0, versions: 0, structural: 0 });
    expect(
      JSON.stringify(manifestEntities(workspace).map((entity) => [entity.id, entity.placement]))
    ).toBe(beforeRetry);
  } catch (error) {
    if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
for (const policy of [
  'rename',
  'replace',
  'cancel',
  'failed-replace',
  'concurrent-replace',
] as const) {
  test(`handles a file-versus-folder conflict with ${policy}`, async () => {
    test.setTimeout(90000);
    mkdirSync(TEST_ROOT, { recursive: true });
    const root = mkdtempSync(join(TEST_ROOT, 'native-layout-structural-'));
    const workspace = join(root, 'Structural lab');
    const userData = join(root, 'profile');
    mkdirSync(userData);
    seedOrdinaryNativeWorkspace(workspace, true);
    const preimage = Buffer.from('User-owned parent file\nExact preimage\u0000');
    writeFileSync(join(workspace, 'DNA'), preimage);
    const beforeNames = readdirSync(workspace)
      .filter((name) => !name.startsWith('.'))
      .sort();
    const zip = writeNativeZip(root, 'Structural.zip', [
      { path: 'DNA/Sub/One (seq_STRUCT001).gb', bytes: genbank('seq_STRUCT001', 'ACGTACGT') },
      { path: 'DNA/Sub/Two (seq_STRUCT002).gb', bytes: genbank('seq_STRUCT002', 'GCGCATAT') },
    ]);
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch(userData);
      app = launched.app;
      const page = launched.page;
      await mount(page, workspace);
      if (policy === 'concurrent-replace') {
        await app.evaluate((_electron, workspace) => {
          (
            globalThis as unknown as {
              __waypointTest: MigrationTestBridge;
            }
          ).__waypointTest.pauseMigrationAtJournalState(workspace, 'installed');
        }, workspace);
      }
      if (policy === 'failed-replace') {
        await app.evaluate(({ BrowserWindow }) => {
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          const send = contents.send.bind(contents);
          contents.send = (channel, ...args) => {
            if (channel === 'benchling-migration:render-validation-request')
              throw new Error('Injected renderer delivery failure after displacement.');
            send(channel, ...args);
          };
        });
      }
      await openImport(page, app, zip);
      await page.getByRole('radio', { name: /Structural lab/ }).check();
      if (policy === 'cancel') {
        await page.getByTestId('benchling-import-confirm-destination').click();
        await page.getByRole('button', { name: 'Cancel import', exact: true }).click();
        await expect
          .poll(async () => {
            const history = await page.evaluate(() =>
              window.electronAPI.benchlingMigration.getHistory()
            );
            return history[0]?.run.linkedItemRecovery?.state;
          })
          .toBe('failed');
      } else if (policy === 'concurrent-replace') {
        const importing = importUntilComplete(page, { structural: 'replace' }).then(
          () => null,
          (error: unknown) => error
        );
        await expect
          .poll(() =>
            app!.evaluate(() =>
              (
                globalThis as unknown as {
                  __waypointTest: MigrationTestBridge;
                }
              ).__waypointTest.migrationJournalBarrierHit()
            )
          )
          .toBe(true);
        const concurrentBytes = genbank('USER_EDIT', 'GGGGAAAACCCC');
        writeFileSync(join(workspace, 'DNA/Sub/One.gb'), concurrentBytes);
        await app.evaluate(() =>
          (
            globalThis as unknown as {
              __waypointTest: MigrationTestBridge;
            }
          ).__waypointTest.releaseMigrationJournalBarrier()
        );
        expect(await importing).toBeInstanceOf(Error);
        expect(readFileSync(join(workspace, 'DNA/Sub/One.gb'), 'utf8')).toBe(concurrentBytes);
        const journalDir = join(workspace, '.dnaforge/migration/actions');
        const journal = JSON.parse(
          readFileSync(
            join(journalDir, readdirSync(journalDir).find((name) => name.endsWith('.json'))!),
            'utf8'
          )
        );
        const displaced = journal.allocations.find(
          (allocation: {
            rollback: {
              kind: string;
            };
          }) => allocation.rollback.kind === 'displaced'
        );
        expect(displaced).toBeDefined();
        expect(readFileSync(join(workspace, displaced.rollback.backupRelativePath))).toEqual(
          preimage
        );
      } else if (policy === 'failed-replace') {
        await expect(importUntilComplete(page, { structural: 'replace' })).rejects.toThrow(
          'validation'
        );
      } else {
        expect(await importUntilComplete(page, { structural: policy })).toEqual({
          exact: 0,
          versions: 0,
          structural: 1,
        });
        const one = bySource(workspace, 'seq_STRUCT001');
        const two = bySource(workspace, 'seq_STRUCT002');
        if (one.placement.kind !== 'file' || two.placement.kind !== 'file')
          throw new Error('Expected direct native files.');
        const parent = one.placement.relativePath.split('/')[0];
        expect(two.placement.relativePath.split('/')[0]).toBe(parent);
        expect(readFileSync(join(workspace, one.placement.relativePath), 'utf8')).toContain(
          'ACGTACGT'
        );
        if (policy === 'replace') expect(parent).toBe('DNA');
        else expect(parent).toMatch(/^DNA--/);
      }
      if (policy !== 'replace' && policy !== 'concurrent-replace')
        expect(readFileSync(join(workspace, 'DNA'))).toEqual(preimage);
      if (policy === 'cancel' || policy === 'failed-replace') {
        expect(
          readdirSync(workspace)
            .filter((name) => !name.startsWith('.'))
            .sort()
        ).toEqual(beforeNames);
        expect(
          manifestEntities(workspace).some((entity) =>
            entity.sourceIdentities?.some((source) => source.stableObjectId === 'seq_STRUCT001')
          )
        ).toBe(false);
      }
      expect(readFileSync(join(workspace, 'staged.txt'), 'utf8')).toBe('unrelated staged edit');
    } catch (error) {
      if (app) console.error(appLogs.get(app)?.join('').slice(-9000));
      throw error;
    } finally {
      if (app) await closeAndVerifyExited(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
test('rejects a local scientific edit made before Use incoming', async () => {
  test.setTimeout(90000);
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, 'native-layout-cas-'));
  const workspace = join(root, 'CAS lab');
  const userData = join(root, 'profile');
  mkdirSync(userData);
  seedOrdinaryNativeWorkspace(workspace, true);
  const manifest = parseNativeWorkspaceManifest(
    readFileSync(join(workspace, '.forge/catalog.json'), 'utf8')
  );
  if (manifest.schema !== 'dnaforge.native-workspace-manifest.v2')
    throw new Error('Expected native fixture');
  const native = manifest.entities.find((entity) => entity.id === 'provider-changed')!;
  native.placement = { kind: 'file', relativePath: 'Existing.gb', fileKind: 'genbank' };
  if (!native.lims) throw new Error('Expected a registered sequence fixture');
  const original = genbank('seq_V2CHANGED', 'TTGGCC');
  const originalHash = `sha256:${createHash('sha256').update(original).digest('hex')}`;
  native.lims.fields.sequence = {
    mode: 'file',
    relPath: 'Existing.gb',
    pathBase: 'workspace',
    length: 6,
    topology: 'linear',
    contentHash: originalHash,
    fileContentHash: originalHash,
    normalizedSequenceHash: `sha256:${createHash('sha256').update('TTGGCC').digest('hex')}`,
    sourceFormat: 'genbank',
  };
  writeFileSync(join(workspace, '.forge/catalog.json'), JSON.stringify(manifest));
  writeFileSync(join(workspace, 'Existing.gb'), original);
  const zip = writeNativeZip(root, 'Incoming.zip', [
    { path: 'Incoming (seq_V2CHANGED).gb', bytes: genbank('seq_V2CHANGED', 'CCGGAATT') },
  ]);
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(userData);
    app = launched.app;
    const page = launched.page;
    await mount(page, workspace);
    await openImport(page, app, zip);
    await page.getByRole('radio', { name: /CAS lab/ }).check();
    await page.getByTestId('benchling-import-confirm-destination').click();
    const incoming = page.getByRole('button', { name: 'Use incoming versions', exact: true });
    await expect(incoming).toBeVisible();
    const userEdit = genbank('USER_EDIT', 'GGGGAAAACCCC');
    writeFileSync(join(workspace, 'Existing.gb'), userEdit);
    await incoming.click();
    await expect
      .poll(async () => {
        const history = await page.evaluate(() =>
          window.electronAPI.benchlingMigration.getHistory()
        );
        return history[0]?.run.linkedItemRecovery?.state;
      })
      .toBe('failed');
    expect(readFileSync(join(workspace, 'Existing.gb'), 'utf8')).toBe(userEdit);
    expect(bySource(workspace, 'seq_V2CHANGED').id).toBe('provider-changed');
  } catch (error) {
    if (app) console.error(appLogs.get(app)?.join('').slice(-12000));
    throw error;
  } finally {
    if (app) await closeAndVerifyExited(app);
    rmSync(root, { recursive: true, force: true });
  }
});
for (const state of [
  'reserved',
  'staged',
  'installed',
  'catalog_committed',
  'manifest_committed',
  'complete',
] as const) {
  test(`recovers a real process crash at the ${state} journal boundary`, async () => {
    test.setTimeout(90000);
    mkdirSync(TEST_ROOT, { recursive: true });
    const root = mkdtempSync(join(TEST_ROOT, 'native-layout-crash-'));
    const workspace = join(root, 'Crash lab');
    const userData = join(root, 'profile');
    mkdirSync(userData);
    seedOrdinaryNativeWorkspace(workspace, true);
    const zip = writeNativeZip(root, 'Crash.zip', [
      { path: 'Yeast/YEN1 (seq_CRASH001).gb', bytes: genbank('seq_CRASH001', 'ACGTACGT') },
      ...Array.from({ length: 11 }, (_, index) => ({
        path: `Yeast/Batch ${index + 2} (seq_BATCH${index + 2}).gb`,
        bytes: genbank(`seq_BATCH${index + 2}`, 'GGCCTTAA'),
      })),
    ]);
    let app: ElectronApplication | null = null;
    try {
      let launched = await launch(userData);
      app = launched.app;
      await mount(launched.page, workspace);
      await app.evaluate(
        (_electron, input) => {
          (
            globalThis as unknown as {
              __waypointTest: MigrationTestBridge;
            }
          ).__waypointTest.pauseMigrationAtJournalState(input.workspace, input.state);
        },
        { workspace, state }
      );
      await openImport(launched.page, app, zip);
      await launched.page.getByRole('radio', { name: /Crash lab/ }).check();
      await launched.page.getByTestId('benchling-import-confirm-destination').click();
      await expect
        .poll(async () => {
          try {
            return await app!.evaluate(() =>
              (
                globalThis as unknown as {
                  __waypointTest: MigrationTestBridge;
                }
              ).__waypointTest.migrationJournalBarrierHit()
            );
          } catch (error) {
            if (app!.process().exitCode !== null || app!.process().signalCode !== null) throw error;
            if ((error as Error).message.includes('Execution context was destroyed')) return false;
            throw error;
          }
        })
        .toBe(true);
      const journalDir = join(workspace, '.dnaforge/migration/actions');
      const journals = readdirSync(journalDir).filter((name) => name.endsWith('.json'));
      expect(journals).toHaveLength(1);
      const before = JSON.parse(readFileSync(join(journalDir, journals[0]), 'utf8'));
      expect(before.allocations).toHaveLength(12);
      expect(
        before.allocations.some(
          (allocation: { installState: string }) => allocation.installState === state
        )
      ).toBe(true);
      await app.evaluate(() =>
        (
          globalThis as unknown as {
            __waypointTest: MigrationTestBridge;
          }
        ).__waypointTest.stopSidecarBeforeCrashTest()
      );
      const process = app.process();
      process.kill('SIGKILL');
      await expect.poll(() => process.exitCode !== null || process.signalCode !== null).toBe(true);
      app = null;
      launched = await launch(userData);
      app = launched.app;
      await mount(launched.page, workspace);
      await expect
        .poll(
          async () => {
            const history = await launched.page.evaluate(() =>
              window.electronAPI.benchlingMigration.getHistory()
            );
            const recovery = history[0]?.run.linkedItemRecovery;
            if (recovery?.state === 'failed')
              throw new Error(`Restart recovery failed: ${JSON.stringify(recovery)}`);
            return recovery?.state;
          },
          { timeout: 30000 }
        )
        .toBe('completed');
      const after = JSON.parse(readFileSync(join(journalDir, journals[0]), 'utf8'));
      expect(after.actionId).toBe(before.actionId);
      expect(
        after.allocations.map(
          (allocation: {
            destinationEntityId: string;
            destination: unknown;
            installState: string;
          }) => [allocation.destinationEntityId, allocation.destination, allocation.installState]
        )
      ).toEqual(
        before.allocations.map(
          (allocation: { destinationEntityId: string; destination: unknown }) => [
            allocation.destinationEntityId,
            allocation.destination,
            'complete',
          ]
        )
      );
      expect(bySource(workspace, 'seq_CRASH001').placement).toMatchObject({
        kind: 'file',
        relativePath: 'Yeast/YEN1.gb',
      });
      expect(readFileSync(join(workspace, 'Yeast/YEN1.gb'), 'utf8')).toContain('ACGTACGT');
      for (let index = 2; index <= 12; index += 1) {
        expect(bySource(workspace, `seq_BATCH${index}`).placement).toMatchObject({
          kind: 'file',
          relativePath: `Yeast/Batch ${index}.gb`,
        });
        expect(readFileSync(join(workspace, `Yeast/Batch ${index}.gb`), 'utf8')).toContain(
          'GGCCTTAA'
        );
      }
      expect(readFileSync(join(workspace, 'staged.txt'), 'utf8')).toBe('unrelated staged edit');
      expect(gitAt(workspace, 'diff', '--cached', '--name-only')).toBe('staged.txt');
    } catch (error) {
      if (app) console.error(appLogs.get(app)?.join('').slice(-18000));
      throw error;
    } finally {
      if (app) await closeAndVerifyExited(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
for (const managedGit of [false, true]) {
  test(`imports into ${managedGit ? 'null-UUID Git' : 'non-Git'} workspace and rejects a busy destination`, async () => {
    test.setTimeout(120000);
    mkdirSync(TEST_ROOT, { recursive: true });
    const root = mkdtempSync(join(TEST_ROOT, 'native-layout-eligibility-'));
    const workspace = join(root, 'Existing lab');
    const userData = join(root, 'profile');
    mkdirSync(userData);
    seedOrdinaryNativeWorkspace(workspace, managedGit);
    const zip = writeNativeZip(root, 'Small.zip', [
      { path: 'Yeast/YEN1 (seq_V2MINIMAL).gb', bytes: genbank('seq_V2MINIMAL', 'ACGTACGT') },
    ]);
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch(userData);
      app = launched.app;
      const page = launched.page;
      const workspaceId = await mount(page, workspace);
      await page.evaluate(async (id) => {
        await window.electronAPI.db.execute('UPDATE workspaces SET repo_uuid = NULL WHERE id = ?', [
          id,
        ]);
      }, workspaceId);
      await expect
        .poll(async () => {
          const idle = await page.evaluate(
            async (archivePath) =>
              window.electronAPI.benchlingMigration.surveyImportDestinations({ archivePath }),
            zip
          );
          return idle.candidates.some((candidate) => candidate.workspaceDbId === workspaceId);
        })
        .toBe(true);
      if (!managedGit) {
        const assertRejected = async (reason: RegExp) => {
          const survey = await page.evaluate(
            async (archivePath) =>
              window.electronAPI.benchlingMigration.surveyImportDestinations({ archivePath }),
            zip
          );
          expect(
            survey.candidates.some((candidate) => candidate.workspaceDbId === workspaceId)
          ).toBe(false);
          await expect(
            page.evaluate(
              async (input) => window.electronAPI.benchlingMigration.importLocalBundle(input),
              { workspaceDbId: workspaceId, sourcePath: zip }
            )
          ).rejects.toThrow(reason);
          expect(existsSync(join(workspace, '.dnaforge/migration/migration.sqlite'))).toBe(false);
        };
        for (const column of ['archived_at', 'trashed_at'] as const) {
          await page.evaluate(
            async ({ id, column }) => {
              await window.electronAPI.db.execute(
                `UPDATE workspaces SET ${column} = 1 WHERE id = ?`,
                [id]
              );
            },
            { id: workspaceId, column }
          );
          try {
            await assertRejected(/archived|trashed|inactive|unavailable/i);
          } finally {
            await page.evaluate(
              async ({ id, column }) => {
                await window.electronAPI.db.execute(
                  `UPDATE workspaces SET ${column} = NULL WHERE id = ?`,
                  [id]
                );
              },
              { id: workspaceId, column }
            );
          }
        }
        const mode = statSync(workspace).mode;
        chmodSync(workspace, 0o555);
        try {
          await assertRejected(/workspace_unavailable/i);
        } finally {
          chmodSync(workspace, mode);
        }
        renameSync(workspace, `${workspace}.away`);
        try {
          await assertRejected(/missing|exist|unavailable/i);
        } finally {
          renameSync(`${workspace}.away`, workspace);
        }
      }
      const lease = await page.evaluate(
        async (path) => window.electronAPI.fs.beginWorkspaceMutation(path),
        workspace
      );
      try {
        const busy = await page.evaluate(
          async (archivePath) =>
            window.electronAPI.benchlingMigration.surveyImportDestinations({ archivePath }),
          zip
        );
        expect(
          busy.candidates.find((candidate) => candidate.workspaceDbId === workspaceId)
        ).toMatchObject({ busy: true });
        await expect(
          page.evaluate(
            async (input) => window.electronAPI.benchlingMigration.importLocalBundle(input),
            { workspaceDbId: workspaceId, sourcePath: zip }
          )
        ).rejects.toThrow(/busy|mutation|already/i);
        expect(existsSync(join(workspace, '.dnaforge/migration/migration.sqlite'))).toBe(false);
      } finally {
        await page.evaluate(
          async (token) => window.electronAPI.fs.endWorkspaceMutation(token),
          lease
        );
      }
      await openImport(page, app, zip);
      await page.getByRole('radio', { name: /Existing lab/ }).check();
      await importUntilComplete(page);
      expect(existsSync(join(workspace, '.git'))).toBe(managedGit);
      expect(bySource(workspace, 'seq_V2MINIMAL').placement).toMatchObject({
        kind: 'file',
        relativePath: 'Yeast/YEN1.gb',
      });
      expect(
        await page.evaluate(
          async (id) =>
            window.electronAPI.db.select<
              Array<{
                repo_uuid: null;
              }>
            >('SELECT repo_uuid FROM workspaces WHERE id = ?', [id]),
          workspaceId
        )
      ).toEqual([{ repo_uuid: null }]);
      const journals = readdirSync(join(workspace, '.dnaforge/migration/actions')).filter((name) =>
        name.endsWith('.json')
      );
      expect(journals).toHaveLength(1);
      const journal = JSON.parse(
        readFileSync(join(workspace, '.dnaforge/migration/actions', journals[0]), 'utf8')
      );
      expect(journal.durability.kind).toBe(managedGit ? 'managed_git' : 'local_filesystem');
      expect(
        journal.allocations.every(
          (allocation: { installState: string }) => allocation.installState === 'complete'
        )
      ).toBe(true);
      await page.getByTestId('benchling-migration-open-workspace').click();
      await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0);
      await expect(page.locator(`[data-entry-path=${JSON.stringify(workspace)}]`)).toBeVisible();
      await expect(
        page.locator(`[data-entry-path=${JSON.stringify(join(workspace, 'Yeast/YEN1.gb'))}]`)
      ).toHaveAttribute('aria-selected', 'true');
    } catch (error) {
      if (app) console.error(appLogs.get(app)?.join('').slice(-14000));
      throw error;
    } finally {
      if (app) await closeAndVerifyExited(app);
      rmSync(root, { recursive: true, force: true });
    }
  });
}

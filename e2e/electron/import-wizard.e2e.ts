// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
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
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { openRootAddPicker } from './helpers/explorer-add-picker';

const TEST_API_PORT = '8099';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const PUC19 = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
  'utf8'
);
const GB = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/circular/forward-strand-two-exon-synthetic.gb'),
  'utf8'
);
const MIOC = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/linear/structure-mg1655-mioc-ape-label.gb'),
  'utf8'
);

type TestBridge = {
  openWorkspaceFolder?: (path: string) => Promise<unknown>;
  mountFolderInPlace?: (path: string) => Promise<unknown>;
  triggerImportWizard?: (paths: string[]) => Promise<unknown>;
};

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
    env: { ...launchEnv(), ELECTRON_DISABLE_GPU: '1', NODE_ENV: 'test', WAYPOINT_TEST: '1' },
    timeout: 30_000,
  });
}

async function bootWithWorkspace(
  app: ElectronApplication,
  sourceDir: string,
  mode: 'managed' | 'in-place' = 'managed'
) {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
  await page.waitForFunction(
    () => {
      const bridge = (window as unknown as { __test?: TestBridge }).__test;
      return Boolean(bridge?.openWorkspaceFolder && bridge.mountFolderInPlace);
    },
    null,
    { timeout: 20_000 }
  );
  await page.evaluate(
    ({ src, openMode }) => {
      const bridge = (window as unknown as { __test: TestBridge }).__test;
      return openMode === 'in-place'
        ? bridge.mountFolderInPlace!(src)
        : bridge.openWorkspaceFolder!(src);
    },
    { src: sourceDir, openMode: mode }
  );
  const realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
  if (mode === 'in-place') {
    await expect(page.locator(`[data-entry-path="${sourceDir}"]`).first()).toBeVisible({
      timeout: 20_000,
    });
    return { page, realUserData, repoPath: sourceDir };
  }
  const managedRoot = join(realUserData, 'managed-workspaces');
  await expect
    .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
      timeout: 20_000,
    })
    .toBeGreaterThan(0);
  const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');
  await page.waitForFunction(
    () => Boolean((window as unknown as { __test?: TestBridge }).__test?.triggerImportWizard),
    null,
    { timeout: 10_000 }
  );
  return { page, realUserData, repoPath };
}

async function fireImport(page: import('@playwright/test').Page, paths: string[]) {
  await page.evaluate((p) => {
    void (window as unknown as { __test: TestBridge }).__test.triggerImportWizard!(p);
  }, paths);
  await page.waitForSelector('[data-testid="import-wizard"]', { timeout: 10_000 });
}

async function placeIntoFirstRoot(page: import('@playwright/test').Page) {
  await page.click('[data-testid="import-destination-button"]');
  await page.locator('[data-testid^="import-folder-picker-folder-"]').first().click();
  await page.getByRole('button', { name: 'Use folder' }).click();
}

test.describe('import wizard (L3)', () => {
  test('Add exposes the type-first agent, migration, and Registry import routes', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-create-dna-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    const zippedProject = join(userDataDir, 'agent-project.zip');
    writeFileSync(zippedProject, 'deterministic ZIP picker fixture');
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-create-dna-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    mkdirSync(join(sourceDir, 'sequences'));
    writeFileSync(join(sourceDir, 'sequences', 'README.txt'), 'Sequence packages live here.\n');

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir, 'in-place');
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      let picker = await openRootAddPicker(page, repoPath);
      for (const label of [
        'Notebook Entry',
        'Assembly',
        'DNA sequences',
        'DNA oligos',
        'RNA oligos',
        'Strains',
        'Proteins',
        'More Registry types…',
      ]) {
        await expect(picker.getByRole('menuitem', { name: label })).toBeVisible();
      }
      await expect(picker.getByRole('menuitem', { name: 'Import with agent' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.getByTestId('lims-button').click();
      await page.getByTestId('lims-registry-add-button').click();
      picker = page.getByTestId('explorer-add-picker');
      const importWithAgent = picker.getByRole('menuitem', { name: 'Import with agent' });
      await expect(importWithAgent).toBeEnabled();
      await installOpenDialogQueue(app, [[zippedProject]]);
      await importWithAgent.click();
      const agentImportWizard = page.getByTestId('import-wizard');
      await expect(agentImportWizard).toBeVisible();
      await expect(agentImportWizard).toContainText('agent-project.zip');
      await expect(agentImportWizard.getByTestId('import-agent-toggle')).toBeChecked();
      expect(await readOpenDialogCalls(app)).toEqual([
        {
          title: 'Choose a project folder or ZIP for the agent to organize',
          properties: ['openFile', 'openDirectory'],
          filters: [{ name: 'Zipped folders', extensions: ['zip'] }],
          returnedPaths: [zippedProject],
        },
      ]);
      await agentImportWizard.getByTestId('import-cancel').click();
      await expect(agentImportWizard).toHaveCount(0);
      await restoreOpenDialog(app);

      await page.getByTestId('lims-registry-add-button').click();
      picker = page.getByTestId('explorer-add-picker');
      const migrateFromBenchling = picker.getByRole('menuitem', {
        name: 'Migrate from Benchling',
      });
      await expect(migrateFromBenchling).toBeEnabled();
      await migrateFromBenchling.click();
      await expect(picker).toHaveCount(0);
      await expect(page.getByTestId('benchling-migration-wizard')).toBeVisible();
      await expect(page.getByTestId('benchling-migration-local-export-intake')).toBeVisible();
      await expect(page.getByTestId('benchling-migration-error')).toHaveCount(0);
      await page.getByTestId('benchling-migration-close').click();
      await expect(page.getByTestId('benchling-migration-wizard')).toHaveCount(0);

      picker = await openRootAddPicker(page, repoPath);

      const dnaSequences = picker.getByRole('menuitem', { name: 'DNA sequences' });
      await dnaSequences.click();
      const dnaActions = page.getByRole('menu', { name: 'DNA sequences actions' });
      await expect(dnaActions).toBeVisible();
      await expect(page.getByRole('menu', { name: 'DNA oligos actions' })).toHaveCount(0);

      await picker.getByRole('menuitem', { name: 'More Registry types…' }).click();
      const registryActions = page.getByRole('menu', {
        name: 'More Registry types… actions',
      });
      await registryActions.getByRole('menuitem', { name: 'Import' }).click();
      const registryWizard = page.getByTestId('lims-import-wizard');
      await expect(registryWizard.getByTestId('lims-import-type-step')).toBeVisible();
      await expect(registryWizard.getByTestId('lims-import-type-more')).toBeVisible();
      await registryWizard.getByTestId('lims-import-cancel').click();
    } finally {
      if (app) await restoreOpenDialog(app).catch(() => undefined);
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('Add creates a real editable zero-base DNA sequence package in a nested folder', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-create-dna-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-create-dna-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    mkdirSync(join(sourceDir, 'sequences'));
    writeFileSync(join(sourceDir, 'sequences', 'README.txt'), 'Sequence packages live here.\n');

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir, 'in-place');
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;
      const nestedDestination = join(repoPath, 'sequences');
      const destinationFolder = page.locator(`[data-entry-path="${nestedDestination}"]`).first();
      await expect(destinationFolder).toBeVisible();
      await destinationFolder.click({ button: 'right' });
      const contextMenu = page.getByRole('menu', { name: /File actions for/ });
      await expect(contextMenu).toBeVisible();
      await contextMenu.getByRole('menuitem', { name: 'New…' }).hover();
      const picker = page.getByTestId('explorer-add-picker');
      await expect(picker).toHaveAttribute('data-launch-source', 'context-menu');
      await expect(picker).toHaveAttribute('data-destination-path', nestedDestination);
      await expect(picker.getByText('Add to folder')).toBeVisible();
      await expect(picker.getByTestId('explorer-add-picker-destination')).toHaveText(/\/$/);
      await expect(contextMenu).toBeVisible();
      await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
      const actions = page.getByRole('menu', { name: 'DNA sequences actions' });
      await expect(actions.getByRole('menuitem', { name: 'Create' })).toBeEnabled();
      await actions.getByRole('menuitem', { name: 'Create' }).click();

      const nameInput = page.getByTestId('file-tree-rename-input');
      await expect(nameInput).toBeVisible();
      await expect.soft(nameInput).toHaveValue('Untitled DNA sequence', { timeout: 500 });
      await nameInput.fill('test');
      await nameInput.press('Enter');

      const createOutcome = await Promise.race([
        page
          .getByText(/Refusing to import into an unknown workspace root/i)
          .waitFor({ state: 'visible', timeout: 15_000 })
          .then(() => 'unknown-workspace-root'),
        page
          .getByTestId('sequence-loaded')
          .waitFor({ state: 'visible', timeout: 15_000 })
          .then(() => 'created'),
      ]);
      expect(createOutcome).toBe('created');

      const packageRoot = join(nestedDestination, 'test');
      const productPath = join(packageRoot, 'test.gb');
      await expect
        .poll(
          () => existsSync(productPath) && existsSync(join(packageRoot, '.forge', 'plasmid.json')),
          { timeout: 15_000 }
        )
        .toBe(true);

      await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('sequence-loaded')).toContainText('0 bp');
      await expect(page.locator('[data-tab-label="test"]')).toBeVisible();
      await expect(page.locator('[data-tab-label="test.gb"]')).toHaveCount(0);
      const sequenceInfoBar = page.getByTestId('sequence-info-bar');
      await expect(sequenceInfoBar).toContainText('test');
      const document = JSON.parse(
        readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')
      );
      expect(document.entity.registrationStatus).toBe('tracked');
      await expect(sequenceInfoBar).not.toContainText('not registered');
      await expect(sequenceInfoBar).toContainText('0 bp');
      await expect(sequenceInfoBar).not.toContainText('.gb');
      await expect(sequenceInfoBar).not.toContainText(nestedDestination);
      await expect(sequenceInfoBar).not.toContainText('sequences/test');
      await expect(page.getByTestId('edit-mode-bar'))
        .toBeVisible()
        .catch(async (error: unknown) => {
          const editState = await page.evaluate(() => ({
            readOnlyIndicators: document.querySelectorAll(
              '[data-testid="sequence-read-only-indicator"]'
            ).length,
            editButtons: [
              ...document.querySelectorAll<HTMLButtonElement>(
                '[data-testid="sequence-edit-button"]'
              ),
            ].map((button) => ({ disabled: button.disabled, title: button.title })),
          }));
          throw new Error(
            `Empty DNA sequence did not enter edit mode: ${JSON.stringify(editState)}`,
            {
              cause: error,
            }
          );
        });
      await expect(page.getByTestId('sequence-error')).toHaveCount(0);
      await expect(page.getByTestId('sequence-map-surface-layout')).toHaveAttribute(
        'data-empty-sequence-entry',
        'true'
      );
      await expect(page.getByTestId('sequence-minimap')).not.toBeVisible();
      await expect(page.getByTestId('empty-sequence-entry-cue')).toHaveAttribute(
        'data-variant',
        'caret'
      );
      await expect(page.getByTestId('empty-sequence-entry-caret')).toBeVisible();
      expect(readFileSync(productPath, 'utf8')).toMatch(/LOCUS\s+test\s+0 bp/);

      const reenterEmptyEntry = async () => {
        await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
        await page.getByTestId('sequence-edit-button').click();
        await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
        await expect(page.getByTestId('sequence-edit-button')).toHaveCount(0);
        await expect(page.getByTestId('empty-sequence-entry-cue')).toBeVisible();
        await page
          .getByTestId('sequence-canvas-interactive')
          .click({ position: { x: 100, y: 50 }, force: true });
      };

      await page.getByTestId('edit-mode-discard-btn').click();
      await reenterEmptyEntry();

      await page.keyboard.type('A');
      await expect(page.getByTestId('empty-sequence-entry-cue')).toHaveCount(0);
      expect(readFileSync(productPath, 'utf8')).toMatch(/LOCUS\s+test\s+0 bp/);
      await page.getByTestId('edit-mode-discard-btn').click();
      await reenterEmptyEntry();
      expect(readFileSync(productPath, 'utf8')).toMatch(/LOCUS\s+test\s+0 bp/);

      await page.keyboard.type('A');
      await expect(page.getByTestId('empty-sequence-entry-cue')).toHaveCount(0);
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
      await expect
        .poll(() => readFileSync(productPath, 'utf8'), { timeout: 15_000 })
        .toMatch(/ORIGIN\s+1 a\s+\/\//is);
    } finally {
      if (app) await restoreOpenDialog(app).catch(() => undefined);
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('Registry DNA import stores one managed artifact and auto-registers it', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-typed-dna-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-typed-dna-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-typed-dna-loose-'));
    const loosePath = join(looseDir, 'two-exon.gb');
    writeFileSync(loosePath, GB);

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir);
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      await app.evaluate(({ dialog }, selectedPath) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
      }, loosePath);

      await page.getByTestId('lims-button').click();
      await page.getByTestId('lims-registry-add-button').click();
      const picker = page.getByTestId('explorer-add-picker');
      await expect(picker).toHaveAttribute('data-launch-source', 'registry');
      await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
      const actions = page.getByRole('menu', { name: 'DNA sequences actions' });
      await actions.getByRole('menuitem', { name: 'Import' }).click();

      const wizard = page.locator('[data-testid="import-wizard"]');
      await expect(wizard.getByRole('heading', { name: 'Import DNA sequences' })).toBeVisible();
      await expect(wizard.getByTestId('import-review-list')).toBeVisible();
      await expect(wizard.locator('[data-testid="dest-registry"]')).toHaveCount(0);
      await expect(wizard.locator('[data-testid="import-agent-toggle"]')).toHaveCount(0);
      await expect(wizard.locator('[data-testid="import-confirm"]')).toBeDisabled();
      await placeIntoFirstRoot(page);
      await expect(wizard.locator('[data-testid="import-confirm"]')).toBeEnabled();
      await wizard.locator('[data-testid="import-confirm"]').click();

      await expect(wizard).toBeHidden();
      await expect(page.getByTestId('toast-success')).toContainText('Imported 1 item', {
        timeout: 15_000,
      });
      await expect(page.getByTestId('toast-error')).toHaveCount(0);

      const managedPath = join(repoPath, 'two-exon', 'two-exon.gb');
      await expect
        .poll(() => existsSync(join(repoPath, 'two-exon', '.forge', 'plasmid.json')), {
          timeout: 15_000,
        })
        .toBe(true);
      expect(readFileSync(managedPath, 'utf8')).toBe(GB);
      expect(readFileSync(loosePath, 'utf8')).toBe(GB);

      const packageDocument = JSON.parse(
        readFileSync(join(repoPath, 'two-exon', '.forge', 'plasmid.json'), 'utf8')
      ) as { id: string; name: string };
      expect(packageDocument.id).toBeTruthy();
      expect(packageDocument.name).toBe('two-exon');
      await expect(
        page.getByTestId(`lims-registry-compact-row-${packageDocument.id}`)
      ).toContainText('two-exon', { timeout: 15_000 });
    } finally {
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(looseDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('Registry DNA import splits one real multi-record GenBank into every managed entity', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-typed-dna-multi-gb-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-typed-dna-multi-gb-src-'));
    writeFileSync(join(sourceDir, 'seed.gb'), GB);
    const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-typed-dna-multi-gb-loose-'));
    const loosePath = join(looseDir, 'two-real-records.gb');
    const multiGenBank = `${PUC19.trimEnd()}\n${MIOC}`;
    writeFileSync(loosePath, multiGenBank);

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir);
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      await app.evaluate(({ dialog }, selectedPath) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
      }, loosePath);

      await page.getByTestId('lims-button').click();
      await page.getByTestId('lims-registry-add-button').click();
      const picker = page.getByTestId('explorer-add-picker');
      await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
      await page
        .getByRole('menu', { name: 'DNA sequences actions' })
        .getByRole('menuitem', { name: 'Import' })
        .click();

      const wizard = page.locator('[data-testid="import-wizard"]');
      await expect(wizard.getByRole('heading', { name: 'Import DNA sequences' })).toBeVisible();
      const plannedPackages = wizard.locator('[data-testid="import-review-row"]');
      await expect(plannedPackages).toHaveCount(2);
      await expect(plannedPackages.nth(0)).toContainText('SYNPUC19CV');
      await expect(plannedPackages.nth(1)).toContainText('STRUCT_MG1655_MIOC');
      await expect(plannedPackages.nth(0)).toContainText('two-real-records.gb');
      await expect(plannedPackages.nth(1)).toContainText('two-real-records.gb');
      await placeIntoFirstRoot(page);
      await expect(wizard.locator('[data-testid="import-confirm"]')).toBeEnabled();
      await wizard.locator('[data-testid="import-confirm"]').click();

      await expect(wizard).toBeHidden();
      await expect(page.getByTestId('toast-success')).toContainText('Imported 2 items', {
        timeout: 15_000,
      });
      await expect(page.getByTestId('toast-error')).toHaveCount(0);

      const packageRoots = [join(repoPath, 'SYNPUC19CV'), join(repoPath, 'STRUCT_MG1655_MIOC')];
      const packageDocuments = packageRoots.map(
        (packageRoot) =>
          JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')) as {
            id: string;
            name: string;
          }
      );
      expect(readFileSync(join(packageRoots[0], 'SYNPUC19CV.gb'), 'utf8')).toBe(
        `${PUC19.trimEnd()}\n`
      );
      expect(readFileSync(join(packageRoots[1], 'STRUCT_MG1655_MIOC.gb'), 'utf8')).toBe(MIOC);
      expect(packageDocuments[0].id).not.toBe(packageDocuments[1].id);
      for (const document of packageDocuments) {
        await expect(page.getByTestId(`lims-registry-compact-row-${document.id}`)).toContainText(
          document.name,
          { timeout: 15_000 }
        );
      }
      expect(readFileSync(loosePath, 'utf8')).toBe(multiGenBank);
    } finally {
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(looseDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('Confirm copies the dropped file into the managed repo', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-ok-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-ok-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-ok-loose-'));
    const loosePath = join(looseDir, 'two-exon.gb');
    writeFileSync(loosePath, GB);

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir);
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      await fireImport(page, [loosePath]);
      await expect(page.locator('[data-testid="import-review-row"]')).toContainText('two-exon.gb');

      await placeIntoFirstRoot(page);
      await expect(page.locator('[data-testid="import-confirm"]')).toBeEnabled();
      await page.click('[data-testid="import-confirm"]');

      await expect
        .poll(() => existsSync(join(repoPath, 'two-exon', '.forge', 'plasmid.json')), {
          timeout: 15_000,
        })
        .toBe(true);
      expect(existsSync(join(repoPath, 'two-exon', 'two-exon.gb'))).toBe(true);
      expect(readFileSync(join(repoPath, 'two-exon', 'two-exon.gb'), 'utf8')).toBe(GB);
      expect(readFileSync(join(sourceDir, 'pUC19.gb'), 'utf8')).toBe(PUC19);
    } finally {
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(looseDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('an ambiguous all-ACGT generic FASTA survives import byte-for-byte instead of becoming false DNA', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-ambiguous-fasta-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-ambiguous-fasta-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-ambiguous-fasta-loose-'));
    const loosePath = join(looseDir, 'ambiguous.fasta');
    const ambiguous = '>mystery\nACGTACGTACGTACGTACG\n';
    writeFileSync(loosePath, ambiguous);

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir);
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      await fireImport(page, [loosePath]);
      await expect(page.locator('[data-testid="import-review-row"]')).toContainText(
        'ambiguous.fasta'
      );
      await placeIntoFirstRoot(page);
      await expect(page.locator('[data-testid="import-confirm"]')).toBeEnabled();
      await page.click('[data-testid="import-confirm"]');

      const importedPackage = join(repoPath, 'ambiguous');
      const sourceDocumentMarker = join(importedPackage, '.forge', 'source-document.json');
      await expect
        .poll(() => existsSync(sourceDocumentMarker), {
          timeout: 15_000,
          message: 'ambiguous FASTA should arrive as a source-document package',
        })
        .toBe(true);
      expect(JSON.parse(readFileSync(sourceDocumentMarker, 'utf8'))).toMatchObject({
        familyId: 'fasta',
        sourceName: 'ambiguous.fasta',
        presentation: 'fasta-collection',
        recordCount: 1,
      });
      expect(readFileSync(join(importedPackage, 'original', 'ambiguous.fasta'), 'utf8')).toBe(
        ambiguous
      );
      expect(existsSync(join(importedPackage, '.forge', 'plasmid.json'))).toBe(false);
      expect(existsSync(join(importedPackage, 'sequences'))).toBe(false);
      expect(existsSync(join(repoPath, 'ambiguous.fasta'))).toBe(false);
    } finally {
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(looseDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('Cancel writes NOTHING to the managed repo', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-cancel-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-cancel-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-cancel-loose-'));
    const loosePath = join(looseDir, 'two-exon.gb');
    writeFileSync(loosePath, GB);

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir);
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      const durableRootEntries = () =>
        readdirSync(repoPath)
          .filter((entry) => entry !== '.waypoint')
          .sort();
      const before = durableRootEntries();
      await fireImport(page, [loosePath]);
      await page.click('[data-testid="import-cancel"]');
      await page.waitForSelector('[data-testid="import-wizard"]', {
        state: 'detached',
        timeout: 5_000,
      });

      expect(durableRootEntries()).toEqual(before);
      expect(existsSync(join(repoPath, 'two-exon.gb'))).toBe(false);
    } finally {
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(looseDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });

  test('"Send an agent in" opens the chat with the imported file attached (D2)', async () => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-agent-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
    const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-agent-src-'));
    writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
    const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'iw-agent-loose-'));
    const loosePath = join(looseDir, 'two-exon.gb');
    writeFileSync(loosePath, GB);

    let app: ElectronApplication | null = null;
    let realUserData = '';
    try {
      app = await launchElectron(userDataDir);
      const boot = await bootWithWorkspace(app, sourceDir);
      realUserData = boot.realUserData;
      const { page, repoPath } = boot;

      await fireImport(page, [loosePath]);
      await placeIntoFirstRoot(page);
      await page.check('[data-testid="import-agent-toggle"]');
      await page.click('[data-testid="import-confirm"]');

      await expect
        .poll(() => existsSync(join(repoPath, 'two-exon', 'two-exon.gb')), {
          timeout: 15_000,
        })
        .toBe(true);
      await page.waitForSelector('[data-chat-drop-zone]', { timeout: 10_000 });
      const referenceChip = page.locator('[data-testid^="ref-chip-"]', { hasText: 'two-exon' });
      await expect(referenceChip).toBeVisible({ timeout: 10_000 });
      const referenceTestId = await referenceChip.getAttribute('data-testid');
      expect(referenceTestId).toMatch(/^ref-chip-.+/);
      if (!referenceTestId) throw new Error('Imported reference chip has no test identity.');
      const referenceId = referenceTestId.slice('ref-chip-'.length);
      const reference = await page.evaluate(async (id) => {
        return window.__test?.getEntityReferenceForTest(id);
      }, referenceId);
      expect(reference).toMatchObject({
        id: referenceId,
        entity_type: 'sequence',
        display_label: 'two-exon.gb',
      });
      expect(reference?.locator).toMatch(/two-exon\/two-exon\.gb$/);
    } finally {
      if (app) await app.close();
      if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(looseDir, { recursive: true, force: true });
      if (realUserData && existsSync(realUserData))
        rmSync(realUserData, { recursive: true, force: true });
    }
  });
});

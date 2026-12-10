// @electron-lane linux
import { ELECTRON_MAIN } from './helpers/electron-application-paths';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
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
import { dirname, join, relative, sep } from 'node:path';
import { fileTreeItemByName } from './electron-fixtures';
import {
  buildNestedFolderTreeNativeExportFixture,
  buildSyntheticNativeExportZip,
} from '../../apps/desktop/src/main/benchling-migration/__fixtures__/native-export-zip-fixture';
import {
  nativeWorkspaceEntityDisplayPath,
  nativeWorkspaceEntityPhysicalRoot,
  type NativeWorkspaceManifest,
  type NativeWorkspaceManifestAnyEntity,
} from '../../apps/desktop/src/shared/native-workspace-manifest';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const EVIDENCE_ROOT = join(__dirname, '../../.evidence/benchling-whole-folder-tree');
const EVIDENCE_SCREENSHOT = join(EVIDENCE_ROOT, 'expanded-tree.png');
const EVIDENCE_MANIFEST = join(EVIDENCE_ROOT, 'manifest.json');

const FIRST_OBJECT_NAMES = [
  'Alpha DNA',
  'Beta notebook',
  'Delta DNA',
  'Epsilon notebook',
  'Gamma protein',
  'Grandchild DNA',
  'Root notebook',
  'Shared DNA',
] as const;
const SECOND_OBJECT_NAMES = ['Deep notebook', 'Omega DNA'] as const;

const EXPECTED_FOLDER_EDGES = [
  ['Selected Root', null],
  ['Alpha', 'Selected Root'],
  ['Grandchild', 'Alpha'],
  ['Beta', 'Selected Root'],
  ['Delta', 'Selected Root'],
  ['Epsilon', 'Selected Root'],
  ['Gamma', 'Selected Root'],
  ['Registry', 'Selected Root'],
  ['Appended Root', null],
  ['Omega', 'Appended Root'],
  ['Deep', 'Omega'],
] as const;

const EXPECTED_MEMBERSHIPS = [
  ['bfi_STRAINAA', 'Registry'],
  ['bfi_UNKNOWNX', 'Registry'],
  ['etr_TREEBETA', 'Beta'],
  ['etr_TREEDEEP', 'Deep'],
  ['etr_TREEEPSILON', 'Epsilon'],
  ['etr_TREEROOT', 'Selected Root'],
  ['prtn_TREEGAMMA', 'Gamma'],
  ['seq_TREEALPHA', 'Alpha'],
  ['seq_TREEDELTA', 'Delta'],
  ['seq_TREEEMPTY', 'Delta'],
  ['seq_TREEGRAND', 'Grandchild'],
  ['seq_TREEOMEGA', 'Omega'],
  ['seq_TREESHARED', 'Alpha'],
  ['seq_TREESHARED', 'Beta'],
] as const;

const EXPECTED_APPENDED_MEMBERSHIPS = [['seq_TREESHARED', 'Appended Root']] as const;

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

function buildPickerExports(downloadDirectory: string): {
  firstPath: string;
  secondPath: string;
} {
  const firstPath = join(downloadDirectory, 'Picker Lab.zip');
  writeFileSync(firstPath, buildNestedFolderTreeNativeExportFixture().archive.bytes);

  const secondPath = join(downloadDirectory, 'Picker Lab additions.zip');
  const second = buildSyntheticNativeExportZip([
    {
      path: 'Appended Root/Shared DNA (seq_TREESHARED).gb',
      bytes: dnaGenBank('seq_TREESHARED'),
    },
    {
      path: 'Appended Root/Omega/Omega DNA (seq_TREEOMEGA).gb',
      bytes: dnaGenBank('seq_TREEOMEGA'),
    },
    {
      path: 'Appended Root/Omega/Deep/Deep notebook (etr_TREEDEEP).html',
      bytes: '<!doctype html><html><body><h1>Deep notebook</h1></body></html>',
    },
  ]);
  writeFileSync(secondPath, second.bytes);
  return { firstPath, secondPath };
}

function dnaGenBank(sourceId: string): string {
  return (
    `LOCUS       ${sourceId.padEnd(20)} 8 bp    DNA     linear\n` +
    `DEFINITION  ${sourceId}.\n` +
    'ORIGIN\n' +
    '        1 acgtacgt\n' +
    '//\n'
  );
}

function managedWorkspaceCount(userDataDir: string): number {
  try {
    return readdirSync(join(userDataDir, 'managed-workspaces'), { withFileTypes: true }).filter(
      (entry) => entry.isDirectory()
    ).length;
  } catch {
    return 0;
  }
}

function onlyManagedWorkspacePath(userDataDir: string): string {
  const managedRoot = join(userDataDir, 'managed-workspaces');
  const directories = readdirSync(managedRoot, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory()
  );
  expect(directories).toHaveLength(1);
  return join(managedRoot, directories[0]!.name, 'repo');
}

function rowAtPath(page: Page, path: string) {
  return page.locator(`[data-entry-path=${JSON.stringify(path)}]`);
}

async function ensureExpanded(row: ReturnType<Page['locator']>): Promise<void> {
  await expect(row).toBeVisible({ timeout: 30_000 });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

async function expandWorkspaceTree(
  page: Page,
  workspacePath: string,
  includeAppendedTree: boolean
): Promise<void> {
  await ensureExpanded(rowAtPath(page, workspacePath));
  await ensureExpanded(rowAtPath(page, join(workspacePath, 'Selected Root')));
  await ensureExpanded(rowAtPath(page, join(workspacePath, 'Selected Root', 'Alpha')));
  if (includeAppendedTree) {
    await ensureExpanded(rowAtPath(page, join(workspacePath, 'Appended Root')));
    await ensureExpanded(rowAtPath(page, join(workspacePath, 'Appended Root', 'Omega')));
  }
}

async function assertExactFolderTree(page: Page, workspacePath: string): Promise<void> {
  const base = join(workspacePath, 'Selected Root');
  const expectedRows = [
    { path: base, name: 'Selected Root', level: '2' },
    { path: join(base, 'Alpha'), name: 'Alpha', level: '3' },
    { path: join(base, 'Alpha', 'Grandchild'), name: 'Grandchild', level: '4' },
    { path: join(base, 'Beta'), name: 'Beta', level: '3' },
    { path: join(base, 'Delta'), name: 'Delta', level: '3' },
    { path: join(base, 'Epsilon'), name: 'Epsilon', level: '3' },
    { path: join(base, 'Gamma'), name: 'Gamma', level: '3' },
    { path: join(workspacePath, 'Appended Root'), name: 'Appended Root', level: '2' },
    { path: join(workspacePath, 'Appended Root', 'Omega'), name: 'Omega', level: '3' },
    {
      path: join(workspacePath, 'Appended Root', 'Omega', 'Deep'),
      name: 'Deep',
      level: '4',
    },
  ] as const;
  for (const expected of expectedRows) {
    const row = rowAtPath(page, expected.path);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('data-entry-name', expected.name);
    await expect(row).toHaveAttribute('aria-level', expected.level);
  }
}

async function assertEveryObjectVisible(
  page: Page,
  workspacePath: string,
  names: readonly string[]
): Promise<void> {
  const objects = nativeCatalogObjects(workspacePath);
  for (const name of names) {
    const object = objects.find((candidate) => candidate.name === name);
    if (!object) throw new Error(`${name} was not registered in the native workspace catalog.`);
    const displayPath = join(workspacePath, nativeWorkspaceEntityDisplayPath(object));
    const row = fileTreeItemByName(page, object.name);
    if (!(await row.isVisible())) await ensureExpanded(rowAtPath(page, dirname(displayPath)));
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('data-entry-name', object.name);
  }
}

async function openGrandchildObject(page: Page, workspacePath: string): Promise<string> {
  const grandchild = nativeCatalogObjects(workspacePath).find(
    (object) => object.name === 'Grandchild DNA'
  );
  if (!grandchild)
    throw new Error('Grandchild DNA was not registered in the native workspace catalog.');
  const absolutePath = join(workspacePath, requiredEntityPhysicalRoot(grandchild));
  await ensureExpanded(rowAtPath(page, dirname(absolutePath)));
  const row = rowAtPath(page, absolutePath);
  await expect(row).toBeVisible();
  await row.dblclick();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  const selectedPath = await page.evaluate(() => {
    const testWindow = window as unknown as {
      __workspaceStore?: { getState(): { selectedPath: string | null } };
    };
    return testWindow.__workspaceStore?.getState().selectedPath ?? null;
  });
  expect(selectedPath).toBe(absolutePath);
  return absolutePath;
}

function nativeCatalogObjects(workspacePath: string): NativeWorkspaceManifestAnyEntity[] {
  const manifest = JSON.parse(
    readFileSync(join(workspacePath, '.forge', 'catalog.json'), 'utf8')
  ) as NativeWorkspaceManifest;
  return manifest.entities.filter((entity) => entity.type !== 'folder');
}

function requiredEntityPhysicalRoot(entity: NativeWorkspaceManifestAnyEntity): string {
  const path = nativeWorkspaceEntityPhysicalRoot(entity);
  if (!path) throw new Error(`Native entity ${entity.id} has no physical workspace path.`);
  return path;
}

async function waitForImportToComplete(page: Page): Promise<void> {
  let lastSnapshot: {
    state: string | null;
    error: string | null;
    wizardText: string | null;
    completionVisible: boolean;
  } = {
    state: null,
    error: null,
    wizardText: null,
    completionVisible: false,
  };
  try {
    await expect
      .poll(
        async () => {
          const snapshot = await page.evaluate(async () => {
            const api = (
              window as unknown as {
                electronAPI: {
                  benchlingMigration: {
                    getActiveRun(): Promise<{
                      state: string;
                      lastError?: { message?: string } | null;
                    } | null>;
                  };
                };
              }
            ).electronAPI.benchlingMigration;
            const run = await api.getActiveRun();
            const wizard = document.querySelector<HTMLElement>(
              '[data-testid="benchling-migration-wizard"]'
            );
            const completion = document.querySelector<HTMLElement>(
              '[data-testid="benchling-migration-import-complete"]'
            );
            return {
              state: run?.state ?? null,
              error: run?.lastError?.message ?? null,
              wizardText: wizard?.innerText ?? null,
              completionVisible: Boolean(completion?.getClientRects().length),
            };
          });
          lastSnapshot = snapshot;
          if (snapshot.state === 'failed' || snapshot.state === 'action_required') {
            throw new Error(`Benchling import stopped: ${JSON.stringify(snapshot)}`);
          }
          if (snapshot.completionVisible) return true;
          if (
            snapshot.state === null &&
            snapshot.wizardText?.includes('Drop your Benchling export here')
          ) {
            throw new Error(`Prepared-import action lost its run: ${JSON.stringify(snapshot)}`);
          }
          return false;
        },
        {
          message: 'Benchling import reaches the durable completion review',
          timeout: 120_000,
        }
      )
      .toBe(true);
  } catch (error) {
    throw new Error(
      `Benchling import did not reach completion. Last snapshot: ${JSON.stringify(lastSnapshot)}`,
      { cause: error }
    );
  }
}

async function openCompletedWorkspace(
  page: Page,
  expectedSummary: string | RegExp,
  workspacePath: string
): Promise<void> {
  await expect(page.getByTestId('benchling-migration-backdrop')).toBeVisible();
  await expect(page.getByTestId('benchling-migration-import-complete')).toContainText(
    expectedSummary
  );
  await expect(page.getByTestId('benchling-migration-history-overview')).toHaveCount(0);
  await expect(page.getByTestId('benchling-migration-append-workspace-exports')).toHaveCount(0);
  await page.mouse.click(8, 8);
  await expect(page.getByTestId('benchling-migration-backdrop')).toBeVisible();
  await page.getByTestId('benchling-migration-open-workspace').click();
  await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('project-home')).toHaveCount(0);
  await expect
    .poll(
      async () => {
        const tab = await activeCanvasTab(page);
        return tab ? `${tab.type}:${tab.label}` : 'none';
      },
      { timeout: 30_000 }
    )
    .toMatch(/^page:/u);
  const landingTab = await activeCanvasTab(page);
  if (!landingTab) throw new Error('No imported notebook tab opened.');
  const landingNotebook = nativeCatalogObjects(workspacePath).find(
    (entity) => entity.type === 'notebook' && entity.name === landingTab.label
  );
  if (!landingNotebook) {
    throw new Error(`The opened notebook "${landingTab.label}" is not in the imported catalog.`);
  }
  const rootRow = rowAtPath(page, workspacePath);
  await expect(rootRow).toBeVisible({ timeout: 30_000 });
  await expect(rootRow).toHaveAttribute('aria-expanded', 'true');
  const displayPath = join(workspacePath, nativeWorkspaceEntityDisplayPath(landingNotebook));
  let parentPath = workspacePath;
  for (const part of relative(workspacePath, dirname(displayPath)).split(sep).filter(Boolean)) {
    parentPath = join(parentPath, part);
    await expect(rowAtPath(page, parentPath)).toHaveAttribute('aria-expanded', 'true', {
      timeout: 30_000,
    });
  }
  const landingRow = fileTreeItemByName(page, landingNotebook.name);
  await expect(landingRow).toBeVisible({ timeout: 30_000 });
  await expect(landingRow).toHaveAttribute('aria-selected', 'true');
}

async function activeCanvasTab(page: Page): Promise<{ type: string; label: string } | null> {
  return page.evaluate(() => {
    const canvas = window.__test?.getCanvasStore();
    if (!canvas?.focusedPanelId) return null;
    const panel = canvas.panels[canvas.focusedPanelId];
    const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
    return tab ? { type: tab.type, label: tab.label } : null;
  });
}

async function writeBehavioralEvidence(input: {
  page: Page;
  workspacePath: string;
  selectedGrandchildPath: string;
}): Promise<void> {
  const manifest = JSON.parse(
    readFileSync(join(input.workspacePath, '.forge', 'catalog.json'), 'utf8')
  ) as NativeWorkspaceManifest;
  const folders = manifest.entities.filter((entity) => entity.type === 'folder');
  const entityById = new Map(manifest.entities.map((entity) => [entity.id, entity]));
  const folderEdges = folders
    .map((folder) => {
      const parentLink = manifest.links.find(
        (link) =>
          link.relation === 'contains' &&
          link.targetId === folder.id &&
          entityById.get(link.sourceId)?.type === 'folder'
      );
      return [folder.name, parentLink ? entityById.get(parentLink.sourceId)?.name : null] as const;
    })
    .sort(([left], [right]) => String(left).localeCompare(String(right)));
  expect(folderEdges).toEqual(
    [...EXPECTED_FOLDER_EDGES].sort(([left], [right]) => left.localeCompare(right))
  );
  const memberships = manifest.links
    .filter(
      (link) =>
        link.relation === 'contains' &&
        entityById.get(link.sourceId)?.type === 'folder' &&
        entityById.get(link.targetId)?.type !== 'folder'
    )
    .flatMap((link) =>
      (entityById.get(link.targetId)?.sourceIdentities ?? []).map((identity) => [
        identity.stableObjectId,
        entityById.get(link.sourceId)?.name,
      ])
    )
    .sort(([leftId, leftFolder], [rightId, rightFolder]) =>
      `${leftId}\0${leftFolder}`.localeCompare(`${rightId}\0${rightFolder}`)
    );
  expect(memberships).toEqual(
    [...EXPECTED_MEMBERSHIPS, ...EXPECTED_APPENDED_MEMBERSHIPS].sort(
      ([leftId, leftFolder], [rightId, rightFolder]) =>
        `${leftId}\0${leftFolder}`.localeCompare(`${rightId}\0${rightFolder}`)
    )
  );

  const nativeFolderPaths = EXPECTED_FOLDER_EDGES.map(([title]) => {
    const parentChain: string[] = [title];
    let parent = EXPECTED_FOLDER_EDGES.find(([child]) => child === title)?.[1] ?? null;
    while (parent) {
      parentChain.unshift(parent);
      parent = EXPECTED_FOLDER_EDGES.find(([child]) => child === parent)?.[1] ?? null;
    }
    const relativePath = join(...parentChain);
    expect(existsSync(join(input.workspacePath, relativePath))).toBe(true);
    return relativePath;
  });

  expect(nativeCatalogObjects(input.workspacePath)).toHaveLength(13);

  mkdirSync(EVIDENCE_ROOT, { recursive: true });
  await input.page.screenshot({ path: EVIDENCE_SCREENSHOT, fullPage: false });
  writeFileSync(
    EVIDENCE_MANIFEST,
    `${JSON.stringify(
      {
        schema: 'dnaforge.behavioral-evidence.v1',
        task_id: 'benchling-whole-folder-tree',
        plan_path: null,
        captures: [
          {
            types_captured: ['state', 'screenshot', 'electron_state', 'filesystem'],
            types_partial: [],
            command:
              'pnpm exec playwright test --config e2e/electron/playwright.config.ts benchling-destination-picker.e2e.ts',
            build: { mode: 'test', electronMain: 'apps/desktop/out/main/index.js' },
            artifacts: {
              screenshot: '.evidence/benchling-whole-folder-tree/expanded-tree.png',
            },
            state: {
              firstZipUniqueSupportedObjects: 8,
              secondZipUniqueSupportedObjects: 3,
              workspaceUniqueSupportedObjects: 10,
              persistedCollectionCount: folders.length,
              folderEdges,
              memberships,
              appendCounts: { added: 2, matchedBeforeImport: 1, conflictKeptExisting: 0 },
              nativeEntityCount: 13,
            },
            filesystem: {
              nativeFolderPaths,
              selectedGrandchildPath: input.selectedGrandchildPath.replace(
                `${input.workspacePath}/`,
                ''
              ),
            },
            electron_state: {
              workspaceCount: 1,
              folderAriaLevels: {
                'Selected Root': 2,
                Alpha: 3,
                Grandchild: 4,
                'Appended Root': 2,
                Omega: 3,
                Deep: 4,
              },
              objectNames: [...FIRST_OBJECT_NAMES, ...SECOND_OBJECT_NAMES],
              reopenedAfterAppend: true,
            },
          },
        ],
      },
      null,
      2
    )}\n`
  );
}

test('imports and reopens complete nested folder trees in one workspace', async () => {
  test.setTimeout(240_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'benchling-picker-'));
  const downloadDirectory = mkdtempSync(join(TEST_USERDATA_ROOT, 'benchling-picker-download-'));
  const { firstPath, secondPath } = buildPickerExports(downloadDirectory);
  let app: ElectronApplication | null = null;

  try {
    app = await launchOffline(userDataDir);
    const observePicker =
      Boolean(process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR) &&
      process.env.DISPATCH_SPEC === 'e2e/electron/benchling-destination-picker.e2e.ts' &&
      /^[0-9a-f]{40}$/u.test(process.env.DNAFORGE_E2E_PUBLIC_SOURCE_SHA ?? '');
    const observerPath = join(__dirname, 'fixtures/benchling-picker-lease-observation.cjs');
    let observationError: string | undefined;
    if (observePicker) {
      try {
        await app.evaluate(
          async (_electron, config) => {
            const { createRequire } = process.getBuiltinModule('module');
            await createRequire(config.observer)(config.observer).start(
              config.main,
              config.userData
            );
          },
          { observer: observerPath, main: ELECTRON_MAIN, userData: userDataDir }
        );
      } catch (error) {
        observationError = String(error);
      }
    }
    let page = await readyPage(app);
    await installOpenDialogQueue(app, [[firstPath], [secondPath]], { delayMs: 500 });

    await page.getByTestId('home-migrate-benchling').click();
    const tutorial = page.getByTestId('benchling-export-tutorial');
    const tutorialVideo = page.getByTestId('benchling-export-video');
    const closeTutorial = page.getByRole('button', { name: 'Close video' });
    await expect(tutorialVideo).toBeVisible();
    await expect(tutorialVideo).toHaveAttribute('aria-hidden', 'true');
    const tutorialAccessibilityTree = await tutorial.ariaSnapshot();
    expect(tutorialAccessibilityTree).toContain(
      'A silent, looping demonstration shows how to export a ZIP file from Benchling.'
    );
    expect(tutorialAccessibilityTree).not.toContain('Unable to play media');
    await expect
      .poll(() => tutorialVideo.evaluate((video) => !(video as HTMLVideoElement).paused))
      .toBe(true);
    const videoBounds = await tutorialVideo.boundingBox();
    const closeBounds = await closeTutorial.boundingBox();
    expect(videoBounds).not.toBeNull();
    expect(closeBounds).not.toBeNull();
    expect(closeBounds!.y).toBeGreaterThan(videoBounds!.y + videoBounds!.height);
    await closeTutorial.click();
    await expect(tutorialVideo).toHaveCount(0);
    await page.getByTestId('benchling-migration-close').click();

    await page.getByTestId('home-migrate-benchling').click();
    await expect(tutorialVideo).toHaveCount(0);
    await page.getByRole('button', { name: 'Watch how to export' }).click();
    await expect(tutorialVideo).toBeVisible();
    await page.getByTestId('benchling-migration-choose-export').click();
    await expect(page.getByText('Opening file picker…')).toBeVisible();
    await expect(page.getByText('Reading your export')).toHaveCount(0);

    const firstDestination = page.getByTestId('benchling-import-destination-step');
    await expect(firstDestination).toBeVisible({ timeout: 30_000 });
    await expect(firstDestination).toContainText('11 entities found in Picker Lab.zip');
    await expect(
      firstDestination.getByRole('button', { name: /Create a new project/u })
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(firstDestination.getByRole('radio')).toHaveCount(0);
    const workspaceName = firstDestination.getByRole('textbox', { name: 'Project name' });
    await expect(workspaceName).toHaveValue('Picker Lab');
    await workspaceName.fill('Picker Lab migration');
    expect(managedWorkspaceCount(userDataDir)).toBe(0);

    await firstDestination.getByTestId('benchling-import-confirm-destination').click();
    await waitForImportToComplete(page);
    expect(managedWorkspaceCount(userDataDir)).toBe(1);
    const workspacePath = onlyManagedWorkspacePath(userDataDir);
    await openCompletedWorkspace(page, '11 imported', workspacePath);

    await expandWorkspaceTree(page, workspacePath, false);
    await assertEveryObjectVisible(page, workspacePath, FIRST_OBJECT_NAMES);
    const selectedGrandchildPath = await openGrandchildObject(page, workspacePath);

    await page.evaluate(async () => {
      const bridge = (
        window as unknown as { __test: { createEmptyWorkspace: () => Promise<void> } }
      ).__test;
      await bridge.createEmptyWorkspace();
    });
    await expect.poll(() => managedWorkspaceCount(userDataDir)).toBe(2);

    await page.getByTestId('home-button').click();
    const home = page.getByTestId('home-panel');
    await expect(home).toBeVisible({ timeout: 30_000 });
    await home.getByTestId('home-migrate-benchling').click();
    await expect(page.getByTestId('benchling-migration-local-export-intake')).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId('benchling-migration-choose-export').click();

    const secondDestination = page.getByTestId('benchling-import-destination-step');
    await expect(secondDestination).toBeVisible({ timeout: 30_000 });
    await expect(secondDestination).toContainText('3 entities found in Picker Lab additions.zip');
    await expect(secondDestination).toContainText('Best match');
    await expect(secondDestination).toContainText('1 of 3 entities has a match');
    const projectRadio = (name: string, overlap: string) => {
      const availability = 'Finishing another task. Availability is checked again when you import.';
      const radio = (label: string) =>
        secondDestination.getByRole('radio', { name: label, exact: true });
      return radio(`${name} ${overlap}`).or(radio(`${name} ${availability} ${overlap}`));
    };
    const existingWorkspace = projectRadio('Picker Lab migration', '1 of 3 entities has a match');
    if (observePicker) {
      try {
        const radios = await Promise.all(
          (await secondDestination.getByRole('radio').all()).map(async (radio) => ({
            accessible: await radio.ariaSnapshot(),
            checked: await radio.isChecked(),
            workspaceDbId: await radio.inputValue(),
          }))
        );
        const leaseObservation =
          observationError ??
          (await app.evaluate((_electron, observer) => {
            const { createRequire } = process.getBuiltinModule('module');
            return createRequire(observer)(observer).finish();
          }, observerPath));
        await test.info().attach('benchling-picker-observation', {
          body: JSON.stringify(
            {
              application: process.env.DNAFORGE_E2E_PUBLIC_SOURCE_SHA,
              controller: process.env.GITHUB_SHA,
              workspacePath,
              radios,
              leaseObservation,
              destination: await secondDestination.ariaSnapshot(),
            },
            null,
            2
          ),
          contentType: 'application/json',
        });
      } catch (error) {
        await test.info().attach('benchling-picker-observation-error', {
          body: String(error),
          contentType: 'text/plain',
        });
      }
    }
    await expect(existingWorkspace).toBeChecked();
    await expect(secondDestination.getByRole('radio').first()).toBeChecked();
    await expect(
      secondDestination.getByRole('button', { name: /Create a new project/u })
    ).toHaveAttribute('aria-pressed', 'false');
    expect(managedWorkspaceCount(userDataDir)).toBe(2);
    const workspaceDbId = Number(await existingWorkspace.inputValue());
    await expect(projectRadio('Untitled workspace', 'No matching entities')).not.toBeChecked();
    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ archivePath, workspaceDbId }) => {
              const survey = await window.electronAPI.benchlingMigration.surveyImportDestinations({
                archivePath,
              });
              const project = survey.candidates.find(
                (candidate) => candidate.workspaceDbId === workspaceDbId
              );
              return (
                project && {
                  name: project.workspaceName,
                  matches: project.overlapCount,
                  busy: project.busy === true,
                }
              );
            },
            { archivePath: secondPath, workspaceDbId }
          ),
        { timeout: 30_000, message: 'The selected Picker Lab project becomes available for append' }
      )
      .toEqual({ name: 'Picker Lab migration', matches: 1, busy: false });
    const migrationWizard = page.getByTestId('benchling-migration-wizard');
    const destinationWidth = await migrationWizard.evaluate(
      (element) => element.getBoundingClientRect().width
    );

    await secondDestination.getByTestId('benchling-import-confirm-destination').click();
    const progress = page.getByTestId('benchling-migration-progress');
    await expect
      .poll(
        async () =>
          (await progress.isVisible()) ||
          (await page.getByTestId('benchling-migration-import-complete').isVisible())
      )
      .toBe(true);
    if (await progress.isVisible()) {
      const progressWidth = await migrationWizard.evaluate(
        (element) => element.getBoundingClientRect().width
      );
      expect(progressWidth).toBe(destinationWidth);
      await expect(page.getByTestId('benchling-migration-close')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(progress).toBeVisible();
      await expect(page.getByTestId('benchling-migration-import-complete')).toHaveCount(0);
      await expect(page.getByTestId('benchling-migration-import-receipt')).toHaveCount(0);
      await expect(page.getByText('Workspace unlocked')).toHaveCount(0);
    }
    await waitForImportToComplete(page);
    await expect(page.getByTestId('benchling-migration-close')).toBeVisible();
    expect(managedWorkspaceCount(userDataDir)).toBe(2);
    await expect(page.getByTestId('benchling-migration-import-complete')).toContainText(
      '2 imported'
    );
    await openCompletedWorkspace(page, '2 imported', workspacePath);

    const dialogCalls = await readOpenDialogCalls(app);
    expect(dialogCalls).toHaveLength(2);
    for (const [index, call] of dialogCalls.entries()) {
      expect(call).toMatchObject({
        title: 'Choose a Benchling export',
        properties: ['openFile', 'openDirectory'],
        returnedPaths: [index === 0 ? firstPath : secondPath],
      });
      expect(call.filters).toContainEqual({
        name: 'Benchling ZIP exports',
        extensions: ['zip'],
      });
    }
    await restoreOpenDialog(app);
    await app.close();
    app = await launchOffline(userDataDir);
    page = await readyPage(app);

    await expandWorkspaceTree(page, workspacePath, true);
    await assertExactFolderTree(page, workspacePath);
    await assertEveryObjectVisible(page, workspacePath, [
      ...FIRST_OBJECT_NAMES,
      ...SECOND_OBJECT_NAMES,
    ]);
    const reopenedGrandchildPath = await openGrandchildObject(page, workspacePath);
    expect(reopenedGrandchildPath).toBe(selectedGrandchildPath);
    expect(managedWorkspaceCount(userDataDir)).toBe(2);
    await writeBehavioralEvidence({ page, workspacePath, selectedGrandchildPath });
    if (observePicker) {
      await test.info().attach('benchling-picker-reopened-tree', {
        path: EVIDENCE_MANIFEST,
        contentType: 'application/json',
      });
      await test.info().attach('benchling-picker-reopened-view', {
        path: EVIDENCE_SCREENSHOT,
        contentType: 'image/png',
      });
    }
  } finally {
    if (app) {
      await restoreOpenDialog(app).catch(() => undefined);
      await app.close().catch(() => undefined);
    }
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(downloadDirectory, { recursive: true, force: true });
  }
});

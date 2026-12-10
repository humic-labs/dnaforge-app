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
import { join } from 'node:path';
import {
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

test('imports a valid record and keeps a failed file from an unzipped Benchling folder', async () => {
  test.setTimeout(120_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'benchling-folder-source-'));
  const downloadDirectory = mkdtempSync(join(TEST_USERDATA_ROOT, 'benchling-folder-download-'));
  const exportFolder = join(downloadDirectory, 'Unzipped Benchling export');
  mkdirSync(join(exportFolder, 'Sequences'), { recursive: true });
  writeFileSync(
    join(exportFolder, 'Sequences', 'Folder-selected DNA (seq_FOLDERSELECT).gb'),
    'LOCUS       seq_FOLDERSELECT     8 bp    DNA     linear\n' +
      'DEFINITION  Folder-selected DNA.\n' +
      'ORIGIN\n' +
      '        1 acgtacgt\n' +
      '//\n'
  );
  writeFileSync(
    join(exportFolder, 'Sequences', 'Bad sequence (seq_BADSEQ12).gb'),
    'LOCUS       BADSEQ       12 bp    DNA     linear\n' +
      'DEFINITION  Intentionally invalid bases.\n' +
      'ORIGIN\n' +
      '        1 QWERTYUIOPZX\n' +
      '//\n'
  );

  let app: ElectronApplication | null = null;
  try {
    app = await launchOffline(userDataDir);
    const cleanupDiagnostics: string[] = [];
    const captureCleanupDiagnostic = (chunk: Buffer | string) => {
      const message = String(chunk);
      if (message.includes('superseded staging cleanup')) cleanupDiagnostics.push(message);
    };
    app.process().stdout?.on('data', captureCleanupDiagnostic);
    app.process().stderr?.on('data', captureCleanupDiagnostic);
    const page = await readyPage(app);
    const systemTempDir = await app.evaluate(({ app }) => app.getPath('temp'));
    const preparedExportsRoot = join(systemTempDir, 'dnaforge-benchling-prepared-exports');
    const preparedExportsBefore = directoryEntries(preparedExportsRoot);
    await installOpenDialogQueue(app, [[exportFolder]]);

    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav-migrations').click();
    await page.getByTestId('migration-source-start-benchling').click();
    await page.getByTestId('benchling-migration-choose-export').click();

    const destination = page.getByTestId('benchling-import-destination-step');
    await expect(destination).toContainText('2 entities found in Unzipped Benchling export', {
      timeout: 30_000,
    });
    await destination.getByTestId('benchling-import-confirm-destination').click();
    await waitForCompletion(page);
    await expect(page.getByTestId('benchling-migration-import-complete')).toContainText(
      'Imported with warnings'
    );
    await expect(page.getByTestId('benchling-migration-import-warnings')).toContainText(
      'Bad sequence (seq_BADSEQ12).gb'
    );

    try {
      await expect.poll(() => managedWorkspacePaths(userDataDir)).toHaveLength(1);
    } catch (error) {
      console.log('Best-effort staging cleanup diagnostics:', cleanupDiagnostics.join('\n'));
      throw error;
    }

    const workspacePath = managedWorkspacePath(userDataDir);
    await expect
      .poll(() => existsSync(join(workspacePath, '.forge', 'catalog.json')), {
        message: 'The completed import materializes its native workspace catalog',
        timeout: 30_000,
      })
      .toBe(true);
    const importedSequence = importedSequenceFromCatalog(workspacePath);
    await page.getByTestId('benchling-migration-open-workspace').click();
    await expect(page.getByTestId('benchling-migration-backdrop')).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(page.getByTestId('project-home')).toHaveCount(0);
    await expect
      .poll(async () => (await activeCanvasTab(page))?.type, { timeout: 30_000 })
      .toBe('sequence');
    await expect
      .poll(async () => (await activeCanvasTab(page))?.label, { timeout: 30_000 })
      .toBe(importedSequence.name);
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });
    const importedSequencePath = nativeWorkspaceEntityPhysicalRoot(importedSequence);
    if (!importedSequencePath) throw new Error('The imported sequence has no physical file.');
    const selectedRow = page.locator(
      `[data-entry-path=${JSON.stringify(join(workspacePath, importedSequencePath))}]`
    );
    await expect(selectedRow).toBeVisible({ timeout: 30_000 });
    await expect(selectedRow).toHaveAttribute('aria-selected', 'true');
    const workspaceRoot = page.locator(
      `[role="treeitem"][data-entry-path=${JSON.stringify(workspacePath)}]`
    );
    await expect(workspaceRoot).toContainText('Unzipped Benchling export');
    await expect(workspaceRoot).not.toHaveText(/^repo$/);

    expect(await readOpenDialogCalls(app)).toEqual([
      {
        title: 'Choose a Benchling export',
        properties: ['openFile', 'openDirectory'],
        filters: [{ name: 'Benchling ZIP exports', extensions: ['zip'] }],
        returnedPaths: [exportFolder],
      },
    ]);
    await expect.poll(() => directoryEntries(preparedExportsRoot)).toEqual(preparedExportsBefore);

    await restoreOpenDialog(app);
    await app.close();
    app = await launchOffline(userDataDir);
    const restartedPage = await readyPage(app);
    const restoredWorkspaceRoot = restartedPage.locator(
      `[role="treeitem"][data-entry-path=${JSON.stringify(workspacePath)}]`
    );
    await expect(restoredWorkspaceRoot).toBeVisible({ timeout: 30_000 });
    await expect(restoredWorkspaceRoot).toContainText('Unzipped Benchling export');
    await expect(restoredWorkspaceRoot).not.toHaveText(/^repo$/);
  } finally {
    if (app) {
      await restoreOpenDialog(app).catch(() => undefined);
      await app.close().catch(() => undefined);
    }
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(downloadDirectory, { recursive: true, force: true });
  }
});

async function launchOffline(userDataDir: string): Promise<ElectronApplication> {
  const { DESKTOP_DEV_PORT: _unused, ...env } = process.env;
  return _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: { ...env, ELECTRON_DISABLE_GPU: '1', NODE_ENV: 'test', WAYPOINT_TEST: '1' },
    timeout: 30_000,
  });
}

async function readyPage(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
  return page;
}

async function waitForCompletion(page: Page): Promise<void> {
  await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible({
    timeout: 90_000,
  });
}

function directoryEntries(path: string): string[] {
  try {
    return readdirSync(path).sort();
  } catch {
    return [];
  }
}

function managedWorkspacePath(userDataDir: string): string {
  const workspaceId = managedWorkspacePaths(userDataDir)[0];
  if (!workspaceId) throw new Error('The imported managed workspace was not created.');
  return workspaceId;
}

function managedWorkspacePaths(userDataDir: string): string[] {
  const managedRoot = join(userDataDir, 'managed-workspaces');
  return readdirSync(managedRoot)
    .map((entry) => join(managedRoot, entry, 'repo'))
    .filter((path) => existsDirectory(path));
}

function existsDirectory(path: string): boolean {
  try {
    return readdirSync(path).length >= 0;
  } catch {
    return false;
  }
}

function importedSequenceFromCatalog(workspacePath: string): NativeWorkspaceManifestAnyEntity {
  const catalog = JSON.parse(
    readFileSync(join(workspacePath, '.forge', 'catalog.json'), 'utf8')
  ) as NativeWorkspaceManifest;
  const sequence = catalog.entities.find((entity) => entity.type === 'sequence');
  if (!sequence) throw new Error('The sequence-only migration produced no sequence entity.');
  return sequence;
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

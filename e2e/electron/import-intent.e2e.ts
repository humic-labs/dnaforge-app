// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ElectronApplication, Page, TestInfo } from '@playwright/test';
import { waitForWorkspaceSyncDatabase } from '../../apps/desktop/src/db/workspace-sync-retry';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const strainSource = 'Name,Genotype\nE2E-4180 retained strain,deltaA\n';

async function importFiles(app: ElectronApplication) {
  await app.evaluate(({ Menu }) => {
    const pending = [...(Menu.getApplicationMenu()?.items ?? [])];
    while (pending.length) {
      const item = pending.shift()!;
      if (item.label === 'Import Files...') {
        setTimeout(() => item.click(), 0);
        return;
      }
      if (item.submenu) pending.push(...item.submenu.items);
    }
    throw new Error('Import Files application-menu item missing');
  });
}

async function capture(page: Page, testInfo: TestInfo, state: string) {
  await page.evaluate(() => document.fonts.ready);
  const repo = resolve('.');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  const startedAt = Date.now();
  const image = await page.screenshot({ type: 'png', animations: 'disabled', scale: 'device' });
  const context = await page.evaluate(
    (visibleState) => ({
      state: visibleState,
      fixture: 'e2e4180-strain-csv-v1',
      runtime: 'electron',
      theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      viewport: { width: innerWidth, height: innerHeight },
      devicePixelRatio,
    }),
    state
  );
  await testInfo.attach(state, { body: image, contentType: 'image/png' });
  await testInfo.attach(`${state}-provenance`, {
    body: JSON.stringify({
      source: { commit: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') },
      context,
      provenance: {
        schema: 'dnaforge.visual-capture.v1',
        provider: 'playwright.page.screenshot',
        startedAt,
        finishedAt: Date.now(),
        imageSha256: createHash('sha256').update(image).digest('hex'),
      },
    }),
    contentType: 'application/json',
  });
}

async function chooseDestination(page: Page, root: string, child?: string) {
  await page.getByTestId('import-destination-button').click();
  if (child) {
    const picker = page.getByTestId('import-location-picker');
    const rootRow = picker.getByTestId(`import-folder-picker-folder-${root}`);
    const expansionIcon = rootRow.locator('svg').first();
    const expanded = await expansionIcon.evaluate((icon) => icon.classList.contains('rotate-90'));
    if (!expanded) await rootRow.click();
    await expect(expansionIcon).toHaveClass(/(?:^|\s)rotate-90(?:\s|$)/);
    const row = picker.getByRole('treeitem').filter({ hasText: basename(child) });
    await row.click();
  } else {
    await page.getByTestId(`import-folder-picker-folder-${root}`).click();
  }
  await page.getByRole('button', { name: 'Use folder', exact: true }).click();
}

function entityFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? entityFiles(path)
      : entry.isFile() && entry.name.endsWith('.entity.json')
        ? [path]
        : [];
  });
}

test('general import keeps a scientific spreadsheet in the chosen project without registering its rows', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourceDirectory = testInfo.outputPath('external-source');
  mkdirSync(sourceDirectory, { recursive: true });
  const sourcePath = join(sourceDirectory, 'scientific-strains.csv');
  writeFileSync(sourcePath, strainSource);
  const destination = join(workspace.dir, basename(sourcePath));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const initialEntities = entityFiles(workspace.dir);
  const registeredStrains = () =>
    page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ nameLike: 'E2E-4180 retained strain' })
    );
  expect(await registeredStrains()).toEqual([]);
  await installOpenDialogQueue(electronApp, [[sourcePath], [sourcePath]]);
  try {
    await importFiles(electronApp);
    await expect(
      page.locator('[data-testid="import-wizard"], [data-testid="tabular-import-wizard"]')
    ).toBeVisible();
    await capture(page, testInfo, 'spreadsheet-result-choice');
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard).toBeVisible();
    await expect(page.getByTestId('tabular-import-wizard')).toHaveCount(0);
    await expect(wizard.getByTestId('import-review-row')).toHaveCount(1);
    await expect(wizard.getByTestId('import-review-row')).toContainText(basename(sourcePath));
    await expect(
      wizard.getByRole('button', { name: 'Keep spreadsheet', exact: true })
    ).toBeVisible();
    await expect(wizard.getByRole('button', { name: 'Create records', exact: true })).toBeVisible();
    await wizard.getByRole('button', { name: 'Keep spreadsheet', exact: true }).click();
    await chooseDestination(page, workspace.dir);
    expect(existsSync(destination)).toBe(false);
    expect(entityFiles(workspace.dir)).toEqual(initialEntities);
    expect(await registeredStrains()).toEqual([]);
    await wizard.getByTestId('import-cancel').click();
    await expect(wizard).toHaveCount(0);
    expect(existsSync(destination)).toBe(false);
    expect(entityFiles(workspace.dir)).toEqual(initialEntities);
    expect(await registeredStrains()).toEqual([]);
    await importFiles(electronApp);
    await expect(wizard).toBeVisible();
    await wizard.getByRole('button', { name: 'Keep spreadsheet', exact: true }).click();
    await chooseDestination(page, workspace.dir);
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    expect(existsSync(destination)).toBe(false);
    await wizard.getByTestId('import-confirm').click();
    await expect(wizard).toHaveCount(0);
    await expect.poll(() => existsSync(destination)).toBe(true);
    expect(readFileSync(destination, 'utf8')).toBe(strainSource);
    expect(readFileSync(sourcePath, 'utf8')).toBe(strainSource);
    expect(entityFiles(workspace.dir)).toEqual(initialEntities);
    expect(await registeredStrains()).toEqual([]);
    await expect(fileTreeItemByName(page, basename(destination))).toBeVisible();
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    expect(errors).toEqual([]);
    const calls = await readOpenDialogCalls(electronApp);
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.returnedPaths[0] === sourcePath)).toBe(true);
    await capture(page, testInfo, 'spreadsheet-kept-in-project');
  } finally {
    await restoreOpenDialog(electronApp);
  }
});

test('creating records from a spreadsheet uses the selected nested folder and retained native review', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourceDirectory = testInfo.outputPath('external-record-source');
  mkdirSync(sourceDirectory, { recursive: true });
  const sourcePath = join(sourceDirectory, 'record-strains.csv');
  writeFileSync(sourcePath, strainSource);
  const target = join(workspace.dir, 'scientific-imports');
  mkdirSync(target);
  const destination = join(target, basename(sourcePath));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await installOpenDialogQueue(electronApp, [[sourcePath]]);
  try {
    await importFiles(electronApp);
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard).toBeVisible();
    await chooseDestination(page, workspace.dir, target);
    await wizard.getByRole('button', { name: 'Create records', exact: true }).click();
    await wizard.getByLabel('Record type', { exact: true }).selectOption('strain');
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    await expect(page.getByTestId('tabular-import-wizard')).toHaveCount(0);
    await expect(page.getByTestId('lims-import-wizard')).toHaveCount(0);
    expect(existsSync(destination)).toBe(false);
    expect(entityFiles(target)).toEqual([]);
    expect(readFileSync(sourcePath, 'utf8')).toBe(strainSource);
    await capture(page, testInfo, 'scientific-record-review');
    await wizard.getByTestId('import-confirm').click();
    await expect(wizard).toHaveCount(0);
    await expect(
      page.getByTestId('toast-success').getByText('Imported 1 item', { exact: true })
    ).toBeVisible();
    await expect.poll(() => entityFiles(target).length).toBe(1);
    const [artifactPath] = entityFiles(target);
    const saved = JSON.parse(readFileSync(artifactPath, 'utf8'));
    expect(saved).toMatchObject({
      name: 'E2E-4180 retained strain',
      fields: { genotypeCanonical: 'deltaA' },
    });
    const project = await page.evaluate(async (path) => {
      const rows = await window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path = ?',
        [path]
      );
      if (rows.length !== 1) throw new Error('Imported records require one exact owning project');
      return rows[0].id;
    }, workspace.dir);
    const rows = await waitForWorkspaceSyncDatabase(async () => {
      const result = await page.evaluate(
        (id) =>
          window.electronAPI.lims.queryEntities({ id }).catch((error: unknown) => {
            if (error instanceof Error) return error.message;
            throw error;
          }),
        saved.id
      );
      if (typeof result === 'string') throw new Error(result);
      return result;
    });
    expect(rows).toEqual([
      expect.objectContaining({
        id: saved.id,
        kind: 'strain',
        workspaceId: project,
        fields: expect.objectContaining({ genotypeCanonical: 'deltaA' }),
      }),
    ]);
    expect(readFileSync(destination, 'utf8')).toBe(strainSource);
    expect(readFileSync(sourcePath, 'utf8')).toBe(strainSource);
    expect(existsSync(join(workspace.dir, basename(sourcePath)))).toBe(false);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    expect(errors).toEqual([]);
    await testInfo.attach('scientific-record-output', {
      body: JSON.stringify({ sourcePath, destination, artifactPath, saved }),
      contentType: 'application/json',
    });
  } finally {
    await restoreOpenDialog(electronApp);
  }
});

test('Import project creates or reopens its own project with the source contents at its root', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourcePath = testInfo.outputPath('source-project');
  mkdirSync(sourcePath, { recursive: true });
  const marker = 'e2e4180-project-marker.txt';
  writeFileSync(join(sourcePath, marker), '# Imported project\n');
  const roots = () =>
    page.evaluate(() =>
      (
        window as unknown as { __test: { getWorkspaceRootPaths(): string[] } }
      ).__test.getWorkspaceRootPaths()
    );
  const before = await roots();
  await installOpenDialogQueue(electronApp, [[sourcePath], [sourcePath]]);
  try {
    await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
    await page.getByTestId('project-switcher-import').click();
    await expect
      .poll(
        async () =>
          (await page.getByTestId('import-wizard').isVisible()) ||
          (await roots()).some((root) => existsSync(join(root, marker)))
      )
      .toBe(true);
    await capture(page, testInfo, 'whole-project-import-result');
    await expect(page.getByTestId('import-wizard')).toHaveCount(0);
    const after = await roots();
    const imported = after.filter((root) => existsSync(join(root, marker)));
    expect(imported).toHaveLength(1);
    expect(imported[0]).not.toBe(workspace.dir);
    expect(after.filter((root) => !before.includes(root))).toEqual(imported);
    expect(readFileSync(join(imported[0], marker), 'utf8')).toBe('# Imported project\n');
    expect(existsSync(join(imported[0], basename(sourcePath), marker))).toBe(false);
    expect(existsSync(join(workspace.dir, basename(sourcePath)))).toBe(false);
    await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
    await page.getByTestId('project-switcher-import').click();
    await expect.poll(async () => (await readOpenDialogCalls(electronApp)).length).toBe(2);
    await expect(page.getByTestId('project-switcher-popover')).toHaveCount(0);
    await expect(page.getByTestId('import-wizard')).toHaveCount(0);
    await expect.poll(roots).toEqual(after);
    expect(readFileSync(join(sourcePath, marker), 'utf8')).toBe('# Imported project\n');
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
  } finally {
    await restoreOpenDialog(electronApp);
  }
});

// @electron-lane linux
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';

test('sequence presentation uses its package name throughout menus, rename and reopen', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const failures: string[] = [];
  await page.waitForFunction(
    () =>
      !!(
        window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: unknown };
        }
      ).__scenarios?.applyDevScenarioPreset
  );
  await page.evaluate(async () => {
    await (
      window as unknown as {
        __scenarios: { applyDevScenarioPreset(id: string): Promise<void> };
      }
    ).__scenarios.applyDevScenarioPreset('sequence-package-metadata');
  });
  const root = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
  await page.evaluate(async (path) => {
    await (
      window as unknown as {
        __test: { mountFolderInPlace(path: string): Promise<void> };
      }
    ).__test.mountFolderInPlace(path);
  }, root);
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /rename|sequence|FileBrowser|IPC|No handler|workspace directory/i.test(message.text())
    ) {
      failures.push(message.text());
    }
  });
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const product = join(packageRoot, 'physical-pUC19.gb');
  const metadata = join(packageRoot, '.forge', 'plasmid.json');
  const before = readFileSync(product, 'utf8');
  const packageId = (JSON.parse(readFileSync(metadata, 'utf8')) as { id: string }).id;
  const header = page.getByTestId('sequence-info-path');
  await expect(header).toHaveText('pUC19 sequence');
  await expect(header).toHaveAttribute('title', 'pUC19 sequence');
  await page.getByRole('button', { name: 'Close metadata' }).click();
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  const projectRoot = page.locator(`[role="treeitem"][data-entry-path="${root}"]`);
  if ((await projectRoot.getAttribute('aria-expanded')) !== 'true') await projectRoot.click();
  const project = page.locator(`[data-workspace-root-path="${root}"]`);
  const retryListing = project.getByRole('button', { name: 'Retry', exact: true });
  if (await retryListing.isVisible()) await retryListing.click();
  const sequenceFolder = page.locator(
    `[data-testid="file-tree-item"][data-entry-path="${join(root, 'sequences')}"]`
  );
  if ((await sequenceFolder.getAttribute('aria-expanded')) !== 'true') await sequenceFolder.click();
  const row = page.locator(`[data-testid="file-tree-item"][data-entry-path="${packageRoot}"]`);
  await expect(row).toContainText('pUC19 sequence');
  await expect(row).not.toContainText('pUC19-package');
  await expect(row).not.toContainText('physical-pUC19.gb');
  await expect(row).toHaveAttribute('title', 'pUC19 sequence');

  await row.click();
  await page.keyboard.press('F2');
  const drawer = page.getByTestId('sequence-metadata-drawer');
  const name = drawer.getByRole('textbox', { name: 'Name' });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('pUC19 sequence');
  await expect(name).not.toHaveAttribute('readonly');
  await drawer.getByRole('button', { name: 'Close metadata' }).click();

  await row.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'File actions for pUC19 sequence' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('pUC19 sequence');
  await expect(name).not.toHaveAttribute('readonly');
  await name.fill('Renamed pUC19.v2');
  await name.press('Enter');
  await expect
    .poll(() => (JSON.parse(readFileSync(metadata, 'utf8')) as { name: string }).name)
    .toBe('Renamed pUC19.v2');
  await expect(header).toHaveText('Renamed pUC19.v2');
  await expect(row).toContainText('Renamed pUC19.v2');
  expect(existsSync(product)).toBe(true);
  expect(readFileSync(product, 'utf8')).toBe(before);
  expect(existsSync(join(root, 'sequences', 'Renamed pUC19.v2'))).toBe(false);
  await drawer.getByRole('button', { name: 'Close metadata' }).click();

  await page.evaluate(
    ({ packageId, packageRoot }) => {
      const store = window.__canvasStore.getState();
      const panelId = store.splitPanel('main', 'horizontal');
      store.openTab(panelId, {
        type: 'sequence',
        entityId: packageId,
        label: 'Renamed pUC19.v2.gb',
        sequenceDocument: { kind: 'managed-sequence', packageId, packageRoot },
      });
    },
    { packageId, packageRoot }
  );
  const sequenceTab = page.locator('[data-tab-type="sequence"]').first();
  await sequenceTab.click({ button: 'right' });
  await page.getByText('Merge pane with...', { exact: true }).hover();
  const mergePaneMenu = page.getByRole('menu', { name: 'Merge pane with...' });
  await expect(mergePaneMenu).toContainText('Renamed pUC19.v2');
  await expect(mergePaneMenu).not.toContainText('physical-pUC19.gb');
  await expect(mergePaneMenu).not.toContainText('pUC19-package');
  await expect(page.getByTestId('tab-context-menu')).not.toContainText('physical-pUC19.gb');
  await expect(page.getByTestId('tab-context-menu')).not.toContainText('pUC19-package');
  await page
    .getByTestId('tab-context-menu')
    .getByRole('menuitem', { name: 'Show in Project' })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__workspaceStore.getState().selectedPath))
    .toBe(packageRoot);

  const tabStrip = page.locator('[data-tab-bar="main"]');
  const stripBox = await tabStrip.boundingBox();
  expect(stripBox).not.toBeNull();
  if (!stripBox) throw new Error('The native tab strip is missing.');
  await tabStrip.click({
    button: 'right',
    position: { x: stripBox.width - 8, y: stripBox.height / 2 },
  });
  await page.getByText('Merge tabs with...', { exact: true }).hover();
  const mergeTabsMenu = page.getByRole('menu', { name: 'Merge tabs with...' });
  await expect(mergeTabsMenu).toContainText('Renamed pUC19.v2');
  await expect(mergeTabsMenu).not.toContainText('physical-pUC19.gb');
  await expect(mergeTabsMenu).not.toContainText('pUC19-package');
  await page.keyboard.press('Escape');

  await page.evaluate((id) => {
    const state = window.__canvasStore.getState();
    for (const [panelId, panel] of Object.entries(state.panels)) {
      for (const tab of [...panel.tabs]) {
        if (tab.type === 'sequence' && tab.entityId === id) state.closeTab(panelId, tab.id);
      }
    }
  }, packageId);
  await row.dblclick();
  await expect(page.getByTestId('sequence-info-path')).toHaveText('Renamed pUC19.v2');
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('canvas-missing-file-tab')).toHaveCount(0);
  await expect(page.locator(`[data-tab-label="Renamed pUC19.v2"]`)).toHaveCount(1);
  expect(failures).toEqual([]);
});

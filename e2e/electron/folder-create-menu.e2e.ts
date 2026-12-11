// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { createNativeWorkflowProject } from './helpers/native-workflow-telemetry';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { openLimsRegistry } from './lims-shared';

test('folder creation separates destination actions from global project import', async ({
  page,
}, info) => {
  const root = await createNativeWorkflowProject(page, 'Folder menu scope');
  let picker = await openRootAddPicker(page, root);
  await expect(picker).toHaveAttribute('data-destination-path', root);
  const types = [
    'Notebook Entry',
    'Assembly',
    'DNA sequences',
    'DNA oligos',
    'RNA oligos',
    'Strains',
    'Proteins',
    'More Registry types…',
  ];
  for (const name of types)
    await expect(picker.getByRole('menuitem', { name, exact: true })).toBeVisible();
  for (const name of ['Import a project', 'Import with agent', 'Migrate from Benchling'])
    await expect(picker.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
  const folderBox = await page.getByRole('menu', { name: /^Add to folder / }).boundingBox();
  if (!folderBox) throw new Error('Folder Add menu has no visible bounds');
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  expect(folderBox.y).toBeGreaterThanOrEqual(0);
  expect(folderBox.y + folderBox.height).toBeLessThanOrEqual(viewport.height);
  await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
  const sequenceActions = page.getByRole('menu', { name: 'DNA sequences actions', exact: true });
  await expect(
    sequenceActions.getByRole('menuitem', { name: 'Create', exact: true })
  ).toBeEnabled();
  await expect(
    sequenceActions.getByRole('menuitem', { name: 'Import', exact: true })
  ).toBeEnabled();
  await picker.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const name = page.locator('[data-testid="file-tree-item"] input');
  await expect(name).toHaveValue('Untitled');
  await name.fill('Scoped folder notebook');
  await name.press('Enter');
  const created = join(root, 'Scoped folder notebook', '.forge', 'notebook.json');
  await expect.poll(() => existsSync(created)).toBe(true);
  await expect(page.getByRole('tab', { selected: true })).toContainText('Scoped folder notebook');
  await openLimsRegistry(page);
  await page.getByTestId('lims-registry-add-button').click();
  picker = page.getByTestId('explorer-add-picker');
  await expect(picker).toHaveAttribute('data-launch-source', 'registry');
  await expect(
    picker.getByRole('menuitem', { name: 'Import a project', exact: true })
  ).toBeEnabled();
  await expect(
    picker.getByRole('menuitem', { name: 'Import with agent', exact: true })
  ).toBeEnabled();
  await expect(picker.locator('[role="menuitem"]:disabled')).toHaveCount(0);
  const registryBox = await page
    .getByRole('menu', { name: 'Add to project or folder', exact: true })
    .boundingBox();
  if (!registryBox) throw new Error('Registry Add menu has no visible bounds');
  expect(registryBox.y).toBeGreaterThanOrEqual(0);
  expect(registryBox.y + registryBox.height).toBeLessThanOrEqual(viewport.height);
  await info.attach(
    'folder-create-menu.json',
    jsonAttachment({
      root,
      created,
      types,
      folderBox,
      registryBox,
      scope:
        'Actual native UI inventory and viewport before action. No Windows, first-run or complete E2E-1527 qualification claim.',
    })
  );
});

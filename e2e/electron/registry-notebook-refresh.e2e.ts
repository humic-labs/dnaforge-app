// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

import type { LimsEntity } from '../../apps/desktop/src/shared/lims';
import { expect, test } from './electron-fixtures';
import { openLimsRegistry, expandLimsRegistry } from './lims-shared';

async function openRegistry(page: Page, name: string): Promise<void> {
  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill(name);
}

async function notebookRows(page: Page, name: string): Promise<LimsEntity[]> {
  return page.evaluate(
    (queryName) =>
      window.electronAPI.lims.queryEntities({
        kind: 'notebook',
        nameLike: queryName,
        includeArchived: true,
      }),
    name
  );
}

test('notebook rename, external move, Registry open, and archive retain identity and current metadata', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (
      ['error', 'warning'].includes(message.type()) &&
      /notebook registration failed|Failed to rename backing notebook|Failed to update page title|LIMS|No handler/i.test(
        message.text()
      )
    ) {
      failures.push(message.text());
    }
  });
  const namePrefix = 'Registry notebook';
  const originalName = `${namePrefix} before`;
  const renamedName = `${namePrefix} after`;
  const body = 'Notebook Registry metadata follows the current package.';

  await page.evaluate(
    async ({ root, title }) => {
      const bridge = window.__test as typeof window.__test & {
        createNotebookArtifact: (context: {
          workspaceRoot: string;
          parentPath: string;
          artifactTitle: string;
          artifactFileName: string;
        }) => Promise<void>;
      };
      await bridge.createNotebookArtifact({
        workspaceRoot: root,
        parentPath: root,
        artifactTitle: title,
        artifactFileName: title,
      });
    },
    { root: workspace.dir, title: originalName }
  );
  const tab = page.locator(`[role="tab"][data-tab-label="${originalName}"]`);
  await expect(tab).toBeVisible();
  await page.locator('.ProseMirror').click();
  await page.keyboard.type(body);
  await expect
    .poll(() => {
      const path = join(workspace.dir, originalName, `${originalName}.md`);
      return existsSync(path) && readFileSync(path, 'utf8').includes(body);
    })
    .toBe(true);
  const [before] = await notebookRows(page, originalName);
  expect(before?.id).toContain('::');
  expect(before.fields.packagePath).toBe(join(workspace.dir, originalName));

  await openRegistry(page, namePrefix);
  await page.getByTestId(`lims-registry-row-${before.id}`).click();
  const metadata = page.getByTestId('lims-registry-preview').getByTestId('entity-details-panel');
  await metadata.getByRole('button', { name: 'Edit Name', exact: true }).click();
  const renameInput = metadata.getByRole('textbox', { name: 'Name', exact: true });
  await renameInput.fill(renamedName);
  await metadata.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(metadata).toHaveAttribute('data-editing', 'false');
  await page.getByTestId('lims-registry-collapse').click();
  await expect(page.locator(`[role="tab"][data-tab-label="${renamedName}"]`)).toBeVisible();
  await expect
    .poll(async () => (await notebookRows(page, renamedName))[0]?.fields.packagePath)
    .toBe(join(workspace.dir, renamedName));
  const [renamed] = await notebookRows(page, renamedName);
  expect(renamed.id).toBe(before.id);
  expect(renamed.registryId).toBe(before.registryId);
  expect(existsSync(join(workspace.dir, originalName))).toBe(false);

  const parent = join(workspace.dir, 'experiments');
  mkdirSync(parent);
  const movedRoot = join(parent, renamedName);
  renameSync(join(workspace.dir, renamedName), movedRoot);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  try {
    await expect
      .poll(async () => (await notebookRows(page, renamedName))[0]?.fields.packagePath, {
        timeout: 30_000,
      })
      .toBe(movedRoot);
  } catch (error) {
    const remountState = await page.evaluate(
      async ({ entityId, workspaceRoot }) => ({
        folders: window.__workspaceStore.getState().folders,
        discovery: await window.electronAPI.workspace.discoverArtifacts({
          rootPath: workspaceRoot,
          knownFiles: [],
        }),
        bindings: await window.electronAPI.db.select(
          'SELECT entity_id,path,status FROM catalog_entity_files WHERE entity_id = ?',
          [entityId]
        ),
        catalog: await window.electronAPI.db.select(
          'SELECT id,name,workspace_id FROM catalog_entities WHERE id = ?',
          [entityId]
        ),
        pages: await window.electronAPI.db.select(
          'SELECT id,title,content FROM pages WHERE id = ?',
          [entityId]
        ),
        contentBases: await window.electronAPI.db.select(
          'SELECT * FROM entity_projection_sources WHERE entity_id = ?',
          [entityId]
        ),
        registry: await window.electronAPI.lims.queryEntities({
          id: entityId,
          includeArchived: true,
        }),
      }),
      { entityId: before.id, workspaceRoot: workspace.dir }
    );
    await test
      .info()
      .attach('notebook-remount-state', jsonAttachment({ movedRoot, remountState }, 2));
    throw error;
  }
  const [moved] = await notebookRows(page, renamedName);
  expect(moved.id).toBe(before.id);
  expect(moved.registryId).toBe(before.registryId);

  await openRegistry(page, renamedName);
  const row = page.getByTestId(`lims-registry-row-${before.id}`);
  await expect(row).toContainText(renamedName);
  await row.click();
  await page
    .getByTestId('lims-registry-preview')
    .getByRole('button', { name: 'Open', exact: true })
    .click();

  await expect(page.getByTestId('lims-registry-overlay')).toBeHidden();
  await expect(page.locator('.ProseMirror')).toBeVisible();
  await expect(page.locator('.ProseMirror')).toContainText(body);
  await expect(page.getByTestId('canvas-missing-file-tab')).toHaveCount(0);

  await openRegistry(page, renamedName);
  await page.getByTestId(`lims-registry-row-${before.id}`).click();
  await page
    .getByTestId('lims-registry-preview')
    .getByRole('button', { name: 'Archive', exact: true })
    .click();
  await expect.poll(async () => (await notebookRows(page, renamedName))[0]?.tombstone).toBe(true);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect.poll(async () => (await notebookRows(page, renamedName))[0]?.tombstone).toBe(true);
  const [archived] = await notebookRows(page, renamedName);
  expect(archived.id).toBe(before.id);
  expect(archived.fields.packagePath).toBe(movedRoot);
  expect(
    await page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), before.id)
  ).toEqual([]);
  expect(failures).toEqual([]);
});

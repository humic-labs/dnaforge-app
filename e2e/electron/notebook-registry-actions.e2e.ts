// @electron-lane linux
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { expect, test } from './electron-fixtures';
import {
  ensureOriginalProjectForRegistryFixture,
  expandLimsRegistry,
  openLimsRegistry,
  setRegistryArchived,
} from './lims-shared';

async function openRegistryRecord(page: Page, name: string, id: string) {
  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill(name);
  await page.getByTestId(`lims-registry-row-${id}`).click();
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview).toBeVisible();
  return preview;
}

test('file-backed notebooks hide Undo while Archive and Restore preserve their saved identity and content', async ({
  page,
  workspace,
}, info) => {
  const name = 'E2E4946 notebook';
  const content = 'Notebook content must survive Registry Archive and Restore.';
  await page
    .getByRole('button', { name: `Create in ${basename(workspace.dir)}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const filename = page.getByTestId('file-tree-rename-input');
  await filename.fill(name);
  await filename.press('Enter');
  await expect(filename).toHaveCount(0);
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await editor.fill(content);
  await editor.press('ControlOrMeta+s');

  const paths = notebookPackagePaths(join(workspace.dir, name));
  await expect
    .poll(() => existsSync(paths.markdownPath) && readFileSync(paths.markdownPath, 'utf8'))
    .toContain(content);
  const savedMarkdown = readFileSync(paths.markdownPath, 'utf8');
  const savedMetadata = JSON.parse(readFileSync(paths.metaPath, 'utf8'));
  const rows = () =>
    page.evaluate(
      (title) =>
        window.electronAPI.lims.queryEntities({
          kind: 'notebook',
          nameLike: title,
          includeArchived: true,
        }),
      name
    );
  await expect.poll(async () => (await rows()).length).toBe(1);
  const [original] = await rows();
  expect(original.id).toContain('::');
  expect(original.fields.packagePath).toBe(paths.root);
  const current = () =>
    page.evaluate(
      async (id) => (await window.electronAPI.lims.queryEntities({ id, includeArchived: true }))[0],
      original.id
    );
  const expectSavedNotebook = async (archived: boolean) => {
    const record = await current();
    expect(record.id).toBe(original.id);
    expect(record.registryId).toBe(original.registryId);
    expect(record.fields.packagePath).toBe(paths.root);
    expect(record.tombstone).toBe(archived);
    expect(readFileSync(paths.markdownPath, 'utf8')).toBe(savedMarkdown);
    expect(JSON.parse(readFileSync(paths.metaPath, 'utf8')).id).toBe(savedMetadata.id);
  };

  let preview = await openRegistryRecord(page, name, original.id);
  await info.attach('notebook-registry-actions', {
    body: await preview.screenshot(),
    contentType: 'image/png',
  });
  await expect(preview.getByRole('button', { name: 'Undo last change', exact: true })).toHaveCount(
    0
  );
  await expect(preview.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();
  await preview.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect.poll(async () => (await current()).tombstone).toBe(true);
  await expectSavedNotebook(true);

  await setRegistryArchived(page, true);
  preview = await openRegistryRecord(page, name, original.id);
  await expect(preview.getByRole('button', { name: 'Undo last change', exact: true })).toHaveCount(
    0
  );
  await expect(preview.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  await preview.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect.poll(async () => (await current()).tombstone).toBe(false);
  await expectSavedNotebook(false);
  await setRegistryArchived(page, false);
  preview = await openRegistryRecord(page, name, original.id);
  await expect(preview.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();
  await expect(preview.getByRole('button', { name: 'Undo last change', exact: true })).toHaveCount(
    0
  );
  await info.attach('restored-notebook-registry-actions', {
    body: await preview.screenshot(),
    contentType: 'image/png',
  });

  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expectSavedNotebook(false);

  await ensureOriginalProjectForRegistryFixture(page);
  const ordinaryId = 'e2e4946-ordinary-registry-oligo';
  await page.evaluate(async (id) => {
    await window.electronAPI.lims.registerEntity({
      id,
      kind: 'oligo',
      name: 'E2E4946 ordinary primer',
      fields: {
        sequence: { mode: 'inline', bases: 'GTAAAACGACGGCCAGT', topology: 'linear', length: 17 },
        use: 'primer',
      },
    });
    await window.electronAPI.lims.updateEntity({ id, name: 'E2E4946 ordinary primer edited' });
  }, ordinaryId);
  preview = await openRegistryRecord(page, 'E2E4946 ordinary primer', ordinaryId);
  await expect(
    preview.getByRole('button', { name: 'Undo last change', exact: true })
  ).toBeVisible();
  await preview.getByRole('button', { name: 'Undo last change', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0]?.name,
        ordinaryId
      )
    )
    .toBe('E2E4946 ordinary primer');
  await info.attach('notebook-lifecycle-and-ordinary-undo', {
    body: JSON.stringify({
      original,
      restored: await current(),
      savedMetadataId: savedMetadata.id,
    }),
    contentType: 'application/json',
  });
});

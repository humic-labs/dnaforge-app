// @electron-lane linux
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { collectLimsRuntimeFailures } from './lims-shared';

test('creates and edits a registry schema in the visible table', async ({
  page,
  workspace,
}, testInfo) => {
  test.setTimeout(90_000);
  const failures = collectLimsRuntimeFailures(page);
  await page.getByTestId('lims-button').click();
  await page.getByTestId('lims-registry-expand').click();
  await page.getByRole('button', { name: 'Schemas' }).click();

  const manager = page.getByRole('region', { name: 'Registry schemas' });
  await expect(manager).toBeVisible();
  await expect(page.getByTestId('settings-nav-registry')).toHaveCount(1);
  await expect(page.getByTestId('settings-nav-organization-registry')).toHaveCount(0);
  await manager.getByTestId('registry-schema-sequence').click();
  await expect(manager.getByTestId('schema-inherited-fields')).toContainText('Genetic code');
  await expect(manager.getByTestId('schema-inherited-fields')).not.toContainText('Size');

  await manager.getByRole('button', { name: 'New schema' }).click();
  await manager.getByLabel('Schema name').fill('Review specimen');
  await manager.getByRole('button', { name: 'Add field' }).click();
  await manager.getByLabel('Field 1 label').fill('Batch');
  await manager.getByRole('button', { name: 'Create schema' }).click();
  await expect(manager.getByTestId('registry-schema-review_specimen')).toBeVisible();
  await expect(manager.getByTestId('schema-own-fields')).toContainText('Batch');

  const fieldsTable = await manager.getByTestId('schema-own-fields').elementHandle();
  await manager.getByRole('button', { name: 'Edit schema' }).click();
  await expect(manager.getByLabel('Field 1 label')).toBeEditable();
  await expect.poll(() => fieldsTable?.evaluate((table) => table.isConnected)).toBe(true);
  await manager.getByRole('button', { name: 'Add field' }).click();
  await manager.getByLabel('Field 2 label').fill('Source');
  await manager.getByRole('button', { name: 'Save changes' }).click();
  await expect(manager.getByTestId('registry-schema-review_specimen')).toContainText('v2');
  await expect(manager.getByTestId('schema-own-fields')).toContainText('Source');

  await expect
    .poll(() =>
      page.evaluate(async () => {
        const schemas = await window.electronAPI.lims.listSchemas();
        const schema = schemas.find((candidate) => candidate.entityKind === 'review_specimen');
        return schema
          ? { version: schema.version, keys: schema.fields.map((field) => field.key) }
          : null;
      })
    )
    .toEqual({ version: 2, keys: ['batch', 'source'] });

  await expect(manager).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('registry-schema-manager.png'),
    animations: 'disabled',
  });
  const definition = await page.evaluate(async () =>
    (await window.electronAPI.lims.listSchemas()).find(
      (schema) => schema.entityKind === 'review_specimen'
    )
  );
  expect(definition).toBeDefined();
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'More Registry types…' }).click();
  await page
    .getByRole('menu', { name: 'More Registry types… actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const dialog = page.getByTestId('entity-creation-dialog');
  await dialog.getByTestId('schema-entity-type-review_specimen').click();
  await dialog.getByTestId('schema-entity-name-input').fill('Review specimen record');
  await dialog.getByText('More details', { exact: true }).click();
  await dialog.getByTestId('schema-entity-field-batch').fill('Batch A');
  await dialog.getByTestId('schema-entity-field-source').fill('Freezer 2');
  await dialog.getByRole('button', { name: 'Create Review specimen', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  const artifacts = readdirSync(workspace.dir).filter((name) => name.endsWith('.entity.json'));
  expect(artifacts).toHaveLength(1);
  const artifact = JSON.parse(readFileSync(join(workspace.dir, artifacts[0]), 'utf8'));
  expect(artifact).toMatchObject({
    kind: 'review_specimen',
    name: 'Review specimen record',
    fields: { batch: 'Batch A', source: 'Freezer 2' },
    schemaRevisionId: definition!.currentRevisionId,
    schemaSnapshot: {
      schemaId: definition!.schemaId,
      schemaRevisionId: definition!.currentRevisionId,
      version: 2,
    },
  });
  expect(
    await page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), artifact.id)
  ).toEqual([expect.objectContaining({ id: artifact.id, kind: 'review_specimen' })]);
  expect(failures).toEqual([]);
});

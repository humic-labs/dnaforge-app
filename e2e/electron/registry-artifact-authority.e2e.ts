// @electron-lane linux
import { setRegistryArchived } from './lims-shared';
import { userMessage } from '../../packages/core/user-messages/src/index';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import {
  openLimsRegistry,
  expandLimsRegistry,
  openImportWizard,
  proceedPastDestination,
  applyImport,
  collectLimsRuntimeFailures,
} from './lims-shared';
import {
  entityArtifactSchemaSnapshot,
  parseEntityArtifact,
  serializeEntityArtifact,
  ENTITY_ARTIFACT_CURRENT_SCHEMA,
} from '../../apps/desktop/src/shared/entity-artifact';
import { deleteLimsEntityProjection } from './helpers/lims-audit-oracle';

function publishedArtifact(path: string) {
  try {
    return parseEntityArtifact(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  }
}

test('generic record files retain frozen schema, Undo, archive and identity through desktop reconstruction', async ({
  page,
  electronApp,
}) => {
  test.setTimeout(120_000);
  const failures = collectLimsRuntimeFailures(page);
  await openLimsRegistry(page);
  await openImportWizard(page, 'strain');
  await page.getByTestId('lims-import-drop-input').setInputFiles({
    name: 'registry-authority.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Genotype\nAuthority strain,recA1\n'),
  });
  await proceedPastDestination(page);
  await applyImport(page);
  await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
  const initial = await page.evaluate(async () => {
    const [entity] = await window.electronAPI.lims.queryEntities({
      kind: 'strain',
      nameLike: 'Authority strain',
    });
    const [owner] = await window.electronAPI.db.select<Array<{ path: string }>>(
      'SELECT path FROM workspaces WHERE id=?',
      [entity.workspaceId]
    );
    return { entity, root: owner.path };
  });
  const locator = initial.entity.fields.artifact as { relativePath: string };
  const path = join(initial.root, locator.relativePath);
  const document = parseEntityArtifact(readFileSync(path, 'utf8'));
  expect(document).toMatchObject({
    schema: ENTITY_ARTIFACT_CURRENT_SCHEMA,
    archived: false,
    schemaRevisionId: initial.entity.schemaRevisionId,
  });

  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill('Authority strain');
  const row = page.getByTestId(`lims-registry-row-${initial.entity.id}`);
  const tabsBeforeSelection = await page.locator('[role="tab"][data-tab-type="record"]').count();
  await row.click();
  await expect(page.getByTestId('lims-registry-preview')).toHaveAttribute(
    'data-entity-id',
    initial.entity.id
  );
  await expect(page.locator('[role="tab"][data-tab-type="record"]')).toHaveCount(
    tabsBeforeSelection
  );
  await expect(page.getByTestId('lims-registry-preview').getByRole('textbox')).toHaveCount(0);
  await row.getByRole('button', { name: 'Open Authority strain', exact: true }).click();
  const editor = page.getByTestId('entity-record-tab');
  await expect(editor).toHaveAttribute('data-entity-id', initial.entity.id);
  await expect(editor).toHaveAttribute('data-workspace-id', String(initial.entity.workspaceId));
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    'Authority strain'
  );
  await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Authority strain edited');
  await editor.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
  await editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true }).click();
  await editor
    .getByRole('textbox', { name: 'Canonical genotype', exact: true })
    .fill('recA1 ΔlacZ');
  await editor.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(editor.getByTestId('entity-details-panel')).toHaveAttribute('data-editing', 'false');
  await expect
    .poll(() => publishedArtifact(path))
    .toMatchObject({
      id: initial.entity.id,
      name: 'Authority strain edited',
      fields: { ...document.fields, genotypeCanonical: 'recA1 ΔlacZ' },
      relationships: document.relationships,
      schemaRevisionId: initial.entity.schemaRevisionId,
    });
  const saved = await page.evaluate(
    async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0],
    initial.entity.id
  );
  expect(saved.workspaceId).toBe(initial.entity.workspaceId);
  expect(saved.registryId).toBe(initial.entity.registryId);
  await page.getByRole('button', { name: 'Close Authority strain edited', exact: true }).click();
  await expect(editor).toHaveCount(0);

  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill('Authority strain');
  await row.click();
  await row.getByRole('button', { name: 'Open Authority strain edited', exact: true }).click();
  await expect(editor).toHaveAttribute('data-entity-id', initial.entity.id);
  await expect(editor).toHaveAttribute('data-workspace-id', String(initial.entity.workspaceId));
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    'Authority strain edited'
  );
  await expect(
    editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true })
  ).toContainText('recA1 ΔlacZ');
  await page.getByRole('button', { name: 'Close Authority strain edited', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill('Authority strain');
  await row.click();
  await page.getByTestId('lims-registry-preview-undo').click();
  await expect.poll(() => publishedArtifact(path)?.name).toBe('Authority strain');
  expect(publishedArtifact(path)?.fields.genotypeCanonical).toBe(document.fields.genotypeCanonical);
  await page.getByTestId('lims-registry-preview-archive').click();
  await expect.poll(() => publishedArtifact(path)).toMatchObject({ archived: true });
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        async (id) =>
          (await window.electronAPI.lims.queryEntities({ id, includeArchived: true }))[0]
            ?.tombstone,
        initial.entity.id
      )
    )
    .toBe(true);
  expect(parseEntityArtifact(readFileSync(path, 'utf8'))).toMatchObject({ archived: true });

  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill('Authority strain');
  await setRegistryArchived(page, true);
  await row.click();
  await page.getByTestId('lims-registry-preview-restore').click();
  await expect.poll(() => publishedArtifact(path)).toMatchObject({ archived: false });

  await expect(page.getByTestId('lims-registry-preview-archive')).toBeEnabled();
  await expect(page.getByTestId('lims-registry-preview-restore')).toHaveCount(0);
  const restored = await page.evaluate(
    async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0],
    initial.entity.id
  );
  expect(restored.registryId).toBe(initial.entity.registryId);

  expect(await deleteLimsEntityProjection(electronApp, initial.entity.id)).toBe(1);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(
          async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0]?.registryId,
          initial.entity.id
        ),
      { timeout: 30_000 }
    )
    .toBe(initial.entity.registryId);
  expect(failures).toEqual([]);
});

test('rejected import Undo preserves the edited record file and shows its refusal', async ({
  page,
}) => {
  const failures = collectLimsRuntimeFailures(page);
  await openLimsRegistry(page);
  await openImportWizard(page, 'strain');
  await page.getByTestId('lims-import-drop-input').setInputFiles({
    name: 'protected-undo.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Genotype\nProtected Undo strain,recA1\n'),
  });
  await proceedPastDestination(page);
  await applyImport(page);
  await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
  const saved = await page.evaluate(async () => {
    const [entity] = await window.electronAPI.lims.queryEntities({
      kind: 'strain',
      nameLike: 'Protected Undo strain',
    });
    const [owner] = await window.electronAPI.db.select<Array<{ path: string }>>(
      'SELECT path FROM workspaces WHERE id=?',
      [entity.workspaceId]
    );
    await window.electronAPI.lims.updateEntity({
      id: entity.id,
      name: 'Protected Undo strain edited',
      expectedEventSeq: entity.eventSeq!,
      operationId: crypto.randomUUID(),
    });
    return {
      id: entity.id,
      root: owner.path,
      artifact: entity.fields.artifact as { relativePath: string },
    };
  });
  const path = join(saved.root, saved.artifact.relativePath);
  const bytes = readFileSync(path, 'utf8');
  expect(parseEntityArtifact(bytes).name).toBe('Protected Undo strain edited');
  await page.getByTestId('lims-undo-last-import').click();
  const undoConfirmation = page.getByTestId('confirm-dialog');
  await expect(undoConfirmation).toContainText('Undo import from protected-undo.csv?');
  await undoConfirmation.getByTestId('confirm-dialog-confirm').click();
  const refusal = page.getByTestId('lims-message');
  await expect(refusal).toBeVisible();
  await expect(refusal).toHaveText(userMessage('registry.undoChanged'));
  await expect(
    page.getByText(/Cannot undo import batch; entity modified since import/)
  ).toHaveCount(0);
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  expect(
    await page.evaluate(
      async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0]?.name,
      saved.id
    )
  ).toBe('Protected Undo strain edited');
  await expect(page.getByTestId('lims-undo-last-import')).toBeVisible();
  expect(failures).toEqual([]);
});

test('desktop file discovery restores a custom record at its frozen revision after the schema head changes', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);
  const failures = collectLimsRuntimeFailures(page);
  const schema = await page.evaluate(async () => {
    await window.electronAPI.lims.defineSchema({
      kind: 'entity',
      name: 'authority_specimen',
      displayName: 'Authority specimen',
      baseKind: 'record',
      fields: [{ key: 'lot', label: 'Lot', type: 'text', required: true }],
    });
    return (await window.electronAPI.lims.listSchemas()).find(
      (definition) => definition.entityKind === 'authority_specimen'
    )!;
  });
  const snapshot = entityArtifactSchemaSnapshot(schema);
  await page.evaluate(async (definition) => {
    await window.electronAPI.lims.refineSchema({
      schemaId: definition.schemaId,
      fields: [
        ...definition.fields,
        { key: 'new_required', label: 'New required field', type: 'text', required: true },
      ],
    });
  }, schema);
  const path = join(workspace.dir, 'frozen-specimen.entity.json');
  writeFileSync(
    path,
    serializeEntityArtifact({
      schema: ENTITY_ARTIFACT_CURRENT_SCHEMA,
      id: 'native-frozen-specimen',
      kind: snapshot.name,
      name: 'Frozen specimen',
      schemaRevisionId: snapshot.schemaRevisionId,
      schemaSnapshot: snapshot,
      archived: false,
      fields: {
        lot: 'Original lot',
        retainedFutureMetadata: { nested: ['keep', 42], enabled: false },
        artifact: {
          schema: ENTITY_ARTIFACT_CURRENT_SCHEMA,
          relativePath: 'frozen-specimen.entity.json',
        },
      },
      registrationStatus: 'registered',
      domainStatus: null,
      relationships: [],
      source: { type: 'manual', values: {} },
    })
  );
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.electronAPI.lims.queryEntities({ id: 'native-frozen-specimen' }))[0]
              ?.schemaRevisionId
        ),
      { timeout: 30_000 }
    )
    .toBe(snapshot.schemaRevisionId);
  const preview = await page.evaluate(() =>
    window.electronAPI.lims.getRegistryPreview({ entityId: 'native-frozen-specimen' })
  );
  expect(preview?.schemaSnapshot).toEqual(snapshot);
  expect(preview?.entity.fields.lot).toBe('Original lot');
  expect(preview?.entity.registrationStatus).toBe('registered');
  expect(await page.evaluate(() => window.electronAPI.lims.countEntitiesByKind())).toMatchObject({
    authority_specimen: 1,
  });
  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId('lims-registry-search').fill('Frozen specimen');
  await expect(page.getByTestId('lims-registry-row-native-frozen-specimen')).toContainText(
    'Frozen specimen'
  );
  await page.getByTestId('lims-registry-row-native-frozen-specimen').click();
  await page
    .getByTestId('lims-registry-row-native-frozen-specimen')
    .getByRole('button', { name: 'Open Frozen specimen', exact: true })
    .click();
  const editor = page.getByTestId('entity-record-tab');
  await expect(editor).toHaveAttribute('data-entity-id', 'native-frozen-specimen');
  await expect(editor.getByText('New required field', { exact: true })).toHaveCount(0);
  await editor.getByRole('button', { name: 'Edit Lot', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Lot', exact: true }).fill('Updated lot');
  await editor.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(editor.getByTestId('entity-details-panel')).toHaveAttribute('data-editing', 'false');
  expect(parseEntityArtifact(readFileSync(path, 'utf8'))).toMatchObject({
    id: 'native-frozen-specimen',
    schemaRevisionId: snapshot.schemaRevisionId,
    schemaSnapshot: snapshot,
    relationships: [],
    fields: {
      lot: 'Updated lot',
      retainedFutureMetadata: { nested: ['keep', 42], enabled: false },
    },
  });
  expect(failures).toEqual([]);
});

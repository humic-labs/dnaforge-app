// @electron-lane linux
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { setMetadataProjectAccess } from './helpers/metadata-project-access';
import { seedLegacyStartupProjects } from './helpers/search-native-fixture-oracles';

test('Registry selection never writes and Details shares Metadata’s durable package owner', async ({
  page,
  electronApp,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /registry|metadata|sequence|lims/i.test(message.text())) {
      errors.push(message.text());
    }
  });
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: unknown };
        }
      ).__scenarios?.applyDevScenarioPreset === 'function'
  );
  const root = await page.evaluate(async () => {
    await (
      window as unknown as {
        __scenarios: { applyDevScenarioPreset(id: string): Promise<void> };
      }
    ).__scenarios.applyDevScenarioPreset('sequence-package-metadata');
    const matches = window.__workspaceStore
      .getState()
      .folders.filter((folder) => folder.name === 'sequence-metadata');
    if (matches.length !== 1) {
      throw new Error(`Expected one sequence-metadata project, found ${matches.length}.`);
    }
    return matches[0].path;
  });
  if (!root) throw new Error('The real sequence metadata fixture did not mount its project.');
  const setProjectAccess = (access: 'writable' | 'reference', archived = false) =>
    setMetadataProjectAccess(electronApp, page, root, access, archived);
  const markerPath = join(root, 'sequences', 'pUC19-package', '.forge', 'plasmid.json');
  const productPath = join(root, 'sequences', 'pUC19-package', 'physical-pUC19.gb');
  const beforeMarker = readFileSync(markerPath, 'utf8');
  const id = JSON.parse(beforeMarker).id as string;
  await expect
    .poll(() =>
      page.evaluate(async (entityId) => {
        const [entity] = await window.electronAPI.lims.queryEntities({ id: entityId, limit: 1 });
        return entity?.registryId ?? '';
      }, id)
    )
    .toMatch(/\S/);
  expect(readFileSync(markerPath, 'utf8')).toBe(beforeMarker);
  const beforeProduct = readFileSync(productPath, 'utf8');
  expect(JSON.parse(beforeMarker).entity.fields.description).toBeUndefined();
  await page
    .getByTestId('sequence-metadata-drawer')
    .getByRole('button', { name: 'Close metadata' })
    .click();
  await page.getByTestId('lims-button').click();
  await page.getByTestId('lims-registry-expand').click();
  await page.getByTestId('lims-registry-search').fill('pUC19 sequence');
  const row = page.getByTestId(`lims-registry-row-${id}`);
  await expect(row).toContainText('pUC19 sequence');
  await row.click();
  const preview = page.getByTestId('lims-registry-preview');
  const beforeProjection = await page.evaluate(
    async (entityId) =>
      (
        await window.electronAPI.lims.queryEntities({
          id: entityId,
          includeArchived: true,
          limit: 1,
        })
      )[0],
    id
  );

  await row.getByText('pUC19 sequence', { exact: true }).click();
  await expect(
    preview
      .getByTestId('lims-registry-record-fields')
      .getByRole('button', { name: /^Edit / })
      .first()
  ).toBeVisible();
  await expect(preview.getByRole('textbox')).toHaveCount(0);
  await expect(row.getByRole('button', { name: /^Edit / })).toHaveCount(0);
  await preview
    .getByTestId('lims-registry-record-fields')
    .getByText('pUC19 sequence', { exact: true })
    .click();
  await expect(preview.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
  await preview.getByRole('textbox', { name: 'Name', exact: true }).press('Escape');
  await preview.getByText('Description', { exact: true }).click();
  await expect(preview.getByRole('textbox')).toHaveCount(0);
  await expect(row.getByRole('textbox')).toHaveCount(0);
  await expect(preview.getByRole('alert')).toHaveCount(0);
  expect(readFileSync(markerPath, 'utf8')).toBe(beforeMarker);
  const afterNoop = await page.evaluate(
    async (entityId) =>
      (
        await window.electronAPI.lims.queryEntities({
          id: entityId,
          includeArchived: true,
          limit: 1,
        })
      )[0],
    id
  );
  expect(afterNoop.eventSeq).toBe(beforeProjection.eventSeq);
  expect(afterNoop.fields).toEqual(beforeProjection.fields);
  expect(readFileSync(productPath, 'utf8')).toBe(beforeProduct);

  await preview.getByRole('button', { name: 'Edit Description', exact: true }).click();
  const descriptionDraft = preview.getByRole('textbox', { name: 'Description', exact: true });
  const registrySave = preview.getByRole('button', { name: 'Update entity', exact: true });
  await expect(registrySave).toBeDisabled();
  await descriptionDraft.fill('A draft opened from Registry');
  await expect(registrySave).toBeEnabled();
  await descriptionDraft.fill('');
  await expect(registrySave).toBeDisabled();
  await preview.getByTestId('sequence-metadata-cancel').click();
  await expect(preview.getByRole('textbox')).toHaveCount(0);
  expect(readFileSync(markerPath, 'utf8')).toBe(beforeMarker);
  expect(readFileSync(productPath, 'utf8')).toBe(beforeProduct);

  await setProjectAccess('reference');
  await expect(preview.getByTestId('sequence-metadata-read-only')).toContainText(
    'reference folder'
  );
  await expect(preview.getByTestId('sequence-metadata-read-only')).toContainText(
    'Reference sequences'
  );
  await expect(preview.getByRole('button', { name: 'Edit Description' })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Edit Name' })).toHaveCount(0);
  const savedMarker = readFileSync(markerPath, 'utf8');
  await preview
    .getByTestId('lims-registry-record-fields')
    .getByText('Description', { exact: true })
    .click();
  await expect(preview.getByRole('textbox')).toHaveCount(0);
  await expect(preview.getByRole('alert')).toHaveCount(0);
  expect(readFileSync(markerPath, 'utf8')).toBe(savedMarker);

  await page.evaluate((path) => window.__workspaceStore.getState().removeFolder(path), root);
  await expect(preview.getByTestId('sequence-metadata-read-only')).toContainText(
    'reference folder'
  );
  await expect(preview.getByRole('button', { name: 'Edit Description' })).toHaveCount(0);
  await setProjectAccess('writable');
  await expect(preview.getByTestId('sequence-metadata-read-only')).toHaveCount(0);
  await expect(
    preview.getByRole('button', { name: 'Edit sequence name', exact: true })
  ).toBeEnabled();
  await expect(preview.getByRole('textbox')).toHaveCount(0);
  await preview
    .getByTestId('lims-registry-record-fields')
    .getByText('pUC19 sequence', { exact: true })
    .click();
  await expect(preview.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
  await preview.getByRole('textbox', { name: 'Name', exact: true }).press('Escape');
  await expect(preview.getByRole('textbox')).toHaveCount(0);
  await expect(preview.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(/Could not find the authoritative package/)).toHaveCount(0);
  expect(readFileSync(markerPath, 'utf8')).toBe(beforeMarker);
  expect(JSON.parse(readFileSync(markerPath, 'utf8')).id).toBe(id);
  expect(readFileSync(productPath, 'utf8')).toBe(beforeProduct);

  const activeMarker = readFileSync(markerPath, 'utf8');
  await setProjectAccess('writable', true);
  await expect(preview.getByTestId('sequence-metadata-read-only')).toContainText('Restore');
  await expect(preview.getByTestId('sequence-metadata-read-only')).toContainText('archive');
  await expect(
    preview
      .getByTestId('lims-registry-record-fields')
      .getByRole('button', { name: /^Edit /, disabled: false })
  ).toHaveCount(0);
  expect(readFileSync(markerPath, 'utf8')).toBe(activeMarker);
  await setProjectAccess('writable');
  await expect(preview.getByTestId('sequence-metadata-read-only')).toHaveCount(0);
  await expect(
    preview.getByRole('button', { name: 'Edit sequence name', exact: true })
  ).toBeEnabled();
  await setProjectAccess('reference');
  await expect(preview.getByTestId('sequence-metadata-read-only')).toContainText(
    'reference folder'
  );
  const finalMarker = readFileSync(markerPath, 'utf8');
  await preview.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        (entityId) =>
          Object.values(window.__canvasStore.getState().panels)
            .flatMap((panel) => panel.tabs)
            .find((tab) => tab.type === 'sequence' && tab.entityId === entityId)?.readOnly,
        id
      )
    )
    .toBe(true);
  const metadataButton = page.getByTestId('toolbar-metadata');
  if ((await metadataButton.getAttribute('data-active')) !== 'true') await metadataButton.click();
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer.getByTestId('sequence-metadata-read-only')).toContainText(
    'Reference sequences'
  );
  await expect(drawer.getByTestId('sequence-metadata-rename-button')).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveCount(0);
  await expect(drawer.getByRole('alert')).toHaveCount(0);
  expect(readFileSync(markerPath, 'utf8')).toBe(finalMarker);
  expect(readFileSync(productPath, 'utf8')).toBe(beforeProduct);

  await setProjectAccess('writable');
  await page.getByTestId(`lims-registry-compact-open-${id}`).click();
  await expect
    .poll(() =>
      page.evaluate(
        (entityId) =>
          Object.values(window.__canvasStore.getState().panels)
            .flatMap((panel) => panel.tabs)
            .find((tab) => tab.type === 'sequence' && tab.entityId === entityId)?.readOnly,
        id
      )
    )
    .toBe(false);

  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  await expect(drawer).toHaveCount(0);
  await metadataButton.click();
  await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveText('-');
  await expect(drawer.getByRole('button', { name: 'Edit Description' })).toBeEnabled();
  await drawer.getByRole('button', { name: 'Edit Description' }).click();
  await drawer.getByRole('textbox', { name: 'Description' }).fill('Metadata without a sidebar');
  await drawer.getByRole('button', { name: 'Edit Schema' }).click();
  await drawer.getByTestId('sequence-metadata-save').click();
  await expect
    .poll(() => JSON.parse(readFileSync(markerPath, 'utf8')).entity.fields.description)
    .toBe('Metadata without a sidebar');
  await expect
    .poll(() =>
      page.evaluate(
        async (entityId) =>
          (await window.electronAPI.lims.queryEntities({ id: entityId, limit: 1 }))[0]?.fields
            .description,
        id
      )
    )
    .toBe('Metadata without a sidebar');
  await expect(drawer.getByRole('alert')).toHaveCount(0);
  expect(JSON.parse(readFileSync(markerPath, 'utf8')).id).toBe(id);
  expect(readFileSync(productPath, 'utf8')).toBe(beforeProduct);
  expect(errors).toEqual([]);
});

test('startup restores active legacy projects without a current-project preference', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(90_000);
  const activeRoot = join(workspace.dir, 'Older project');
  const archivedRoot = join(workspace.dir, 'Archived project');
  mkdirSync(activeRoot, { recursive: true });
  mkdirSync(archivedRoot, { recursive: true });
  await seedLegacyStartupProjects(electronApp, workspace.dir);

  const startupUrl = new URL(page.url());
  startupUrl.searchParams.set('e2e', 'false');
  startupUrl.searchParams.delete('workspace');
  await page.goto(startupUrl.toString());
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__workspaceStore?.getState().folders.map((folder) => folder.path) ?? []
      )
    )
    .toContain(activeRoot);
  expect(
    await page.evaluate(() =>
      window.__workspaceStore.getState().folders.map((folder) => folder.path)
    )
  ).not.toContain(archivedRoot);
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__workspaceStore?.getState().folders.map((folder) => folder.path) ?? []
      )
    )
    .toContain(activeRoot);
  expect(
    await page.evaluate(() =>
      window.__workspaceStore.getState().folders.map((folder) => folder.path)
    )
  ).not.toContain(archivedRoot);
});

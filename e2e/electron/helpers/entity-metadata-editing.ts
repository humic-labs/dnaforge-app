import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { openRootAddPicker } from './explorer-add-picker';
import { isScenarioPresetReady } from '../../helpers/desktop-test-window';

export async function assertMetadataTextEditorLayout(
  panel: Locator,
  label = 'Description'
): Promise<void> {
  const editor = panel.getByRole('textbox', { name: label, exact: true });
  await editor.evaluate((input) =>
    input.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  );
  await expect(editor).toBeInViewport({ ratio: 1 });
  const bounds = await editor.evaluate((input) => {
    const row = input.closest('dd')?.parentElement;
    const title = row?.querySelector('dt');
    const panel = input.closest('[data-testid="entity-details-panel"]');
    const close = panel?.querySelector('[aria-label="Close metadata"]');
    const scroll = panel?.querySelector('[data-testid="entity-details-scroll"]');
    if (!row || !title || !close || !scroll) throw new Error('The metadata editor is incomplete');
    const field = input.getBoundingClientRect();
    const container = row.getBoundingClientRect();
    const button = close.getBoundingClientRect();
    return {
      labelGap: field.top - title.getBoundingClientRect().bottom,
      widthRatio: field.width / container.width,
      height: field.height,
      bottomGap: container.bottom - field.bottom,
      rowOverlap: row.nextElementSibling
        ? container.bottom - row.nextElementSibling.getBoundingClientRect().top
        : 0,
      closeAspectDifference: Math.abs(button.width - button.height),
      scrollbarBorder: Number.parseFloat(
        getComputedStyle(input, '::-webkit-scrollbar-track').borderLeftWidth
      ),
      outerScrollbarBorder: Number.parseFloat(
        getComputedStyle(scroll, '::-webkit-scrollbar-track').borderLeftWidth
      ),
    };
  });
  expect(bounds.labelGap, 'long text belongs below its label').toBeGreaterThanOrEqual(4);
  expect(bounds.widthRatio, 'long text needs the complete row width').toBeGreaterThanOrEqual(0.95);
  expect(bounds.height, 'long text needs a useful editing area').toBeGreaterThanOrEqual(96);
  expect(bounds.bottomGap, 'the editor must fit above the next row').toBeGreaterThanOrEqual(8);
  expect(bounds.rowOverlap, 'metadata rows must not overlap').toBeLessThanOrEqual(0.5);
  expect(
    bounds.closeAspectDifference,
    'the metadata close button must be square'
  ).toBeLessThanOrEqual(0.5);
  expect(bounds.scrollbarBorder, 'the scrollbar track must not have a rail border').toBe(0);
  expect(bounds.outerScrollbarBorder, 'the outer scrollbar must not have a rail border').toBe(0);
}

export async function assertMetadataValidationLayout(panel: Locator): Promise<void> {
  const retry = panel.getByRole('button', { name: 'Retry Name', exact: true });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole('button', { name: 'Discard Name', exact: true })).toBeInViewport({
    ratio: 1,
  });
  const bounds = await retry.evaluate((button) => {
    const feedback = button.parentElement?.parentElement;
    const message = feedback?.querySelector('[role="alert"]');
    const cell = button.closest('dd');
    const row = cell?.parentElement;
    const nextRow = row?.nextElementSibling;
    if (!feedback || !message || !cell || !row || !nextRow)
      throw new Error('The metadata validation row is incomplete');
    const actions = [...feedback.querySelectorAll('button')].map((action) =>
      action.getBoundingClientRect()
    );
    return {
      messageGap:
        Math.min(...actions.map((action) => action.top)) - message.getBoundingClientRect().bottom,
      bottomGap:
        row.getBoundingClientRect().bottom - Math.max(...actions.map((action) => action.bottom)),
      rightOverflow:
        Math.max(message.getBoundingClientRect().right, ...actions.map((action) => action.right)) -
        cell.getBoundingClientRect().right,
      rowOverlap: row.getBoundingClientRect().bottom - nextRow.getBoundingClientRect().top,
    };
  });
  expect(
    bounds.messageGap,
    'validation actions need space below the complete message'
  ).toBeGreaterThanOrEqual(6);
  expect(
    bounds.bottomGap,
    'validation actions need space before the next row'
  ).toBeGreaterThanOrEqual(8);
  expect(
    bounds.rightOverflow,
    'validation feedback must fit inside its value column'
  ).toBeLessThanOrEqual(0.5);
  expect(bounds.rowOverlap, 'metadata validation rows must not overlap').toBeLessThanOrEqual(0.5);
}

function metadataRuntimeErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /metadata|registry|sequence|artifact|primer|oligo|schema/i.test(message.text())
    )
      errors.push(message.text());
  });
  return errors;
}

async function dismissIntroductoryNotices(page: Page): Promise<void> {
  const notices = page
    .getByTestId('toast-info')
    .filter({ hasText: /DNAForge shares usage analytics|Dev: load the default LIMS/ });
  while (await notices.count())
    await notices
      .first()
      .getByRole('button', { name: 'Dismiss notification', exact: true })
      .click();
}

export async function exerciseSequenceMetadataEditing(page: Page): Promise<void> {
  const errors = metadataRuntimeErrors(page);
  await page.waitForFunction(isScenarioPresetReady);
  await page.evaluate(() => window.__scenarios.applyDevScenarioPreset('sequence-package-metadata'));
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();

  await drawer.getByRole('button', { name: 'Edit Genetic code', exact: true }).click();
  const codeSearch = page.getByRole('searchbox', { name: 'Search genetic codes', exact: true });
  await expect(codeSearch).toBeFocused();
  await codeSearch.press('Tab');
  await expect(drawer.getByRole('button', { name: 'Edit Description', exact: true })).toBeFocused();
  await expect(page.getByTestId('sequence-metadata-genetic-code-menu')).toHaveCount(0);
  await dismissIntroductoryNotices(page);
  await drawer.getByRole('button', { name: 'Edit Topology', exact: true }).click();
  const topology = drawer.getByRole('combobox', { name: 'Topology', exact: true });
  await expect(topology).toHaveAttribute('data-ui-control', 'select');
  await expect(page.getByRole('listbox', { name: 'Topology', exact: true })).toBeVisible();
  const topologySearch = page.getByRole('searchbox', { name: 'Search topology', exact: true });
  await expect(topologySearch).toBeFocused();
  await topologySearch.fill('lin');
  await expect(
    page.getByRole('listbox', { name: 'Topology', exact: true }).getByRole('option')
  ).toHaveCount(1);
  await expect(page.getByRole('option', { name: 'Linear', exact: true })).toBeVisible();
  await topologySearch.press('Enter');
  await expect(drawer.getByRole('button', { name: 'Edit Topology', exact: true })).toHaveText(
    'Linear'
  );
  await drawer.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(drawer.getByRole('button', { name: 'Edit Topology', exact: true })).toHaveText(
    'Circular'
  );
  for (const label of ['Topology', 'Schema', 'Genetic code']) {
    const trigger = drawer.getByRole('button', { name: `Edit ${label}`, exact: true });
    await trigger.click();
    await drawer.getByRole('button', { name: 'Edit sequence name', exact: true }).click();
    const name = drawer.getByRole('textbox', { name: 'Name', exact: true });
    await expect(name).toBeFocused();
    await expect(trigger).toBeVisible();
    await expect(page.getByRole('listbox', { name: label, exact: true })).toHaveCount(0);
    await name.press('Escape');
    await expect(
      drawer.getByRole('button', { name: 'Edit sequence name', exact: true })
    ).toBeFocused();
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(drawer.getByTestId('sequence-metadata-save')).toHaveCount(0);
  }
  await drawer.getByRole('button', { name: 'Edit Genetic code', exact: true }).click();
  const menu = page.getByTestId('sequence-metadata-genetic-code-menu');
  await page.getByRole('searchbox', { name: 'Search genetic codes' }).fill('mitochondrial');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(
    drawer.getByRole('button', { name: 'Edit Genetic code', exact: true })
  ).toBeFocused();
  await expect(drawer).toBeVisible();

  await drawer.getByRole('button', { name: 'Edit Description', exact: true }).click();
  const description = drawer.getByRole('textbox', { name: 'Description', exact: true });
  await description.fill('Staged description');
  await assertMetadataTextEditorLayout(drawer);
  await description.press('Enter');
  await description.press('A');
  await expect(description).toHaveValue('Staged description\nA');
  await description.press('Tab');
  await expect(description).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Edit Description', exact: true })).toHaveText(
    'Staged description\nA'
  );
  await drawer.getByRole('button', { name: 'Close metadata', exact: true }).click();
  await expect(
    drawer.getByRole('alert').filter({
      hasText: 'Update the entity or discard your changes before closing.',
    })
  ).toBeInViewport({ ratio: 1 });
  await drawer.getByRole('button', { name: 'Edit Description', exact: true }).click();
  await drawer.getByRole('textbox', { name: 'Description', exact: true }).press('Shift+Tab');
  await expect(
    drawer.getByRole('button', { name: 'Edit Genetic code', exact: true })
  ).toBeFocused();
  await drawer.getByRole('button', { name: 'Edit Topology', exact: true }).click();
  await drawer.getByText('ID', { exact: true }).click();
  await expect(drawer.getByRole('button', { name: 'Edit Topology', exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Edit sequence name', exact: true }).click();
  await drawer.getByRole('textbox', { name: 'Name', exact: true }).fill('Canceled name');
  await page.keyboard.press('Escape');
  await expect(
    drawer.getByRole('button', { name: 'Edit sequence name', exact: true })
  ).toContainText('pUC19 sequence');
  await expect(drawer.getByRole('button', { name: 'Edit Description', exact: true })).toHaveText(
    'Staged description\nA'
  );
  await dismissIntroductoryNotices(page);
  await drawer.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(drawer.getByRole('button', { name: 'Edit Description', exact: true })).toHaveText(
    '-'
  );
  await expect(drawer.getByTestId('sequence-metadata-save')).toHaveCount(0);
  const packageId = await drawer
    .getByTestId('entity-details-panel')
    .getAttribute('data-workspace-mutation-entity-id');
  if (!packageId) throw new Error('Metadata did not identify its real sequence package.');
  await drawer.getByRole('button', { name: 'Close metadata', exact: true }).click();
  await page.getByTestId('lims-button').click();
  await page.getByTestId('lims-registry-expand').click();
  await page.getByTestId('lims-registry-search').fill('pUC19 sequence');
  await page.getByTestId(`lims-registry-row-${packageId}`).click();
  const registryDetails = page
    .getByTestId('lims-registry-preview')
    .getByTestId('entity-details-panel');
  await expect(registryDetails).toBeVisible();
  await expect(
    registryDetails.getByRole('button', { name: 'Show in Registry', exact: true })
  ).toHaveCount(0);
  await expect(registryDetails.getByTestId('lims-registry-history')).toBeVisible();
  await expect(registryDetails.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
  await expect(
    registryDetails.getByRole('button', { name: 'Edit Description', exact: true })
  ).toHaveText('-');
  expect(errors).toEqual([]);
}

export async function exerciseRegistryMetadataPrimitives(
  page: Page,
  workspaceRoot: string
): Promise<void> {
  const errors = metadataRuntimeErrors(page);
  await dismissIntroductoryNotices(page);
  const schemaName = `Metadata controls ${crypto.randomUUID().slice(0, 8)}`;
  const schemaKey = schemaName.toLowerCase().replaceAll(' ', '_');
  const entityName = `${schemaName} record`;
  if (!(await page.getByTestId('lims-registry-search').isVisible())) {
    if (!(await page.getByTestId('lims-registry-expand').isVisible()))
      await page.getByTestId('lims-button').click();
    await page.getByTestId('lims-registry-expand').click();
  }
  await page.getByRole('button', { name: 'Schemas', exact: true }).click();
  const manager = page.getByRole('region', { name: 'Registry schemas', exact: true });
  await manager.getByRole('button', { name: 'New schema', exact: true }).click();
  await manager.getByLabel('Schema name', { exact: true }).fill(schemaName);
  await manager.getByRole('radio', { name: 'Independent record', exact: true }).check();
  const fields = [
    { label: 'Storage state', type: 'Choice' },
    { label: 'Count', type: 'Number' },
    { label: 'Verified', type: 'Yes / no' },
    { label: 'Received on', type: 'Date' },
    { label: 'Aliases', type: 'Text list' },
    { label: 'Notes', type: 'Long text' },
  ];
  for (const [index, field] of fields.entries()) {
    await manager.getByRole('button', { name: 'Add field', exact: true }).click();
    await manager.getByLabel(`Field ${index + 1} label`, { exact: true }).fill(field.label);
    await manager.getByRole('combobox', { name: `Field ${index + 1} type`, exact: true }).click();
    if (field.type === 'Date') {
      await manager
        .getByRole('combobox', { name: `Field ${index + 1} type`, exact: true })
        .press('Escape');
      await expect(manager.getByLabel('Schema name', { exact: true })).toHaveValue(schemaName);
      await expect(manager.getByLabel(`Field ${index + 1} label`, { exact: true })).toHaveValue(
        field.label
      );
      await manager.getByRole('combobox', { name: `Field ${index + 1} type`, exact: true }).click();
    }
    await page
      .getByRole('listbox', { name: `Field ${index + 1} type`, exact: true })
      .getByRole('option', { name: field.type, exact: true })
      .click();
    if (field.type === 'Choice')
      await manager.getByLabel('Choices (one per line)', { exact: true }).fill('Fresh\nFrozen');
  }
  await manager.getByRole('button', { name: 'Create schema', exact: true }).click();
  await expect(manager.getByTestId(`registry-schema-${schemaKey}`)).toBeVisible();
  const picker = await openRootAddPicker(page, workspaceRoot);
  await picker.getByRole('menuitem', { name: 'More Registry types…', exact: true }).click();
  await page
    .getByRole('menu', { name: 'More Registry types… actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  await page.getByTestId(`schema-entity-type-${schemaKey}`).click();
  const form = page.getByTestId('schema-entity-creation-form');
  await form.getByTestId('schema-entity-name-input').fill(entityName);
  await form.getByRole('button', { name: `Create ${schemaName}`, exact: true }).click();
  await expect(form).toHaveCount(0);
  const artifactName = readdirSync(workspaceRoot).find(
    (entry) =>
      entry.endsWith('.entity.json') &&
      JSON.parse(readFileSync(join(workspaceRoot, entry), 'utf8')).name === entityName
  );
  if (!artifactName) throw new Error('The product-created metadata record has no native artifact.');
  const artifactPath = join(workspaceRoot, artifactName);
  const before = JSON.parse(readFileSync(artifactPath, 'utf8'));
  if (!(await page.getByTestId('lims-registry-search').isVisible())) {
    if (!(await page.getByTestId('lims-registry-expand').isVisible()))
      await page.getByTestId('lims-button').click();
    await page.getByTestId('lims-registry-expand').click();
  }
  await page.getByTestId('lims-registry-search').fill(entityName);
  await page.getByTestId(`lims-registry-row-${before.id}`).click();
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview.getByTestId('registry-edit-metadata')).toHaveCount(0);
  const editor = preview.getByTestId('entity-details-panel');
  await editor.getByRole('button', { name: 'Edit Storage state', exact: true }).click();
  const choices = page.getByRole('listbox', { name: 'Storage state', exact: true });
  await expect(choices).toBeVisible();
  const stateSearch = page.getByRole('searchbox', { name: 'Search storage state', exact: true });
  await stateSearch.fill('fro');
  await expect(choices.getByRole('option')).toHaveCount(1);
  await stateSearch.press('Escape');
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Edit Storage state', exact: true }).click();
  await expect(
    editor.getByRole('combobox', { name: 'Storage state', exact: true })
  ).toHaveAttribute('data-ui-control', 'select');
  await expect(stateSearch).toHaveValue('');
  await stateSearch.fill('fro');
  await choices.getByRole('option', { name: 'Frozen', exact: true }).click();
  await editor.getByRole('button', { name: 'Edit Verified', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search verified', exact: true }).fill('yes');
  await expect(
    page.getByRole('listbox', { name: 'Verified', exact: true }).getByRole('option')
  ).toHaveCount(1);
  await page
    .getByRole('listbox', { name: 'Verified', exact: true })
    .getByRole('option', { name: 'Yes', exact: true })
    .click();
  await editor.getByRole('button', { name: 'Edit Count', exact: true }).click();
  const count = editor.getByRole('spinbutton', { name: 'Count', exact: true });
  await expect(count).toHaveAttribute('data-ui-control', 'input');
  await count.fill('42');
  await count.press('Tab');
  await editor.getByRole('button', { name: 'Edit Received on', exact: true }).click();
  await editor.getByLabel('Received on', { exact: true }).fill('2026-10-22');
  await editor.getByLabel('Received on', { exact: true }).press('Tab');
  for (const [label, value] of [
    ['Aliases', 'A\nB'],
    ['Notes', 'Shared metadata controls'],
  ]) {
    await editor.getByRole('button', { name: `Edit ${label}`, exact: true }).click();
    const input = editor.getByRole('textbox', { name: label, exact: true });
    await expect(input).toHaveAttribute('data-ui-control', 'textarea');
    await input.fill(value);
    await input.scrollIntoViewIfNeeded();
    await assertMetadataTextEditorLayout(editor, label);
    await input.press('Control+Enter');
  }
  await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toHaveAttribute('data-ui-control', 'input');
  await name.fill('');
  await name.press('Tab');
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('alert').filter({ hasText: /Name.*required/iu })).toBeVisible();
  await editor.getByRole('button', { name: 'Retry Name', exact: true }).click();
  await assertMetadataValidationLayout(editor);
  await editor.getByRole('button', { name: 'Discard Name', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    entityName
  );
  await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await name.fill('Canceled name');
  await name.press('Escape');
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    entityName
  );
  await editor.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(editor).toHaveAttribute('data-editing', 'false');
  const expected = {
    storageState: 'Frozen',
    count: 42,
    verified: true,
    receivedOn: '2026-10-22',
    aliases: ['A', 'B'],
    notes: 'Shared metadata controls',
  };
  await expect
    .poll(() => JSON.parse(readFileSync(artifactPath, 'utf8')))
    .toMatchObject({ id: before.id, name: entityName, fields: expected });
  await expect
    .poll(() =>
      page.evaluate(
        async (id) => (await window.electronAPI.lims.queryEntities({ id, limit: 1 }))[0]?.fields,
        before.id
      )
    )
    .toMatchObject(expected);
  await expect(preview.getByTestId('registry-edit-metadata')).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Edit Storage state', exact: true })).toHaveText(
    'Frozen'
  );
  await expect(editor.getByRole('button', { name: 'Edit Verified', exact: true })).toHaveText(
    'Yes'
  );
  await editor.getByRole('button', { name: 'Close metadata', exact: true }).click();
  expect(errors).toEqual([]);
}

export async function exerciseRegistryMetadataEditing(
  page: Page,
  workspaceRoot: string
): Promise<void> {
  const errors = metadataRuntimeErrors(page);
  const picker = await openRootAddPicker(page, workspaceRoot);
  await picker.getByRole('menuitem', { name: 'Strains', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Strains actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const creation = page.getByRole('dialog', { name: 'Create strain' });
  const folderName = await page.evaluate(
    (root) =>
      window.__workspaceStore.getState().folders.find((folder) => folder.path === root)?.name,
    workspaceRoot
  );
  await creation
    .getByRole('button', { name: folderName || basename(workspaceRoot), exact: true })
    .click();
  await creation.getByTestId('strain-name-input').fill('Metadata lifecycle strain');
  await creation.getByTestId('strain-field-genotypeCanonical').fill('recA1 endA1');
  await creation.getByRole('button', { name: 'Create strain', exact: true }).click();
  await expect(creation).toHaveCount(0);
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview).toBeVisible();
  const entityId = await preview.getAttribute('data-entity-id');
  if (!entityId) throw new Error('Registry did not identify the created strain.');
  const artifactName = readdirSync(workspaceRoot).find(
    (entry) =>
      entry.endsWith('.entity.json') &&
      JSON.parse(readFileSync(join(workspaceRoot, entry), 'utf8')).id === entityId
  );
  if (!artifactName)
    throw new Error(`No native strain artifact matches Registry entity ${entityId}.`);
  const artifactPath = join(workspaceRoot, artifactName);
  const initial = JSON.parse(readFileSync(artifactPath, 'utf8'));
  await expect(preview.getByTestId('registry-edit-metadata')).toHaveCount(0);
  const editor = preview.getByTestId('entity-details-panel');
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true }).click();
  const genotype = editor.getByRole('textbox', { name: 'Canonical genotype', exact: true });
  await genotype.fill('recA1 endA1 lacZ');
  await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await expect(genotype).toHaveCount(0);
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Canceled strain name');
  await page.keyboard.press('Escape');
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    initial.name
  );
  await expect(
    editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true })
  ).toHaveText('recA1 endA1 lacZ');
  expect(JSON.parse(readFileSync(artifactPath, 'utf8')).fields.genotypeCanonical).toBe(
    'recA1 endA1'
  );
  await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Updated metadata strain');
  await editor.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(editor).toHaveAttribute('data-editing', 'false');
  await expect
    .poll(() => JSON.parse(readFileSync(artifactPath, 'utf8')))
    .toMatchObject({
      id: initial.id,
      name: 'Updated metadata strain',
      fields: { genotypeCanonical: 'recA1 endA1 lacZ' },
    });
  await expect
    .poll(() =>
      page.evaluate(
        async (id) => (await window.electronAPI.lims.queryEntities({ id, limit: 1 }))[0],
        initial.id
      )
    )
    .toMatchObject({
      name: 'Updated metadata strain',
      fields: { genotypeCanonical: 'recA1 endA1 lacZ' },
    });
  await expect(preview).toContainText('Updated metadata strain');
  await expect(preview.getByTestId('registry-edit-metadata')).toHaveCount(0);
  await editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true }).click();
  await editor
    .getByRole('textbox', { name: 'Canonical genotype', exact: true })
    .fill('Discard this change');
  await editor.getByRole('heading', { level: 2 }).first().click();
  await editor.getByRole('button', { name: 'Close metadata', exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('alert')).toContainText('Update the entity or discard');
  await editor.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor.getByTestId('sequence-metadata-save')).toHaveCount(0);
  expect(JSON.parse(readFileSync(artifactPath, 'utf8')).fields.genotypeCanonical).toBe(
    'recA1 endA1 lacZ'
  );
  expect(errors).toEqual([]);
}

export async function exerciseOligoMetadataEditing(
  page: Page,
  workspaceRoot: string,
  kind: 'DNA oligos' | 'RNA oligos'
): Promise<void> {
  const errors = metadataRuntimeErrors(page);
  const name = `${kind === 'DNA oligos' ? 'MetadataLifecycleDNA' : 'MetadataLifecycleRNA'}-${crypto.randomUUID().slice(0, 8)}`;
  const notation = kind === 'DNA oligos' ? '/5Phos/ACGTACGTACGTACGTACGT' : 'ACGUACGUACGUACGUACGU';
  const picker = await openRootAddPicker(page, workspaceRoot);
  await picker.getByRole('menuitem', { name: kind, exact: true }).click();
  await page
    .getByRole('menu', { name: `${kind} actions` })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .press('Enter');
  const form = page.locator('[data-testid="primer-creation-tab"]:visible');
  if (kind === 'DNA oligos') {
    await form.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-local').click();
  }
  await form.getByTestId('primer-name-input').fill(name);
  await form.getByTestId('primer-sequence-input').fill(notation);
  await form.getByRole('button', { name: 'Save Primer', exact: true }).click();
  await expect(form).toHaveCount(0);
  const artifactPath = join(workspaceRoot, `${name}.primer.json`);
  const before = JSON.parse(readFileSync(artifactPath, 'utf8'));
  const registry = page.getByTestId('lims-registry-compact');
  if (!(await registry.isVisible())) await page.getByTestId('lims-button').click();
  const expand = page.getByTestId('lims-registry-expand');
  if (await expand.isVisible()) await expand.click();
  await page.getByTestId('lims-registry-search').fill(name);
  await page.getByTestId(`lims-registry-row-${before.registry.entityId}`).click();
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview.getByTestId('registry-edit-metadata')).toHaveCount(0);
  const editor = preview.getByTestId('entity-details-panel');
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Edit Use', exact: true })).toHaveCount(0);
  await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill(`${name}Renamed`);
  await editor.getByRole('button', { name: 'Update entity', exact: true }).click();
  await expect(editor).toHaveAttribute('data-editing', 'false');
  await expect
    .poll(() => JSON.parse(readFileSync(artifactPath, 'utf8')).name)
    .toBe(`${name}Renamed`);
  const after = JSON.parse(readFileSync(artifactPath, 'utf8'));
  expect(after.sequence).toEqual(before.sequence);
  expect(after.oligo).toEqual(before.oligo);
  expect(after.bindings).toEqual(before.bindings);
  expect(after.id).toBe(before.id);
  expect(after.artifactRevision).toBe(before.artifactRevision + 1);
  await expect
    .poll(() =>
      page.evaluate(
        async (id) => (await window.electronAPI.lims.queryEntities({ id, limit: 1 }))[0]?.name,
        before.registry.entityId
      )
    )
    .toBe(`${name}Renamed`);
  await expect(preview.getByTestId('registry-edit-metadata')).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    `${name}Renamed`
  );
  await editor.getByRole('button', { name: 'Close metadata', exact: true }).click();
  expect(errors).toEqual([]);
}

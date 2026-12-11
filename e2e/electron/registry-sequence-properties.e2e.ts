// @electron-lane linux
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';

test('shows sequence Size as a property across Metadata and Registry without a tracked label', async ({
  page,
}) => {
  expect(new URL(page.url()).protocol).toBe('file:');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /metadata|registry|sequence|lims/i.test(message.text())) {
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
  const workspaceRoot = await page.evaluate(async () => {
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
  if (!workspaceRoot) throw new Error('Sequence metadata scenario did not mount a workspace.');
  const packageRoot = join(workspaceRoot, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const productPath = join(packageRoot, 'physical-pUC19.gb');
  const markerBytes = readFileSync(markerPath, 'utf8');
  const marker = JSON.parse(markerBytes) as { id: string; entity: { registrationStatus: string } };

  await expect
    .poll(() =>
      page.evaluate(async (id) => {
        const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
        return entity?.registryId ?? '';
      }, marker.id)
    )
    .toMatch(/\S/);
  expect(readFileSync(markerPath, 'utf8')).toBe(markerBytes);
  const productBytes = readFileSync(productPath, 'utf8');
  expect(marker.entity.registrationStatus).toBe('tracked');

  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('region', { name: 'Sequence properties' })).toContainText('2,686');
  await expect(
    drawer.getByTestId('sequence-metadata-fields').getByText('Size', { exact: true })
  ).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Edit Size' })).toHaveCount(0);
  await expect(drawer.getByText('tracked', { exact: true })).toHaveCount(0);
  await expect(
    page.getByTestId('sequence-info-bar').getByText('tracked', { exact: true })
  ).toHaveCount(0);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('sequence-minimap')).toBeVisible();
  await drawer.getByRole('button', { name: 'Close metadata' }).click();

  await page.getByTestId('lims-button').click();
  await page.getByTestId('lims-registry-expand').click();
  await page.getByTestId('lims-registry-search').fill('pUC19 sequence');
  const row = page.getByTestId(`lims-registry-row-${marker.id}`);
  await expect(row).toContainText('pUC19 sequence');
  await expect(row.getByText('tracked', { exact: true })).toHaveCount(0);
  await row.click();
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview.getByRole('region', { name: 'Sequence properties' })).toContainText('2,686');
  await expect(
    preview.getByTestId('lims-registry-record-fields').getByText('Size', { exact: true })
  ).toHaveCount(0);
  await expect(preview.getByText('tracked', { exact: true })).toHaveCount(0);

  await page.getByTestId('lims-registry-filter-toggle-kind').click();
  await page.getByTestId('lims-registry-filter-option-kind-sequence').click();
  await expect(
    page.getByTestId('lims-registry-table-header').getByText('Size', { exact: true })
  ).toBeVisible();
  await expect(row).toContainText('2,686');
  await expect(row.getByRole('button', { name: 'Edit Size' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Schemas', exact: true }).click();
  const manager = page.getByRole('region', { name: 'Registry schemas' });
  await manager.getByTestId('registry-schema-sequence').click();
  await expect(manager.getByTestId('schema-inherited-fields')).not.toContainText('Size');
  await expect(manager.getByTestId('schema-inherited-fields')).toContainText('Topology');

  expect(readFileSync(markerPath, 'utf8')).toBe(markerBytes);
  expect(readFileSync(productPath, 'utf8')).toBe(productBytes);
  expect(errors).toEqual([]);
});

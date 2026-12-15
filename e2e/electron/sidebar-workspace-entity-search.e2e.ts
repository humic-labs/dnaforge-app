// @electron-lane linux
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  removeLegacyPuc19SearchProjection,
  seedDatabaseOnlySearchNotebook,
} from './helpers/search-native-fixture-oracles';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';

type CatalogEvidence = {
  entityId: string;
  name: string;
  storageType: string;
  fileKind: string;
  path: string;
  workspaceRoot: string;
};

const managedSearchTest = test.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const base = createTestWorkspace({ name: 'managed-search' });
    const packageRoot = join(base.dir, 'pUC19');
    const productPath = join(packageRoot, 'pUC19.gb');
    mkdirSync(join(packageRoot, '.forge'), { recursive: true });
    renameSync(base.gbFile, productPath);
    writeFileSync(
      join(packageRoot, '.forge', 'plasmid.json'),
      serializeSequencePackageDocument(
        buildSequencePackageDocument({
          id: 'managed-search-puc19',
          name: 'pUC19',
          product: { file: 'pUC19.gb' },
          updatedAt: '2026-09-14T00:00:00.000Z',
        })
      )
    );
    writeFileSync(
      join(base.dir, 'Fixture Design.wpdesign.json'),
      JSON.stringify({
        schema: 'waypoint.design.v1',
        kind: 'assembly-design',
        id: 'search-stale-design',
        name: 'Fixture Design',
        storage: { type: 'localStorage', key: 'waypoint-designs', id: 'search-stale-design' },
        design: null,
        plannedOutputs: [{ format: 'genbank', status: 'pending-sequence' }],
        provenance: [],
      })
    );
    base.git('add -A');
    base.git('commit -m "Package search fixtures"');

    await use({
      ...base,
      gbFile: productPath,
      files: [productPath],
      editFile: (content: string) => writeFileSync(productPath, content),
      readFile: () => readFileSync(productPath, 'utf8'),
    });
    base.cleanup();
  },
});

managedSearchTest(
  'catalog search opens a managed plasmid and safe non-file results',
  async ({ page, electronApp, workspace }) => {
    test.setTimeout(120_000);

    await expect(
      page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`)
    ).toBeVisible({ timeout: 60_000 });

    await expect
      .poll(
        () =>
          page.evaluate(async (workspaceRoot) => {
            const rows = await window.electronAPI.db.select<Array<{ count: number }>>(
              `SELECT COUNT(*) AS count
               FROM catalog_entities e
               JOIN workspaces w ON w.id = e.workspace_id
              WHERE w.path = ?
                AND e.type = 'sequence'
                AND e.status = 'active'
                AND e.name LIKE '%pUC19%'
                AND EXISTS (
                  SELECT 1
                    FROM catalog_entity_files f
                   WHERE f.entity_id = e.id
                     AND f.workspace_id = e.workspace_id
                     AND f.status = 'current'
                )`,
              [workspaceRoot]
            );
            return rows[0]?.count ?? 0;
          }, workspace.dir),
        {
          timeout: 60_000,
          message: 'pUC19 never became a current catalog sequence in the mounted workspace',
        }
      )
      .toBe(1);

    const evidence = await page.evaluate(async (workspaceRoot) => {
      const rows = await window.electronAPI.db.select<CatalogEvidence[]>(
        `SELECT e.id AS entityId,
              e.name AS name,
              e.storage_type AS storageType,
              f.file_kind AS fileKind,
              f.path AS path,
              w.path AS workspaceRoot
         FROM catalog_entities e
         JOIN workspaces w ON w.id = e.workspace_id
         JOIN catalog_entity_files f
           ON f.entity_id = e.id
          AND f.workspace_id = e.workspace_id
        WHERE w.path = ?
          AND e.type = 'sequence'
          AND e.status = 'active'
          AND e.name LIKE '%pUC19%'
          AND f.status = 'current'
        LIMIT 1`,
        [workspaceRoot]
      );
      return rows[0];
    }, workspace.dir);

    expect(evidence).toBeTruthy();
    expect(evidence.workspaceRoot).toBe(workspace.dir);
    expect(evidence.fileKind).toBe('waypoint-sequence');
    expect(evidence.path).toBe(join(workspace.dir, 'pUC19'));
    expect(statSync(evidence.path).isDirectory()).toBe(true);

    const legacyProjectionCount = await removeLegacyPuc19SearchProjection(
      electronApp,
      workspace.dir
    );
    expect(legacyProjectionCount).toBe(0);

    // eslint-disable-next-line no-console -- preserve the exact reported reproduction evidence
    console.log(
      '[E2E-2791 reproduction]',
      JSON.stringify({
        name: evidence.name,
        query: 'pUC19',
        storage: `${evidence.storageType}:${evidence.path}`,
        catalogIdentity: evidence.entityId,
        expected: 'a labeled enabled sequence result that opens the plasmid',
        legacyActual: `${legacyProjectionCount} matching rows`,
      })
    );

    await page.getByTestId('search-button').click();
    const searchInput = page.getByPlaceholder('Search pages, sequences, primers...');
    await expect(searchInput).toBeVisible({ timeout: 15_000 });
    await searchInput.fill('pUC19');

    const sequences = page.getByRole('region', { name: 'Sequences' });
    await expect(sequences).toBeVisible({ timeout: 15_000 });
    const result = sequences.getByRole('button', {
      name: `Open ${evidence.name} (Sequence)`,
      exact: true,
    });
    await expect(result).toBeEnabled();
    await result.click();

    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(`[role="tab"][data-tab-label="${evidence.name}"]`)).toBeVisible();
    await expect(page.getByTestId('canvas-missing-file-tab')).toHaveCount(0);
    await expect(page.getByTestId('canvas-error-file-tab')).toHaveCount(0);

    const databaseOnlyPage = await page.evaluate(async (workspaceRoot) => {
      const entityId = crypto.randomUUID();
      const title = 'Database-only Search Notebook';
      await window.electronAPI.db.registerCatalogEntity({
        id: entityId,
        type: 'notebook',
        name: title,
        locator: `entity://page/${entityId}`,
        storageType: 'database',
        workspaceRoot,
      });
      return { entityId, title };
    }, workspace.dir);
    await seedDatabaseOnlySearchNotebook(electronApp, workspace.dir, databaseOnlyPage.entityId);

    await page.getByTestId('search-button').click();
    await expect(searchInput).toBeVisible({ timeout: 15_000 });
    await searchInput.fill('Database-only Search');
    const pages = page.getByRole('region', { name: 'Notebooks' });
    await expect(pages).toBeVisible({ timeout: 15_000 });
    const pageResult = pages.getByRole('button', {
      name: `Open ${databaseOnlyPage.title} (Notebook)`,
      exact: true,
    });
    await expect(pageResult).toBeEnabled();
    await pageResult.click();

    await expect(
      page.locator(`[role="tab"][data-tab-label="${databaseOnlyPage.title}"]`)
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('notebook-editor-body')).toContainText('SQLite-only body');
    await expect(page.getByText('Page not found')).toHaveCount(0);

    await page.getByTestId('search-button').click();
    await expect(searchInput).toBeVisible({ timeout: 15_000 });
    await searchInput.fill('Fixture Design');
    await expect(page.getByText('No results found for "Fixture Design"')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('region', { name: 'Designs' })).toHaveCount(0);
    await expect(page.getByText('Design not found')).toHaveCount(0);
    await searchInput.press('Escape');
    await expect(searchInput).not.toBeVisible();
  }
);

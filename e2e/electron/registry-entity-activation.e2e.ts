// @electron-lane linux

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ElectronApplication } from '@playwright/test';
import { computeChecksum } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { isScenarioPresetReady } from '../helpers/desktop-test-window';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  collectLimsRuntimeFailures,
  filterRegistryProject,
  openLimsRegistry,
  openRegistryFilterCategory,
} from './lims-shared';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { seedHistoricalUnassignedRegistryPrimer } from './helpers/lims-audit-oracle';
import { nativeWorkspaceSchemaVersionFixture } from './helpers/workspace-identity-fixture';

type NativeStatement = { sql: string; params: Array<string | number | null> };

async function runNativeStatements(
  electronApp: ElectronApplication,
  statements: NativeStatement[]
): Promise<number[]> {
  return electronApp.evaluate(async ({ app }, statements) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      return statements.map(({ sql, params }) => db.prepare(sql).run(...params).changes);
    } finally {
      db.close();
    }
  }, statements);
}

for (const source of ['Registry', 'legacy library'] as const) {
  test(`Opening the original project recovers an unassigned ${source} primer and opens its saved document`, async ({
    noWorkspacePage: page,
    noWorkspaceElectronApp,
  }) => {
    test.setTimeout(120_000);
    const failures = collectLimsRuntimeFailures(page);
    const bases = 'ACGTTGCAAGTCCTGATCGA';
    const contentHash = await computeChecksum(bases);
    const fixture = await page.evaluate(
      async ({ source }) => {
        const original = await window.electronAPI.workspace.createEmptyWorkspace({
          name: 'My Project',
          originalDefaultProject: true,
        });

        const id = crypto.randomUUID();
        const name = 'Registry recovery primer';
        if (source === 'legacy library')
          return { original, entity: { id, name, registryId: null } };

        await window.electronAPI.lims.ensureSeeded();
        const registryId = 'OLD-091';
        return { original, entity: { id, name, registryId } };
      },
      { source }
    );
    if (source === 'legacy library') {
      expect(
        await runNativeStatements(noWorkspaceElectronApp, [
          {
            sql: `INSERT INTO primers (
          id, catalog_number, name, sequence, length, tm, gc_percent, origin, status,
          vendor, stock_location, concentration, notes, workspace_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
            params: [
              fixture.entity.id,
              'OLD-091',
              fixture.entity.name,
              bases,
              bases.length,
              8.25,
              33.25,
              'import',
              'verified',
              'Original supplier',
              'Freezer A / box 12',
              17.5,
              'Existing primer notes',
              1_700_000_000_000,
              1_700_000_001_000,
            ],
          },
        ])
      ).toEqual([1]);
    }
    if (source === 'Registry') {
      if (!fixture.entity.registryId) throw new Error('Historical Registry fixture ID is missing.');
      await seedHistoricalUnassignedRegistryPrimer(noWorkspaceElectronApp, {
        id: fixture.entity.id,
        name: fixture.entity.name,
        bases,
        contentHash,
        registryId: fixture.entity.registryId,
      });
    }
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
          ?.mountFolderInPlace === 'function'
    );
    await page.evaluate(async (root) => {
      const bridge = window.__test as unknown as {
        mountFolderInPlace(root: string): Promise<void>;
      };
      await bridge.mountFolderInPlace(root);
    }, fixture.original.rootPath);
    await expect
      .poll(async () =>
        page.evaluate(async (id) => {
          const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
          return entity?.fields.artifact;
        }, fixture.entity.id)
      )
      .toMatchObject({ schema: 'dnaforge.primer' });
    const recovered = await page.evaluate(
      async (id) => (await window.electronAPI.lims.queryEntities({ id, limit: 1 }))[0],
      fixture.entity.id
    );
    const original = await page.evaluate(() =>
      window.electronAPI.workspace.getOriginalDefaultProject()
    );
    expect(original.status).toBe('ready');
    if (original.status !== 'ready') throw new Error(original.message);
    expect(recovered.workspaceId).toBe(original.project.workspaceId);
    expect(recovered.id).toBe(fixture.entity.id);
    if (source === 'Registry') expect(recovered.registryId).toBe(fixture.entity.registryId);
    else expect(recovered.registryId).toBeTruthy();
    expect(recovered.domainStatus).toBe('verified');
    const artifact = recovered.fields.artifact as { relativePath: string };
    const path = join(original.project.rootPath, artifact.relativePath);
    const bytes = readFileSync(path, 'utf8');
    const saved = JSON.parse(bytes) as {
      registry: { entityId: string };
      sequence: { bases: string };
    };
    expect(saved.registry.entityId).toBe(fixture.entity.id);
    expect(saved.sequence.bases).toBe(bases);
    if (source === 'legacy library') {
      expect(JSON.parse(bytes).inventory).toMatchObject({
        vendor: 'Original supplier',
        stockLocation: 'Freezer A / box 12',
        concentration: 17.5,
      });
    }
    expect(
      execFileSync(
        'git',
        ['-C', original.project.rootPath, 'show', `HEAD:${artifact.relativePath}`],
        { encoding: 'utf8' }
      )
    ).toBe(bytes);

    await openLimsRegistry(page);
    await page.getByTestId('lims-registry-compact-search').fill(fixture.entity.name);
    await page
      .getByTestId(`lims-registry-compact-row-${fixture.entity.id}`)
      .getByRole('button', { name: `Show details for ${fixture.entity.name}`, exact: true })
      .click();
    await expect(page.getByTestId('lims-registry-preview')).toContainText('Existing primer notes');
    await page
      .getByTestId(`lims-registry-row-${fixture.entity.id}`)
      .getByRole('button', { name: `Open ${fixture.entity.name}`, exact: true })
      .click();
    const editor = page.locator('[data-testid="primer-creation-tab"]:visible');
    await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
      fixture.entity.name
    );
    await expect(editor.getByTestId('primer-sequence-input')).toHaveValue(bases);
    await expect(page.getByTestId('lims-registry-compact')).toBeVisible();
    await expect(page.getByTestId('lims-registry-overlay')).toHaveCount(0);
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    if (source === 'legacy library') {
      const updatedName = `${fixture.entity.name} edited`;
      await editor.getByRole('button', { name: 'Edit Name', exact: true }).click();
      await editor.getByRole('textbox', { name: 'Name', exact: true }).fill(updatedName);
      await editor.getByRole('button', { name: 'Update entity', exact: true }).click();
      await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).name).toBe(updatedName);
      const edited = JSON.parse(readFileSync(path, 'utf8'));
      expect(edited.id).toBe(fixture.entity.id);
      expect(edited.inventory).toMatchObject({
        vendor: 'Original supplier',
        stockLocation: 'Freezer A / box 12',
        concentration: 17.5,
      });
      await page.evaluate(async (root) => {
        await (
          window.__test as unknown as { mountFolderInPlace(root: string): Promise<void> }
        ).mountFolderInPlace(root);
      }, original.project.rootPath);
      await expect
        .poll(() =>
          page.evaluate(async (id) => {
            return (await window.electronAPI.lims.queryEntities({ id, limit: 1 }))[0]?.name;
          }, fixture.entity.id)
        )
        .toBe(updatedName);
      expect(JSON.parse(readFileSync(path, 'utf8')).inventory).toEqual(edited.inventory);
      await page.getByTestId('files-button').click();
      for (const folderPath of [
        original.project.rootPath,
        join(original.project.rootPath, 'primers'),
      ]) {
        const folder = page.locator(`[role="treeitem"][data-entry-path="${folderPath}"]`);
        await expect(folder).toBeVisible();

        if ((await folder.getAttribute('aria-expanded')) === 'false')
          await folder.press('ArrowRight');
        await expect(folder).toHaveAttribute('aria-expanded', 'true');
      }
      const fileRow = page.locator(`[role="treeitem"][data-entry-path="${path}"]`);
      await expect(fileRow).toBeVisible();
      await fileRow.click({ button: 'right' });
      await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
      await expect(page.locator('[data-toast-definition="file-operation-failed"]')).toContainText(
        'No files were deleted.'
      );
      expect(existsSync(path)).toBe(true);
      expect(JSON.parse(readFileSync(path, 'utf8')).name).toBe(updatedName);
      expect(
        await page.evaluate(async (id) => {
          const [entity] = await window.electronAPI.lims.queryEntities({
            id,
            includeArchived: true,
            limit: 1,
          });
          return entity?.tombstone;
        }, fixture.entity.id)
      ).toBe(false);
    }
    expect(failures).toEqual([]);
  });
}

test('Normal fresh startup establishes exactly one original My Project alongside Samples', async ({
  noWorkspacePage: page,
}) => {
  test.setTimeout(120_000);
  const url = new URL(page.url());
  url.searchParams.delete('e2e');
  await page.goto(url.toString());
  await expect
    .poll(async () => page.evaluate(() => window.electronAPI.workspace.getOriginalDefaultProject()))
    .toMatchObject({ status: 'ready' });
  const before = await page.evaluate(() =>
    window.electronAPI.workspace.getOriginalDefaultProject()
  );
  if (before.status !== 'ready') throw new Error(before.message);
  await page.reload();
  await expect
    .poll(async () => page.evaluate(() => window.electronAPI.workspace.getOriginalDefaultProject()))
    .toMatchObject({ status: 'ready', project: { repoUuid: before.project.repoUuid } });
  const ordinary = await page.evaluate(() =>
    window.electronAPI.db.select<Array<{ repo_uuid: string }>>(
      'SELECT repo_uuid FROM workspaces WHERE repo_uuid IS NOT NULL AND origin_path IS NULL'
    )
  );
  expect(ordinary).toEqual([{ repo_uuid: before.project.repoUuid }]);
});

test('Startup keeps an unassigned legacy library primer without asking for the original project, then saves it as a file and opens it', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}) => {
  test.skip(
    true,
    'known issue: race — E2E-6189. The Registry read races the automatic startup save of legacy library primers; 0.10.0 behaves the same way.'
  );
  test.setTimeout(120_000);
  const failures = collectLimsRuntimeFailures(page);
  const original = await page.evaluate(() =>
    window.electronAPI.workspace.createEmptyWorkspace({
      name: 'My Project',
      originalDefaultProject: true,
    })
  );
  const id = randomUUID();
  expect(
    await runNativeStatements(noWorkspaceElectronApp, [
      {
        sql: `INSERT INTO primers (
      id, catalog_number, name, sequence, length, tm, gc_percent, origin, status, workspace_id, created_at, updated_at
    ) VALUES (?, 'OLD-REVIEW', 'Primer needing original project', 'ACGTTGCAAGTCCTGATCGA', 20, 8.25, 33.25, 'import', 'received', NULL, 1, 1)`,
        params: [id],
      },
    ])
  ).toEqual([1]);
  const fixture = await page.evaluate(
    async ({ id, original }) => {
      const identity = await window.electronAPI.workspace.getOriginalDefaultProject();
      if (identity.status !== 'ready') throw new Error(identity.message);
      return { id, original, originalUuid: identity.project.repoUuid };
    },
    { id, original }
  );
  expect(
    await runNativeStatements(noWorkspaceElectronApp, [
      {
        sql: 'DELETE FROM settings WHERE key = ?',
        params: ['original_default_project_identity_v1'],
      },
    ])
  ).toEqual([1]);
  const url = new URL(page.url());
  url.searchParams.delete('e2e');
  await page.goto(url.toString());
  const saveAsFiles = page.getByRole('button', {
    name: 'Save library primers as files',
    exact: true,
  });
  await expect(saveAsFiles).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async (id) => {
        const rows = await window.electronAPI.db.select<Array<{ value: string }>>(
          'SELECT value FROM settings WHERE key = ?',
          ['primer_recovery_inventory_v1']
        );
        if (!rows[0]) return null;
        const inventory = JSON.parse(rows[0].value) as {
          originalProject?: unknown;
          entries: Array<{ id: string; status: string; workspaceId: number | null }>;
        };
        const entry = inventory.entries.find((candidate) => candidate.id === id);
        return {
          status: entry?.status,
          workspaceId: entry?.workspaceId,
          requiresIdentity: Boolean(inventory.originalProject),
        };
      }, fixture.id)
    )
    .toEqual({ status: 'legacy-library', workspaceId: null, requiresIdentity: false });
  await expect(page.getByText('Identify original My Project', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Primer recovery couldn.t finish/)).toHaveCount(0);
  const snapshot = await page.evaluate(
    async (id) => ({
      entities: await window.electronAPI.lims.queryEntities({ id }),
      primers: await window.electronAPI.db.select<
        Array<{ id: string; workspace_id: number | null; catalog_number: string }>
      >('SELECT id, workspace_id, catalog_number FROM primers WHERE id = ?', [id]),
      ordinary: await window.electronAPI.db.select<Array<{ repo_uuid: string }>>(
        'SELECT repo_uuid FROM workspaces WHERE repo_uuid IS NOT NULL AND origin_path IS NULL'
      ),
    }),
    fixture.id
  );
  expect(snapshot.entities).toEqual([]);
  expect(snapshot.primers).toEqual([
    { id: fixture.id, workspace_id: null, catalog_number: 'OLD-REVIEW' },
  ]);
  expect(snapshot.ordinary).toEqual([{ repo_uuid: fixture.originalUuid }]);
  expect(
    await page.evaluate(() => window.electronAPI.workspace.getOriginalDefaultProject())
  ).toMatchObject({ status: 'unresolved', reason: 'identity-not-recorded' });

  await saveAsFiles.click();
  await expect(
    page.getByText('Your library primers are saved in the Recovered primers project.')
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .evaluate(
          async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0]?.workspaceId,
          fixture.id
        )
        .catch((error: unknown) => {
          if (String(error).includes('WORKSPACE_SYNC_DATABASE_BUSY')) return null;
          throw error;
        })
    )
    .toEqual(expect.any(Number));
  const [recovered] = await page.evaluate(
    (id) => window.electronAPI.lims.queryEntities({ id }),
    fixture.id
  );
  const [owner] = await page.evaluate(
    (workspaceId) =>
      window.electronAPI.db.select<Array<{ path: string; repo_uuid: string }>>(
        'SELECT path, repo_uuid FROM workspaces WHERE id = ?',
        [workspaceId]
      ),
    recovered.workspaceId
  );
  expect(owner.repo_uuid).not.toBe(fixture.originalUuid);
  const artifact = recovered.fields.artifact as { relativePath: string };
  const path = join(owner.path, artifact.relativePath);
  expect(JSON.parse(readFileSync(path, 'utf8')).id).toBe(fixture.id);
  expect(
    await page.evaluate(() => window.electronAPI.workspace.getOriginalDefaultProject())
  ).toMatchObject({ status: 'unresolved', reason: 'identity-not-recorded' });
  await openLimsRegistry(page);
  await page.getByTestId('lims-registry-compact-search').fill(recovered.name);
  await page
    .getByTestId(`lims-registry-compact-row-${fixture.id}`)
    .getByRole('button', { name: `Open ${recovered.name}`, exact: true })
    .click();
  const editor = page.locator('[data-testid="primer-creation-tab"]:visible');
  await expect(editor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    recovered.name
  );
  await expect(editor.getByTestId('primer-sequence-input')).toHaveValue('ACGTTGCAAGTCCTGATCGA');
  await expect(page.getByTestId('lims-registry-compact')).toBeVisible();
  await expect(page.getByTestId('lims-registry-overlay')).toHaveCount(0);
  expect(failures).toEqual([]);
});

test('Retained explicit backup evidence recovers the renamed original before unassigned saves', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}) => {
  const failures = collectLimsRuntimeFailures(page);
  const userData = await noWorkspaceElectronApp.evaluate(({ app }) => app.getPath('userData'));
  const prepared = await page.evaluate(async () => {
    const original = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'My Project',
      originalDefaultProject: true,
    });
    const before = await window.electronAPI.workspace.getOriginalDefaultProject();
    if (before.status !== 'ready') throw new Error(before.message);
    return { original, before };
  });
  expect(
    await runNativeStatements(noWorkspaceElectronApp, [
      {
        sql: 'DELETE FROM settings WHERE key = ?',
        params: ['original_default_project_identity_v1'],
      },
      {
        sql: 'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
        params: ['default_workspace_path', prepared.original.rootPath, Date.now()],
      },
    ])
  ).toEqual([1, 1]);
  const version = await nativeWorkspaceSchemaVersionFixture(noWorkspaceElectronApp);
  const backupPath = `${userData}/dnaforge-backup-v${version}-${Date.now()}.db`;
  await runNativeStatements(noWorkspaceElectronApp, [
    { sql: 'VACUUM INTO ?', params: [backupPath] },
  ]);
  expect(
    await runNativeStatements(noWorkspaceElectronApp, [
      { sql: 'DELETE FROM settings WHERE key = ?', params: ['default_workspace_path'] },
    ])
  ).toEqual([1]);
  const fixture = await page.evaluate(
    async ({ original, before, backupPath }) => {
      await window.electronAPI.workspace.rename({
        repoPath: original.rootPath,
        name: 'Original renamed before recovery',
      });
      const other = await window.electronAPI.workspace.createEmptyWorkspace({ name: 'My Project' });
      window.__workspaceStore.getState().addFolder(other.rootPath, other.displayName);
      window.__workspaceStore.setState({ selectedPath: other.rootPath });
      return { original, before, other, backupPath };
    },
    { ...prepared, backupPath }
  );
  const backupBefore = readFileSync(fixture.backupPath);
  const resolution = await page.evaluate(() =>
    window.electronAPI.workspace.getOriginalDefaultProject()
  );
  expect(resolution).toMatchObject({
    status: 'ready',
    evidence: 'legacy-backup',
    project: { ...fixture.before.project, displayName: 'Original renamed before recovery' },
  });
  const saved = await page.evaluate(() =>
    window.electronAPI.lims.registerEntity({
      kind: 'strain',
      name: 'Backup-proven project assignment',
      fields: {},
    })
  );
  expect(saved.workspaceId).toBe(fixture.before.project.workspaceId);
  expect(readFileSync(fixture.backupPath)).toEqual(backupBefore);
  expect(existsSync(fixture.backupPath + '-wal')).toBe(false);
  expect(existsSync(fixture.backupPath + '-shm')).toBe(false);
  expect(failures).toEqual([]);
});

test('Normal startup recovers primers across active projects without selecting their owner', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}) => {
  test.setTimeout(120_000);
  const failures = collectLimsRuntimeFailures(page);
  const projects = await page.evaluate(async () => {
    const original = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'My Project',
      originalDefaultProject: true,
    });
    const other = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Another project',
    });
    const [otherRow] = await window.electronAPI.db.select<Array<{ id: number }>>(
      'SELECT id FROM workspaces WHERE path = ?',
      [other.rootPath]
    );
    return { original, other, otherId: otherRow.id };
  });
  const ids = [randomUUID(), randomUUID()];
  expect(
    await runNativeStatements(
      noWorkspaceElectronApp,
      ids.map((id, index) => ({
        sql: `INSERT INTO primers (
        id, catalog_number, name, sequence, length, tm, gc_percent, origin, status,
        workspace_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          id,
          `OLD-${index}`,
          `Startup recovery ${index}`,
          'ACGTTGCAAGTCCTGATCGA',
          20,
          8.25,
          33.25,
          'import',
          'received',
          index === 0 ? null : projects.otherId,
          1_700_000_000_000,
          1_700_000_001_000,
        ],
      }))
    )
  ).toEqual([1, 1]);
  await page.evaluate((otherRoot) => {
    window.__workspaceStore.setState({ folders: [], selectedPath: otherRoot });
  }, projects.other.rootPath);
  const fixture = { ...projects, ids };

  const url = new URL(page.url());
  url.searchParams.delete('e2e');
  await page.goto(url.toString());
  await expect
    .poll(async () =>
      page.evaluate(async (ids) => {
        const entities = await Promise.all(
          ids.map(async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0])
        );
        return entities.map((entity) => Boolean(entity?.fields.artifact));
      }, fixture.ids)
    )
    .toEqual([true, true]);
  const recovered = await page.evaluate(
    async (ids) =>
      Promise.all(ids.map(async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0])),
    fixture.ids
  );
  const original = await page.evaluate(() =>
    window.electronAPI.workspace.getOriginalDefaultProject()
  );
  expect(original.status).toBe('ready');
  if (original.status !== 'ready') throw new Error(original.message);
  expect(recovered.map((entity) => entity.workspaceId)).toEqual([
    original.project.workspaceId,
    fixture.otherId,
  ]);
  for (const [index, entity] of recovered.entries()) {
    const artifact = entity.fields.artifact as { relativePath: string };
    const root = index === 0 ? fixture.original.rootPath : fixture.other.rootPath;
    const bytes = readFileSync(join(root, artifact.relativePath), 'utf8');
    expect(JSON.parse(bytes).id).toBe(fixture.ids[index]);
    expect(
      execFileSync('git', ['-C', root, 'show', `HEAD:${artifact.relativePath}`], {
        encoding: 'utf8',
      })
    ).toBe(bytes);
  }
  expect(failures).toEqual([]);
});

test('The original My Project remains the default after rename and selecting another project', async ({
  noWorkspacePage: page,
}) => {
  test.setTimeout(90_000);
  const failures = collectLimsRuntimeFailures(page);
  const result = await page.evaluate(async () => {
    const original = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'My Project',
      originalDefaultProject: true,
    });
    const before = await window.electronAPI.workspace.getOriginalDefaultProject();
    if (before.status !== 'ready') throw new Error(before.message);
    await window.electronAPI.workspace.rename({
      repoPath: original.rootPath,
      name: 'Renamed original project',
    });
    const other = await window.electronAPI.workspace.createEmptyWorkspace({ name: 'My Project' });
    window.__workspaceStore.getState().addFolder(other.rootPath, other.displayName);
    window.__workspaceStore.setState({ selectedPath: other.rootPath });
    const after = await window.electronAPI.workspace.getOriginalDefaultProject();
    if (after.status !== 'ready') throw new Error(after.message);
    const repeat = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'My Project',
      originalDefaultProject: true,
    });
    const entity = await window.electronAPI.lims.registerEntity({
      kind: 'strain',
      name: 'Original project assignment',
      fields: {},
      workspaceId: null,
    });
    return { original, before, other, after, repeat, entity };
  });

  expect(result.after).toEqual({
    ...result.before,
    project: { ...result.before.project, displayName: 'Renamed original project' },
  });
  expect(result.after.project.rootPath).toBe(result.original.rootPath);
  expect(result.after.project.rootPath).not.toBe(result.other.rootPath);
  expect(result.repeat.rootPath).toBe(result.original.rootPath);
  expect(result.repeat.displayName).toBe('Renamed original project');
  expect(result.entity.workspaceId).toBe(result.before.project.workspaceId);
  await openLimsRegistry(page);
  await page.getByTestId('lims-registry-compact-search').fill(result.entity.name);
  await page
    .getByTestId(`lims-registry-compact-row-${result.entity.id}`)
    .getByRole('button', { name: `Show details for ${result.entity.name}`, exact: true })
    .click();
  await expect(page.getByTestId('lims-registry-preview')).toContainText(result.entity.name);
  expect(failures).toEqual([]);
});

test('Registry project filtering retains identity through Details and Open for saved sequences and primers', async ({
  page,
}) => {
  test.setTimeout(180_000);
  expect(new URL(page.url()).protocol).toBe('file:');
  const failures = collectLimsRuntimeFailures(page);
  page.on('console', (message) => {
    if (message.type() === 'error' && /primer/i.test(message.text())) failures.push(message.text());
  });
  await page.waitForFunction(isScenarioPresetReady);
  const root = await page.evaluate(async () => {
    await window.__scenarios.applyDevScenarioPreset('sequence-package-metadata');
    const owners = window.__workspaceStore
      .getState()
      .folders.filter((folder) => folder.name === 'sequence-metadata');
    if (owners.length !== 1) throw new Error('The ordinary fixture project was not mounted.');
    return owners[0].path;
  });
  const markerPath = join(root, 'sequences/pUC19-package/.forge/plasmid.json');
  const sequenceId = JSON.parse(readFileSync(markerPath, 'utf8')).id as string;
  const picker = await openRootAddPicker(page, root);
  await picker.getByRole('menuitem', { name: 'DNA oligos', exact: true }).click();
  const create = page
    .getByRole('menu', { name: 'DNA oligos actions' })
    .getByRole('menuitem', { name: 'Create', exact: true });
  await create.focus();
  await create.press('Enter');
  const editor = page.locator('[data-testid="primer-creation-tab"]:visible');
  await editor.getByTestId('primer-tm-model-inline').click();
  await page.getByTestId('primer-tm-model-inline-option-local').click();
  const primerName = 'RegistryActivationPrimer';
  const bases = 'ACGTTGCAAGTCCTGATCGA';
  await editor.getByTestId('primer-name-input').fill(primerName);
  await editor.getByTestId('primer-sequence-input').fill(bases);
  await editor.getByRole('button', { name: 'Save Primer', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const primerPath = join(root, `${primerName}.primer.json`);
  const primerBytes = readFileSync(primerPath, 'utf8');
  const primer = JSON.parse(primerBytes) as { registry: { entityId: string } };
  const projects = await page.evaluate(async (entityId) => {
    const [entity] = await window.electronAPI.lims.queryEntities({ id: entityId, limit: 1 });
    if (!entity?.workspaceId) throw new Error('The saved primer is missing its project.');
    const other = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Other Registry project',
    });
    const [project] = await window.electronAPI.db.select<Array<{ id: number }>>(
      'SELECT id FROM workspaces WHERE path = ?',
      [other.rootPath]
    );
    const otherRecord = await window.electronAPI.lims.registerEntity({
      kind: 'strain',
      name: 'Record in another project',
      fields: {},
      workspaceId: project.id,
    });
    const bridge = window.__test as unknown as {
      mountFolderInPlace(root: string): Promise<void>;
    };
    await bridge.mountFolderInPlace(other.rootPath);
    window.__workspaceStore.setState({ selectedPath: other.rootPath });
    return { ownerId: entity.workspaceId, otherRecord };
  }, primer.registry.entityId);
  await openLimsRegistry(page);
  await expect(
    page.getByTestId(`lims-registry-compact-row-${projects.otherRecord.id}`)
  ).toBeVisible();
  await filterRegistryProject(page, String(projects.ownerId));
  await expect(
    page.getByTestId(`lims-registry-compact-row-${projects.otherRecord.id}`)
  ).toHaveCount(0);
  await expect(page.getByTestId(`lims-registry-compact-row-${sequenceId}`)).toBeVisible();
  await expect(
    page.getByTestId(`lims-registry-compact-row-${primer.registry.entityId}`)
  ).toBeVisible();
  const closeTabs = () =>
    page.evaluate(() => {
      const canvas = window.__canvasStore.getState();
      for (const panel of Object.values(canvas.panels))
        for (const tab of [...panel.tabs]) canvas.closeTab(panel.id, tab.id);
    });
  const tabs = () =>
    page.evaluate(() =>
      Object.values(window.__canvasStore.getState().panels)
        .flatMap((panel) => panel.tabs)
        .map((tab) => ({
          type: tab.type,
          entityId: tab.entityId,
          artifactDocument: tab.artifactDocument,
        }))
    );
  const expectOwnerProjectFilter = async () => {
    const panel = await openRegistryFilterCategory(page, 'Project');
    await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(1);
    await expect(
      panel.locator(`input[type="checkbox"][value="${projects.ownerId}"]`)
    ).toBeChecked();
    await panel.getByRole('button', { name: 'Done', exact: true }).click();
  };

  for (const entity of [
    { id: sequenceId, name: 'pUC19 sequence', kind: 'sequence' },
    { id: primer.registry.entityId, name: primerName, kind: 'primer' },
  ]) {
    await closeTabs();
    await openLimsRegistry(page);
    await page.getByTestId('lims-registry-compact-search').fill(entity.name);
    const compact = page.getByTestId(`lims-registry-compact-row-${entity.id}`);
    await expect(
      compact.getByRole('button', { name: `Open ${entity.name}`, exact: true })
    ).toBeEnabled();
    await compact
      .getByRole('button', { name: `Show details for ${entity.name}`, exact: true })
      .click();
    await expect(page.getByTestId('lims-registry-preview')).toContainText(entity.name);
    await expectOwnerProjectFilter();
    expect(await tabs()).toEqual([]);
    const row = page.getByTestId(`lims-registry-row-${entity.id}`);
    await row.focus();
    await row.press('Enter');
    expect(await tabs()).toEqual([]);
    await row.getByRole('button', { name: `Open ${entity.name}`, exact: true }).click();
    await expect(page.getByTestId('lims-registry-compact')).toBeVisible();
    await expect(page.getByTestId('lims-registry-overlay')).toHaveCount(0);
    await expect(page.getByTestId('lims-panel')).toBeVisible();
    await expectOwnerProjectFilter();
    if (entity.kind === 'sequence') {
      await expect(page.getByTestId('sequence-loaded')).toBeVisible();
      await expect
        .poll(async () =>
          page.evaluate(
            (id) =>
              window.__test
                .getLoadedSequences()
                .sequences.find((sequence) => sequence.documentId === id)?.length,
            entity.id
          )
        )
        .toBe(2686);
      await assertCanvasHasContentEventually(page, 'sequence-minimap', { minNonBackground: 500 });
      expect(await tabs()).toContainEqual(
        expect.objectContaining({ type: 'sequence', entityId: entity.id })
      );
    } else {
      const savedEditor = page.locator('[data-testid="primer-creation-tab"]:visible');
      await expect(savedEditor.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
        primerName
      );
      await expect(savedEditor.getByTestId('primer-sequence-input')).toHaveValue(bases);
      expect(await tabs()).toContainEqual(
        expect.objectContaining({
          type: 'primer',
          artifactDocument: expect.objectContaining({
            persistence: 'persisted',
            artifactPath: primerPath,
          }),
        })
      );
    }
  }
  await page.getByTestId('lims-registry-compact-search').fill('');
  const projectFilters = await openRegistryFilterCategory(page, 'Project');
  await projectFilters.locator(`input[type="checkbox"][value="${projects.ownerId}"]`).uncheck();
  await projectFilters.getByRole('button', { name: 'Done', exact: true }).click();
  for (const id of [sequenceId, primer.registry.entityId, projects.otherRecord.id]) {
    await expect(page.getByTestId(`lims-registry-compact-row-${id}`)).toBeVisible();
  }
  expect(readFileSync(primerPath, 'utf8')).toBe(primerBytes);
  expect(failures).toEqual([]);
});

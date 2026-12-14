// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import {
  createSavedResidueSelectionDocument,
  serializeSavedResidueSelectionDocument,
} from '../../packages/core/workspace-editor/src/saved-residue-selection';
import { entityArtifactSchemaSnapshot } from '../../apps/desktop/src/shared/entity-artifact';
import {
  readLimsEntityAndHistorySnapshot,
  setLimsEntityArtifactSchema,
} from './helpers/lims-audit-oracle';
import {
  openLimsRegistry,
  expandLimsRegistry,
  openImportWizard,
  proceedPastDestination,
  applyImport,
  collectLimsRuntimeFailures,
} from './lims-shared';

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

async function reconcile(page: Page, root: string) {
  await page.evaluate(async (path) => {
    await window.__test.reconcileWorkspaceRootForTest(path);
  }, root);
}

for (const projectKind of ['ordinary', 'managed'] as const) {
  test(`${projectKind} project reconstructs a saved selection without waiting on its own lock`, async ({
    page,
    workspace,
    electronApp,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const root =
      projectKind === 'ordinary'
        ? workspace.dir
        : await page.evaluate(async () => {
            const created = await window.electronAPI.workspace.createEmptyWorkspace({
              name: 'Saved selections',
            });
            return (created as unknown as { rootPath: string }).rootPath;
          });
    const id = randomUUID();
    const path = join(root, 'selected.wpselection.json');
    const bytes = serializeSavedResidueSelectionDocument(
      createSavedResidueSelectionDocument({
        id,
        name: 'Selected residues',
        color: '#ef4444',
        revisionId: randomUUID(),
        createdAt: '2026-07-14T12:00:00.000Z',
        actor: { kind: 'user' },
        members: [
          {
            id: randomUUID(),
            selection: {
              target: {
                moleculeId: 'protein:sha256:abc123',
                moleculeKind: 'protein',
                coordinateSystem: 'residue',
                intervals: [{ start: 0, end: 3 }],
              },
            },
            scope: { kind: 'polymer' },
            polymerRevision: {
              moleculeId: 'protein:sha256:abc123',
              moleculeKind: 'protein',
              sequenceDigestSha256: 'abc123',
            },
          },
        ],
      })
    );
    writeFileSync(path, bytes);
    expect(
      realpathSync(
        execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], {
          encoding: 'utf8',
        }).trim()
      )
    ).toBe(realpathSync(root));
    execFileSync('git', ['-C', root, 'add', '--', 'selected.wpselection.json']);
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.name=Registry fixture',
      '-c',
      'user.email=test@waypoint.dev',
      'commit',
      '-m',
      'Save residue selection fixture',
    ]);
    await electronApp.evaluate(({ BrowserWindow }, workspaceRoot) => {
      BrowserWindow.getAllWindows()[0].webContents.send('workspace:set-path', workspaceRoot);
    }, root);
    await reconcile(page, root);
    const bindings = () =>
      page.evaluate(
        (entityId) =>
          window.electronAPI.db.select<
            Array<{ id: string; entity_id: string; path: string; object_uuid: string }>
          >(
            "SELECT id,entity_id,path,object_uuid FROM catalog_entity_files WHERE entity_id=? AND status='current'",
            [entityId]
          ),
        id
      );
    const before = await bindings();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ entity_id: id, path });
    expect(before[0].object_uuid).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible();
    await reconcile(page, root);
    expect(await bindings()).toEqual(before);
    const item = fileTreeItemByName(page, 'selected.wpselection.json');
    if (!(await item.isVisible())) await page.getByTestId('files-button').click();
    await expect(item).toBeVisible();
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    expect(failures).toEqual([]);
  });
}

test('retained generic developer-source files disappear from Registry while application records remain visible', async ({
  page,
  workspace,
  electronApp,
}) => {
  const failures = collectLimsRuntimeFailures(page);
  const root = mkdtempSync(join(dirname(workspace.dir), 'generic-developer-source-'));
  execFileSync('git', ['init', '--initial-branch=source-fixture', root]);
  mkdirSync(join(root, 'records'));
  try {
    await runNativeStatements(electronApp, [
      {
        sql: 'INSERT INTO workspaces(name,path,created_at) VALUES(?,?,?)',
        params: ['Developer source fixture', root, Date.now()],
      },
    ]);
    const schema = await page.evaluate(async () => {
      const found = (await window.electronAPI.lims.listSchemas()).find(
        (entry) => entry.entityKind === 'strain'
      );
      if (!found) throw new Error('Built-in strain schema is missing');
      return found;
    });
    const snapshot = entityArtifactSchemaSnapshot(schema);
    const sources = ['waypoint.entity.v1', 'waypoint.entity.v2'].map((format) => {
      const registration = {
        id: randomUUID(),
        kind: 'strain',
        name: `Retained source ${format}`,
        fields: {
          genotypeCanonical: 'recA1',
          artifact: {
            schema: 'waypoint.entity.v2',
            relativePath: `records/${format}.entity.json`,
          },
        },
        registrationStatus: 'registered' as const,
        domainStatus: null,
      };
      const path = join(root, registration.fields.artifact.relativePath);
      writeFileSync(
        path,
        JSON.stringify(
          {
            schema: 'waypoint.entity.v2',
            ...registration,
            relationships: [],
            source: { type: 'manual', values: {} },
            schemaRevisionId: snapshot.schemaRevisionId,
            schemaSnapshot: snapshot,
            archived: false,
          },
          null,
          2
        )
      );
      return { path, registration };
    });
    const setup = await page.evaluate(
      async ({ sourceRoot, registrations, snapshot }) => {
        const [owner] = await window.electronAPI.db.select<Array<{ id: number }>>(
          'SELECT id FROM workspaces WHERE path=?',
          [sourceRoot]
        );
        const records = [];
        for (const registration of registrations) {
          records.push(
            await window.electronAPI.lims.registerEntity({
              ...registration,
              schemaRevisionId: snapshot.schemaRevisionId,
              schemaSnapshot: snapshot,
              workspaceId: owner.id,
            })
          );
        }
        const owned = await window.electronAPI.lims.registerEntity({
          kind: 'strain',
          name: 'Application record with source provenance',
          workspaceId: owner.id,
          fields: { genotypeCanonical: 'recA1', sourcePath: `${sourceRoot}/input.csv` },
        });
        return { records, owned };
      },
      { sourceRoot: root, registrations: sources.map((source) => source.registration), snapshot }
    );
    const [legacy] = sources;
    const current = JSON.parse(readFileSync(legacy.path, 'utf8'));
    const {
      schemaRevisionId: _revision,
      schemaSnapshot: _snapshot,
      archived: _archived,
      ...legacyContent
    } = current;
    writeFileSync(
      legacy.path,
      JSON.stringify(
        {
          ...legacyContent,
          schema: 'waypoint.entity.v1',
          fields: {
            ...legacyContent.fields,
            artifact: { ...legacyContent.fields.artifact, schema: 'waypoint.entity.v1' },
          },
        },
        null,
        2
      )
    );
    expect(
      await setLimsEntityArtifactSchema(electronApp, legacy.registration.id, 'waypoint.entity.v1')
    ).toBe(1);
    const paths = sources.map((source) => source.path);
    const bytes = paths.map((path) => readFileSync(path, 'utf8'));
    const ids = setup.records.map((record) => record.id);
    const retained = () => readLimsEntityAndHistorySnapshot(electronApp, ids);
    const before = await retained();
    expect(before.rows).toHaveLength(ids.length);
    expect(before.history.length).toBeGreaterThan(0);
    await page.evaluate(async (sourceRoot) => {
      const key = 'developer-import-source-roots';
      const rows = await window.electronAPI.db.select<Array<{ value: string }>>(
        'SELECT value FROM settings WHERE key=?',
        [key]
      );
      await window.electronAPI.db.execute(
        'INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
        [
          key,
          JSON.stringify([...(rows[0] ? JSON.parse(rows[0].value) : []), sourceRoot]),
          Date.now(),
        ]
      );
    }, root);
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible();
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.getByTestId('lims-registry-search').fill('Retained source');
    for (const id of ids) {
      await expect(page.getByTestId(`lims-registry-row-${id}`)).toHaveCount(0);
      expect(
        await page.evaluate(
          (entityId) => window.electronAPI.lims.queryEntities({ id: entityId }),
          id
        )
      ).toEqual([]);
    }
    await page.getByTestId('lims-registry-search').fill(setup.owned.name);
    await expect(page.getByTestId(`lims-registry-row-${setup.owned.id}`)).toBeVisible();
    expect(await retained()).toEqual(before);
    expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(bytes);
    expect(failures).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('trashing a project refuses a stale generic Registry action without changing the saved file or history', async ({
  page,
  electronApp,
}) => {
  const failures = collectLimsRuntimeFailures(page);
  const root = await page.evaluate(
    async () =>
      (
        (await window.electronAPI.workspace.createEmptyWorkspace({
          name: 'Trash protection',
        })) as unknown as { rootPath: string }
      ).rootPath
  );
  await electronApp.evaluate(({ BrowserWindow }, path) => {
    BrowserWindow.getAllWindows()[0].webContents.send('workspace:set-path', path);
  }, root);
  await expect(page.locator(`button[role="treeitem"][data-entry-path="${root}"]`)).toBeVisible();
  await openLimsRegistry(page);
  await openImportWizard(page, 'strain');
  await page.getByTestId('lims-import-drop-input').setInputFiles({
    name: 'trash-protection.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Genotype\nTrash protected strain,recA1\n'),
  });
  await proceedPastDestination(page);
  await page.getByTestId('lims-import-next').click();
  await expect(page.getByTestId('lims-import-step-destination')).toHaveAttribute(
    'data-active',
    'true'
  );
  await page.getByTestId(`lims-import-destination-folder-${root}`).click();
  await applyImport(page);
  await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
  const record = await page.evaluate(
    async () =>
      (await window.electronAPI.lims.queryEntities({ search: 'Trash protected strain' }))[0]
  );
  const [owner] = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ path: string }>>(
        'SELECT path FROM workspaces WHERE id=?',
        [id]
      ),
    record.workspaceId
  );
  expect(owner.path).toBe(root);
  const path = join(root, (record.fields.artifact as { relativePath: string }).relativePath);
  const bytes = readFileSync(path, 'utf8');
  const retained = () => readLimsEntityAndHistorySnapshot(electronApp, [record.id]);
  const before = await retained();
  expect(before.rows).toHaveLength(1);
  expect(before.history.length).toBeGreaterThan(0);
  await page.getByTestId('files-button').click();
  await page
    .locator(`button[role="treeitem"][data-entry-path="${root}"]`)
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Move to Trash/i }).click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(
    page.locator('[data-toast-definition="app-couldn-t-move-example-to-trash"]')
  ).toBeVisible();
  await expect(page.locator(`button[role="treeitem"][data-entry-path="${root}"]`)).toBeVisible();
  expect(
    (
      await page.evaluate(
        (id) =>
          window.electronAPI.db.select<Array<{ trashed_at: number | null }>>(
            'SELECT trashed_at FROM workspaces WHERE id=?',
            [id]
          ),
        record.workspaceId
      )
    )[0].trashed_at
  ).toBeNull();
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  expect(await retained()).toEqual(before);
  expect(failures).toEqual([]);
});

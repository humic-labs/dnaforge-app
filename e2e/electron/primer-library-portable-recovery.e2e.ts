// @electron-lane linux
import { cpSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';

const bases = 'ACGTTGCAAGTCCTGATCGATAGCTAGC';
let recoveredFolder: string;
async function expandPrimerFolder(page: import('@playwright/test').Page, root: string) {
  const folder = page.locator(
    `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(join(root, 'primers'))}]`
  );
  await expect(folder).toBeVisible();
  if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click();
}
async function expectOpenedPrimer(page: import('@playwright/test').Page, name: string) {
  await expect(page.getByTestId('primer-sequence-input')).toHaveValue(bases);
  const metadata = page.getByTestId('primer-toolbar-metadata');
  if ((await metadata.getAttribute('aria-pressed')) === 'false') await metadata.click();
  await expect(page.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(name);
}
const fixtureRows = Array.from({ length: 375 }, (_, index) => ({
  id: `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`,
  name: index === 0 ? 'POP5_R' : `Existing primer ${index}`,
  sequence: bases,
  length: bases.length,
  notes: 'Retained original notes',
  stock_location: 'Original freezer',
  vendor: 'Original supplier',
  created_at: 1_600_000_000_000,
  updated_at: 1_600_000_010_000,
}));

test.describe.serial('portable legacy primer recovery', () => {
  test('saves all 375 database-only primers into one recoverable project through the visible action', async ({
    electronApp,
    page,
    workspace,
    relaunchElectron,
  }, testInfo) => {
    test.setTimeout(240_000);
    await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), workspace.dir);
    await electronApp.evaluate(({ app }, rows) => {
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const modules = runtime.getBuiltinModule('module') as typeof import('node:module');
      const path = runtime.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = modules.createRequire(path.join(app.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        if ((db.prepare('SELECT COUNT(*) AS n FROM primers').get() as { n: number }).n !== 0)
          throw new Error('Historical fixture requires an empty isolated library.');
        db.transaction(() => {
          const insert = db.prepare(
            'INSERT INTO primers (id,name,sequence,length,notes,stock_location,vendor,created_at,updated_at,origin,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
          );
          for (const row of rows)
            insert.run(
              row.id,
              row.name,
              row.sequence,
              row.length,
              row.notes,
              row.stock_location,
              row.vendor,
              row.created_at,
              row.updated_at,
              'import',
              'received'
            );
          db.prepare('DELETE FROM settings WHERE key IN (?,?,?)').run(
            'original_default_project_identity_v1',
            'default_workspace_path',
            'primer_recovery_inventory_v1'
          );
        })();
      } finally {
        db.close();
      }
    }, fixtureRows);
    const restarted = await relaunchElectron(undefined, 'app');
    page = await restarted.firstWindow();
    await expect(page.getByTestId('files-button')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Save library primers as files', exact: true })
    ).toBeVisible();
    await testInfo.attach('database-only-before-migration', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.getByRole('button', { name: 'Save library primers as files', exact: true }).click();
    await expect
      .poll(
        async () =>
          page
            .evaluate(() =>
              window.electronAPI.db.select<Array<{ n: number }>>(
                'SELECT COUNT(*) AS n FROM catalog_entity_files WHERE entity_id IN (SELECT id FROM primers) AND status=?',
                ['current']
              )
            )
            .then((rows) => rows[0]?.n),
        { timeout: 180_000 }
      )
      .toBe(375);
    const result = await page.evaluate(() =>
      window.electronAPI.workspace.recoverLegacyPrimerLibrary()
    );
    expect(result).toMatchObject({ status: 'complete', total: 375, recovered: 375, errors: [] });
    if (result.status === 'empty') throw new Error('Recovery project missing.');
    expect(
      await page.evaluate(() =>
        window.electronAPI.db.select('SELECT key FROM settings WHERE key IN (?,?)', [
          'original_default_project_identity_v1',
          'default_workspace_path',
        ])
      )
    ).toEqual([]);
    const files = readdirSync(result.workspaceRoot, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.primer.json'));
    expect(files).toHaveLength(375);
    const documents = files.map((file) =>
      JSON.parse(readFileSync(join(result.workspaceRoot, file), 'utf8'))
    );
    expect(documents.map((document) => document.id).sort()).toEqual(
      fixtureRows.map((row) => row.id).sort()
    );
    for (const row of fixtureRows) {
      const saved = documents.find((document) => document.id === row.id);
      expect(saved).toMatchObject({
        name: row.name,
        sequence: { bases: row.sequence },
        inventory: { stockLocation: row.stock_location, vendor: row.vendor, origin: 'import' },
        metadata: {
          createdAt: new Date(row.created_at).toISOString(),
          updatedAt: new Date(row.updated_at).toISOString(),
        },
        recovery: { source: 'legacy' },
      });
      expect(JSON.stringify(saved)).toContain(row.notes);
    }
    const popFile = files.find(
      (file) =>
        JSON.parse(readFileSync(join(result.workspaceRoot, file), 'utf8')).id === fixtureRows[0].id
    )!;
    await expandPrimerFolder(page, result.workspaceRoot);
    await fileTreeItemByName(page, popFile.split(/[\\/]/).pop()!).dblclick();
    await expectOpenedPrimer(page, 'POP5_R');
    await testInfo.attach('recovered-primer-editor', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    recoveredFolder = testInfo.outputPath('portable-recovered-project');
    mkdirSync(recoveredFolder);
    cpSync(result.workspaceRoot, recoveredFolder, { recursive: true });
    await testInfo.attach('portable-primer-file-inventory', {
      body: JSON.stringify({ files, ids: documents.map((document) => document.id), result }),
      contentType: 'application/json',
    });
  });

  test('restores every primer from only the project folder into a fresh profile and saves through the normal editor', async ({
    page,
    relaunchElectron,
  }, testInfo) => {
    test.setTimeout(120_000);
    expect(recoveredFolder).toBeTruthy();
    expect(
      await page.evaluate(() => window.electronAPI.db.select('SELECT COUNT(*) AS n FROM primers'))
    ).toEqual([{ n: 0 }]);
    await page.evaluate((root) => window.__test.mountFolderInPlace(root), recoveredFolder);
    await page.evaluate(
      (root) => window.__test.waitForWorkspaceReconcileIdle(root),
      recoveredFolder
    );
    const restored = await page.evaluate(() =>
      window.electronAPI.db.select<
        Array<{
          id: string;
          name: string;
          sequence: string;
          notes: string;
          stock_location: string;
          vendor: string;
          created_at: number;
          updated_at: number;
        }>
      >(
        'SELECT id,name,sequence,notes,stock_location,vendor,created_at,updated_at FROM primers ORDER BY id'
      )
    );
    expect(restored).toEqual(fixtureRows.map(({ length: _length, ...row }) => row));
    const files = readdirSync(recoveredFolder, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.primer.json'));
    const popFile = files.find(
      (file) =>
        JSON.parse(readFileSync(join(recoveredFolder, file), 'utf8')).id === fixtureRows[0].id
    )!;
    await expandPrimerFolder(page, recoveredFolder);
    await fileTreeItemByName(page, popFile.split(/[\\/]/).pop()!).dblclick();
    await expectOpenedPrimer(page, 'POP5_R');
    await page.getByRole('button', { name: 'Edit Name', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('POP5_R restored');
    await page.getByTestId('sequence-metadata-save').click();
    await expect
      .poll(() => JSON.parse(readFileSync(join(recoveredFolder, popFile), 'utf8')).name)
      .toBe('POP5_R restored');
    page = await relaunchElectron(recoveredFolder);
    await expandPrimerFolder(page, recoveredFolder);
    await fileTreeItemByName(page, popFile.split(/[\\/]/).pop()!).dblclick();
    await expectOpenedPrimer(page, 'POP5_R restored');
    await expect(page.getByText(/Primer recovery couldn.t finish/)).toHaveCount(0);
    await testInfo.attach('fresh-profile-restart', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await testInfo.attach('restored-primer-rows', {
      body: JSON.stringify(restored),
      contentType: 'application/json',
    });
  });
});

// @electron-lane linux
import { test as base } from './electron-fixtures';
import { expect } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const BUNDLE = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace'
);
const STRUCTURE_SOURCE = join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1BNA.pdb');
const NB_DIR = 'notebooks/MoClo Golden Gate — red fluorescent transcription unit';
const NOTEBOOK_FILES = [
  `${NB_DIR}/.forge/notebook.json`,
  `${NB_DIR}/MoClo Golden Gate — red fluorescent transcription unit.md`,
];
const STRUCTURE_REL = 'structures/1BNA.pdb';
const STRAIN_NAME = 'Atlas BL21 test strain';
const STRAIN_NOTE = 'registry search acceptance';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'notebook-at-registry-search' });
    for (const rel of NOTEBOOK_FILES) {
      const dest = join(ws.dir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(BUNDLE, rel), dest);
    }
    mkdirSync(join(ws.dir, dirname(STRUCTURE_REL)), { recursive: true });
    cpSync(STRUCTURE_SOURCE, join(ws.dir, STRUCTURE_REL));
    ws.git('add .');
    ws.git('commit -m "add notebook and structure"');
    declareStandaloneCoordinateFiles(ws, [STRUCTURE_REL]);
    await use(ws);
    ws.cleanup();
  },
});

test('sidebar search recovers entries missed while index maintenance was absent', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const title = 'Recovered index notebook';
  const body = 'The original notebook body survives index repair.';
  const entityId = await electronApp.evaluate(
    ({ app }, { title, body, notebookId, root }) => {
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const module = runtime.getBuiltinModule('module') as typeof import('node:module');
      const path = runtime.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        return db
          .transaction(() => {
            const workspace = db
              .prepare('SELECT id, repo_uuid FROM workspaces WHERE path = ?')
              .get(root) as { id: number; repo_uuid: string | null } | undefined;
            if (!workspace) throw new Error('Missing mounted project');
            const entityId = `${workspace.repo_uuid || `ws${workspace.id}`}::${notebookId}`;
            db.exec('DROP TRIGGER catalog_entity_name_fts_insert');
            const now = Date.now();
            db.prepare(
              'INSERT INTO pages (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
            ).run(
              entityId,
              title,
              JSON.stringify({
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
              }),
              now,
              now
            );
            db.prepare(
              `INSERT INTO catalog_entities
            (id, type, name, locator, storage_type, status, workspace_id, created_at, updated_at)
            VALUES (?, 'notebook', ?, ?, 'database', 'active', ?, ?, ?)`
            ).run(entityId, title, `entity://page/${entityId}`, workspace.id, now, now);
            return entityId;
          })
          .immediate();
      } finally {
        db.close();
      }
    },
    { title, body, notebookId: randomUUID(), root: workspace.dir }
  );
  const before = await page.evaluate(() =>
    window.electronAPI.db.select('SELECT rowid FROM catalog_entity_name_fts WHERE name MATCH ?', [
      '"Recovered index"',
    ])
  );
  expect(before).toEqual([]);

  const reopened = await relaunchElectron();
  const failures: string[] = [];
  reopened.on('pageerror', (error) => failures.push(error.message));
  reopened.on('console', (message) => {
    if (message.type() === 'error' && /search|fts|sqlite/i.test(message.text()))
      failures.push(message.text());
  });
  await reopened.getByTestId('search-button').click();
  await reopened.getByPlaceholder('Search pages, sequences, primers...').fill('Recovered index');
  const result = reopened.getByRole('button', { name: `Open ${title} (Notebook)`, exact: true });
  await expect(result).toBeEnabled();
  await test.info().attach('repaired-index-search', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
  const after = await reopened.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ id: string; name: string }>>(
        `SELECT e.id, e.name FROM catalog_entities e
       WHERE e.id = ? AND e.rowid IN (
         SELECT rowid FROM catalog_entity_name_fts WHERE name MATCH ?
       )`,
        [id, '"Recovered index"']
      ),
    entityId
  );
  expect(after).toEqual([{ id: entityId, name: title }]);
  await result.click();
  await expect(reopened.getByTestId('notebook-editor-body')).toContainText(body);
  expect(failures).toEqual([]);
  await expect(reopened.getByTestId('canvas-missing-file-tab')).toHaveCount(0);
  await expect(reopened.getByTestId('canvas-error-file-tab')).toHaveCount(0);
  await test.info().attach('repaired-index-state', {
    body: Buffer.from(JSON.stringify({ before, after, failures })),
    contentType: 'application/json',
  });
});

test('notebook @ search finds Registry records and project files, and their links open', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const searchErrors: string[] = [];
  page.on('pageerror', (error) => searchErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /fts|sqlite|catalog.*search/i.test(message.text())) {
      searchErrors.push(message.text());
    }
  });
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20_000 });

  const strain = await page.evaluate(
    async ({ name, note, root }) => {
      const [workspace] = await window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path = ?',
        [root]
      );
      if (!workspace) throw new Error('Missing mounted project');
      return window.electronAPI.lims.registerEntity({
        kind: 'strain',
        name,
        fields: { notes: note },
        workspaceId: workspace.id,
        actor: 'e2e-notebook-at-registry-search',
      });
    },
    { name: STRAIN_NAME, note: STRAIN_NOTE, root: workspace.dir }
  );

  await expect
    .poll(
      () =>
        page.evaluate(
          (path) =>
            window.electronAPI.db.select<Array<{ type: string }>>(
              `SELECT e.type FROM catalog_entity_files f
               JOIN catalog_entities e ON e.id = f.entity_id
               WHERE f.status = 'current' AND f.path LIKE ?`,
              [`%/${path}`]
            ),
          STRUCTURE_REL
        ),
      { timeout: 30_000, message: 'the committed structure was not indexed into the catalog' }
    )
    .toEqual([{ type: 'structure' }]);

  const indexEvidence = await page.evaluate(() =>
    window.electronAPI.db.select<Array<{ rowid: number; name: string }>>(
      'SELECT rowid, name FROM catalog_entity_name_fts WHERE name MATCH ?',
      ['"1BNA"']
    )
  );
  expect(indexEvidence.some((row) => row.name === '1BNA.pdb')).toBe(true);

  await page.getByTestId('search-button').click();
  const sidebarSearch = page.getByPlaceholder('Search pages, sequences, primers...');
  await sidebarSearch.fill('1BNA');
  const sidebarResult = page.getByRole('button', {
    name: 'Open 1BNA.pdb (File)',
    exact: true,
  });
  await expect(sidebarResult).toBeEnabled();
  await test.info().attach('indexed-sidebar-search', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await sidebarResult.click();
  await expect(page.locator('[role="tab"][data-tab-type="structure"]')).toHaveAttribute(
    'data-tab-label',
    '1BNA.pdb',
    { timeout: 15_000 }
  );
  await page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' }).first().click();
  const notebookItem = page
    .locator('[data-testid="file-tree-item"]', { hasText: 'MoClo Golden Gate' })
    .first();
  await notebookItem.waitFor({ timeout: 10_000 });
  await notebookItem.dblclick();
  const editor = page.locator('.ProseMirror').first();
  await editor.waitFor({ timeout: 15_000 });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');

  const menu = page.getByTestId('mention-menu');
  await page.keyboard.type(` @${STRAIN_NOTE}`);
  await expect(editor.locator('.wp-inline-query')).toHaveText(`@${STRAIN_NOTE}`);
  const strainRow = menu.getByTestId('mention-menu-item').filter({ hasText: STRAIN_NAME });
  await expect(strainRow).toContainText(strain.registryId ?? STRAIN_NAME);
  await strainRow.click();
  const strainChip = page.locator(
    `[data-testid="mention-node"][data-entity-type="registry"][data-entity-id="${strain.id}"]`
  );
  await expect(strainChip).toHaveAttribute('data-registry-kind', 'strain');

  await page.keyboard.type(' @1BNA');
  await expect(editor.locator('.wp-inline-query')).toHaveText('@1BNA');
  await expect(menu.getByTestId('mention-menu-item').filter({ hasText: '1BNA.pdb' })).toHaveCount(
    1
  );
  await test.info().attach('indexed-notebook-search', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Enter');
  const structureChip = page.locator('[data-testid="mention-node"][data-entity-type="structure"]');
  await expect(structureChip).toHaveAttribute('data-path', STRUCTURE_REL);

  await structureChip.getByTestId('mention-chip').click();
  await expect(page.locator('[role="tab"][data-tab-type="structure"]')).toHaveAttribute(
    'data-tab-label',
    '1BNA.pdb',
    { timeout: 15_000 }
  );

  await notebookItem.dblclick();
  await strainChip.getByTestId('mention-chip').click();
  await expect(page.getByTestId('lims-registry-preview')).toContainText(STRAIN_NAME, {
    timeout: 15_000,
  });
  expect(searchErrors).toEqual([]);
  await expect(page.getByTestId('canvas-missing-file-tab')).toHaveCount(0);
  await expect(page.getByTestId('canvas-error-file-tab')).toHaveCount(0);
  await test.info().attach('indexed-search-state', {
    body: Buffer.from(JSON.stringify({ indexEvidence, searchErrors, strainId: strain.id })),
    contentType: 'application/json',
  });
  await test.info().attach('indexed-search-opened-results', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

// @electron-lane linux
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Page } from '@playwright/test';

import { expect, test } from './electron-fixtures';

async function createNotebook(page: Page, workspaceRoot: string, name: string) {
  await page.evaluate(
    async ({ root, title }) => {
      const bridge = window.__test as typeof window.__test & {
        createNotebookArtifact: (context: {
          workspaceRoot: string;
          parentPath: string;
          artifactTitle: string;
          artifactFileName: string;
        }) => Promise<void>;
      };
      await bridge.createNotebookArtifact({
        workspaceRoot: root,
        parentPath: root,
        artifactTitle: title,
        artifactFileName: title,
      });
    },
    { root: workspaceRoot, title: name }
  );
  await expect(page.locator(`[role="tab"][data-tab-label="${name}"]`)).toBeVisible({
    timeout: 15000,
  });
}

interface EntityRow {
  id: string;
  type: string;
}

async function notebookEntities(page: Page): Promise<EntityRow[]> {
  return page.evaluate(async () => {
    const api = (
      window as unknown as { electronAPI: { db: { select: (s: string) => Promise<unknown> } } }
    ).electronAPI;
    return (await api.db.select(
      `SELECT id, type FROM catalog_entities WHERE type = 'notebook' ORDER BY id`
    )) as EntityRow[];
  });
}

async function pageIds(page: Page): Promise<string[]> {
  const rows = await page.evaluate(async () => {
    const api = (
      window as unknown as { electronAPI: { db: { select: (s: string) => Promise<unknown> } } }
    ).electronAPI;
    return (await api.db.select(`SELECT id FROM pages ORDER BY id`)) as { id: string }[];
  });
  return rows.map((r) => r.id);
}

async function currentBindingsFor(page: Page, entityId: string): Promise<number> {
  const rows = await page.evaluate(async (id) => {
    const api = (
      window as unknown as {
        electronAPI: { db: { select: (s: string, p: unknown[]) => Promise<unknown> } };
      }
    ).electronAPI;
    return (await api.db.select(
      `SELECT id FROM catalog_entity_files WHERE entity_id = ? AND status = 'current'`,
      [id]
    )) as { id: string }[];
  }, entityId);
  return rows.length;
}

test('a created notebook gets a workspace-scoped id and does NOT duplicate on reconcile', async ({
  page,
  workspace,
}) => {
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20000 });
  const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
  await expect(rootFolder).toBeVisible({ timeout: 15000 });

  await createNotebook(page, workspace.dir, 'Scoped Notebook');

  const pkgRoot = join(workspace.dir, 'Scoped Notebook');
  await expect
    .poll(() => existsSync(join(pkgRoot, '.forge', 'notebook.json')), { timeout: 10000 })
    .toBe(true);

  const entities = await notebookEntities(page);
  expect(entities).toHaveLength(1);
  const scopedId = entities[0].id;
  expect(scopedId, `catalog entity id should be workspace-scoped, got "${scopedId}"`).toContain(
    '::'
  );

  const pages = await pageIds(page);
  expect(pages).toContain(scopedId);
  expect(await currentBindingsFor(page, scopedId)).toBe(1);

  await page.reload();
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20000 });

  await expect.poll(async () => (await notebookEntities(page)).length, { timeout: 15000 }).toBe(1);
  const afterReload = await notebookEntities(page);
  expect(afterReload[0].id).toBe(scopedId);

  expect(await pageIds(page)).toContain(scopedId);
  expect(await currentBindingsFor(page, scopedId)).toBe(1);
  expect(existsSync(join(workspace.dir, 'Scoped Notebook 2'))).toBe(false);
});

test('reopening a notebook via the file tree keeps pages.id === catalog_entities.id', async ({
  page,
  workspace,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /notebook|openDocument|openWorkspaceDocument|workspace.artifact/i.test(message.text())
    )
      failures.push(message.text());
  });
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20000 });
  const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
  await expect(rootFolder).toBeVisible({ timeout: 15000 });

  const notebookName = 'Results.pdf';
  await createNotebook(page, workspace.dir, notebookName);

  const pkgRoot = join(workspace.dir, notebookName);
  await expect
    .poll(() => existsSync(join(pkgRoot, '.forge', 'notebook.json')), { timeout: 10000 })
    .toBe(true);

  const entities = await notebookEntities(page);
  expect(entities).toHaveLength(1);
  const scopedId = entities[0].id;
  expect(scopedId).toContain('::');
  expect(await pageIds(page)).toEqual([scopedId]);

  const content = 'Document opening preserves this notebook content.';
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.fill(content);
  await expect
    .poll(() => readFileSync(join(pkgRoot, `${notebookName}.md`), 'utf8'))
    .toContain(content);

  const tab = page.locator(`[role="tab"][data-tab-label="${notebookName}"]`);
  await tab.locator('button[aria-label*="Close"]').click();
  await expect(tab).toHaveCount(0);
  const notebookItem = page.locator(`[data-testid="file-tree-item"][title="${pkgRoot}"]`);
  await notebookItem.waitFor({ timeout: 10000 });
  await notebookItem.dblclick();
  await expect(tab).toBeVisible({ timeout: 15000 });
  await expect(tab).toHaveAttribute('data-tab-type', 'page');

  await expect(editor).toContainText(content);
  await expect(tab).toHaveCount(1);
  await notebookItem.dblclick();
  await expect(tab).toHaveCount(1);
  await expect(editor).toContainText(content);

  await expect.poll(async () => (await notebookEntities(page)).length, { timeout: 10000 }).toBe(1);
  const after = await notebookEntities(page);
  expect(after[0].id).toBe(scopedId);
  const pages = await pageIds(page);
  expect(pages).toEqual([scopedId]);
  expect(pages.every((id) => id.includes('::'))).toBe(true);
  expect(failures).toEqual([]);
});

test('creating a notebook registers one LIMS notebook entity with the catalog id', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20000 });
  const rootFolder = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
  await expect(rootFolder).toBeVisible({ timeout: 15000 });

  await createNotebook(page, workspace.dir, 'LIMS Notebook');

  const entities = await notebookEntities(page);
  expect(entities).toHaveLength(1);
  const scopedId = entities[0].id;
  expect(scopedId).toContain('::');

  const limsRows = await page.evaluate(
    (id) => window.electronAPI.lims.queryEntities({ id, includeArchived: true, limit: 1 }),
    scopedId
  );
  expect(limsRows).toHaveLength(1);
  expect(limsRows[0]).toMatchObject({
    id: scopedId,
    kind: 'notebook',
    name: 'LIMS Notebook',
  });
  expect(limsRows[0].registryId).toMatch(/^nb\d+$/);

  const summaries = await page.evaluate(() =>
    window.electronAPI.lims.queryRegistrySummaries({ kinds: ['notebook'], limit: 20 })
  );
  const summary = summaries.summaries.find((row: { id: string }) => row.id === scopedId);
  expect(summary).toBeDefined();
  expect(summary).toMatchObject({
    id: scopedId,
    kind: 'notebook',
    representation: { kind: 'notebook', canOpen: true },
  });

  await page.reload();
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20000 });
  await expect
    .poll(
      async () => {
        const after = await page.evaluate(() =>
          window.electronAPI.lims.queryEntities({
            kind: 'notebook',
            includeArchived: true,
            limit: 20,
          })
        );
        return after.length;
      },
      { timeout: 15000 }
    )
    .toBe(1);
});

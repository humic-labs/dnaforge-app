// @electron-lane linux
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';

type Event = { event?: string; properties?: Record<string, unknown> };
type Collector = {
  url: string;
  cursor(): number;
  eventsSince(after?: number): Event[];
  waitForAcceptedEvent(
    predicate: (event: Event) => boolean,
    options?: { after?: number }
  ): Promise<Event>;
  waitForTrafficQuiet(): Promise<number>;
  findLeaks(values: string[], options?: { ignoreReplay?: boolean }): unknown[];
  close(): Promise<void>;
};
type Bridge = {
  setAnalyticsConsent(value: boolean): Promise<void>;
  setWorkspaceFoldersForTest(roots: string[]): Promise<void>;
  getCanvasState(): {
    panels: Array<{
      activeTabId: string;
      tabs: Array<{ id: string; type: string; entityId: string }>;
    }>;
  };
};
let collector: Collector;
let previous: { POSTHOG_HOST?: string; POSTHOG_API_KEY?: string };
const key = ['phc', 'e2e3354', 'search', 'fixture'].join('_');
test.beforeAll(async () => {
  const importEsm = new Function('specifier', 'return import(specifier)') as (
    specifier: string
  ) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
      ledgerPath?: string;
    }): Promise<Collector>;
  }>;
  const { startPostHogTestCollector } = await importEsm(
    pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const ledgerPath = `/tmp/e2e3354-loopback-${Date.now()}.jsonl`;
  console.log('[search collector ledger]', ledgerPath);
  collector = await startPostHogTestCollector({
    apiKey: key,
    allowedOrigin: 'file://',
    ledgerPath,
  });
  previous = {
    POSTHOG_HOST: process.env.POSTHOG_HOST,
    POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
  };
  process.env.POSTHOG_HOST = collector.url;
  process.env.POSTHOG_API_KEY = key;
});
test.afterAll(async () => {
  for (const name of ['POSTHOG_HOST', 'POSTHOG_API_KEY'] as const) {
    if (previous?.[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
  await collector?.close();
});

function queryResult(after: number) {
  return collector.waitForAcceptedEvent(
    (e) =>
      e.event === 'workflow_action_observed' &&
      e.properties?.workflow === 'search' &&
      e.properties?.workflow_action === 'search' &&
      e.properties?.action_phase === 'result' &&
      e.properties?.search_activity_role !== 'superseded',
    { after }
  );
}
function openResult(after: number) {
  return collector.waitForAcceptedEvent(
    (e) =>
      e.event === 'workflow_action_observed' &&
      e.properties?.workflow === 'search' &&
      e.properties?.workflow_action === 'open' &&
      e.properties?.action_phase === 'result',
    { after }
  );
}

test('same-name results retain owning root, exact presented tab, one episode and reusable identity', async ({
  page,
  workspace,
}) => {
  const second = createTestWorkspace({ name: 'E2E3354_PRIVATE_SECOND_ROOT' });
  const title = 'E2E3354_PRIVATE_SHARED_PAGE';
  const bodies = ['E2E3354_PRIVATE_FIRST_BODY', 'E2E3354_PRIVATE_SECOND_BODY'];
  const bridge = () =>
    page.evaluate(() => (window as unknown as { __test: Bridge }).__test.getCanvasState());
  try {
    await page.evaluate(
      async (roots) => {
        const api = (window as unknown as { __test: Bridge }).__test;
        await api.setAnalyticsConsent(true);
        await api.setWorkspaceFoldersForTest(roots);
      },
      [workspace.dir, second.dir]
    );
    await expect
      .poll(
        () =>
          page.evaluate(
            async (roots) => {
              const rows = await window.electronAPI.db.select<Array<{ count: number }>>(
                'SELECT COUNT(*) AS count FROM workspaces WHERE path IN (?, ?)',
                roots
              );
              return rows[0]?.count;
            },
            [workspace.dir, second.dir]
          ),
        { timeout: 30_000 }
      )
      .toBe(2);
    const [firstId, secondId] = await page.evaluate(
      async ({ roots, title, bodies }) => {
        const ids: string[] = [];
        for (let index = 0; index < roots.length; index++) {
          const created = await window.electronAPI.notebook.create({
            title,
            workspaceRoot: roots[index],
            requestId: crypto.randomUUID(),
          });
          if (created.status !== 'created') throw new Error(created.message);
          const changed = await window.electronAPI.notebook.execute({
            documentId: created.snapshot.documentId,
            expectedRevision: created.snapshot.revision,
            requestId: crypto.randomUUID(),
            operation: {
              kind: 'splice-blocks',
              index: 0,
              deleteCount: created.snapshot.blockCount,
              blocks: [{ type: 'paragraph', content: [{ type: 'text', text: bodies[index] }] }],
            },
          });
          await window.electronAPI.notebook.execute({
            documentId: changed.documentId,
            expectedRevision: changed.revision,
            requestId: crypto.randomUUID(),
            operation: { kind: 'save' },
          });
          ids.push(changed.pageId);
        }
        return ids;
      },
      { roots: [workspace.dir, second.dir], title, bodies }
    );
    await page.getByTestId('search-button').click();
    const input = page.getByPlaceholder('Search pages, sequences, primers...');
    let cursor = collector.cursor();
    await input.fill('E2E3354_PRIVATE');
    const firstQuery = await queryResult(cursor);
    expect(firstQuery.properties).toMatchObject({
      result_count: 2,
      search_activity_role: 'first_result',
      search_query_revision: expect.any(Number),
    });
    cursor = collector.cursor();
    await input.fill(title);
    const secondQuery = await queryResult(cursor);
    expect(secondQuery.properties).toMatchObject({
      result_count: 2,
      search_activity_role: 'continuation',
      search_query_revision: expect.any(Number),
      search_episode_id: firstQuery.properties?.search_episode_id,
    });
    expect(secondQuery.properties?.action_id).not.toBe(firstQuery.properties?.action_id);
    expect(secondQuery.properties?.search_query_revision).toBeGreaterThan(
      firstQuery.properties?.search_query_revision as number
    );
    const choices = page.getByRole('button', { name: `Open ${title} (Notebook)`, exact: true });
    await expect(choices).toHaveCount(2);
    const selected = choices.filter({ hasText: basename(second.dir) });
    await expect(selected).toHaveCount(1);
    cursor = collector.cursor();
    await selected.click();
    await expect(page.getByTestId('notebook-editor-body')).toContainText(bodies[1]);
    await expect(page.getByTestId('notebook-editor-body')).not.toContainText(bodies[0]);
    const firstOpen = await openResult(cursor);
    expect(firstOpen.properties).toMatchObject({
      workflow_status: 'ready',
      outcome_kind: 'catalog_presented',
      search_episode_id: firstQuery.properties?.search_episode_id,
    });
    const state = await bridge();
    const tabs = state.panels.flatMap((panel) => panel.tabs).filter((tab) => tab.type === 'page');
    expect(tabs.filter((tab) => tab.entityId === firstId)).toHaveLength(0);
    const exact = tabs.filter((tab) => tab.entityId === secondId);
    expect(exact).toHaveLength(1);
    await page.getByTestId('search-button').click();
    await input.fill(title);
    await expect(choices).toHaveCount(2);
    cursor = collector.cursor();
    await choices.filter({ hasText: basename(second.dir) }).click();
    await openResult(cursor);
    const reused = (await bridge()).panels
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.entityId === secondId);
    expect(reused.map((tab) => tab.id)).toEqual(exact.map((tab) => tab.id));
    await page.getByTestId('search-button').click();
    await input.fill('E2E3354_PRIVATE_UNKNOWN');
    await expect(page.getByText('No results found for "E2E3354_PRIVATE_UNKNOWN"')).toBeVisible();
    await collector.waitForTrafficQuiet();
    cursor = collector.cursor();
    await input.fill('   ');
    await input.press('Enter');
    await expect(page.getByText('Start typing to search')).toBeVisible();
    await expect(choices).toHaveCount(0);
    await collector.waitForTrafficQuiet();
    expect(
      collector.eventsSince(cursor).filter((e) => e.properties?.workflow === 'search')
    ).toEqual([]);
    const privatePaths: Array<{ event: string | undefined; path: string }> = [];
    for (const event of collector.eventsSince()) {
      const visit = (value: unknown, path: string) => {
        if (typeof value === 'string' && value.includes(title))
          privatePaths.push({ event: event.event, path });
        else if (value && typeof value === 'object')
          for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`);
      };
      visit(event.properties, 'properties');
    }
    console.log('[search private property paths]', JSON.stringify(privatePaths));
    expect(
      collector.findLeaks([title, ...bodies, workspace.dir, second.dir, firstId, secondId], {
        ignoreReplay: true,
      })
    ).toEqual([]);
  } finally {
    await page.evaluate(
      async (root) =>
        (window as unknown as { __test: Bridge }).__test.setWorkspaceFoldersForTest([root]),
      workspace.dir
    );
    second.cleanup();
  }
});

test('a registered text report opens through its real document owner without changing bytes', async ({
  page,
  workspace,
}) => {
  const filePath = join(workspace.dir, 'E2E3354_PRIVATE_TEXT.txt');
  const body = 'E2E3354_PRIVATE_TEXT_BODY';
  writeFileSync(filePath, body + '\n');
  await page.evaluate(async (root) => {
    await (window as unknown as { __test: Bridge }).__test.setAnalyticsConsent(true);
    window.dispatchEvent(
      new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
    );
  }, workspace.dir);
  await page.evaluate(
    async ({ root, filePath }) => {
      const db = window.electronAPI.db;
      const entity = await db.registerCatalogEntity({
        type: 'report',
        name: 'E2E3354_PRIVATE_TEXT report',
        locator: `file://${filePath}`,
        storageType: 'file',
        workspaceRoot: root,
      });
      await db.bindCatalogEntityFile({
        entityId: entity.id,
        path: filePath,
        fileKind: 'text',
        workspaceRoot: root,
      });
    },
    { root: workspace.dir, filePath }
  );
  const original = readFileSync(filePath, 'utf8');
  await page.getByTestId('search-button').click();
  await page.getByPlaceholder('Search pages, sequences, primers...').fill('E2E3354_PRIVATE_TEXT');
  const selected = page.getByRole('button', { name: /^Open E2E3354_PRIVATE_TEXT/ });
  await expect(selected).toHaveCount(1);
  const cursor = collector.cursor();
  await selected.click();
  await expect(page.getByText(body, { exact: true })).toBeVisible();
  const receipt = await openResult(cursor);
  expect(receipt.properties).toMatchObject({
    workflow_status: 'needs_action',
    outcome_kind: 'catalog_presented',
  });
  const state = await page.evaluate(() =>
    (window as unknown as { __test: Bridge }).__test.getCanvasState()
  );
  expect(
    state.panels.flatMap((panel) => panel.tabs).filter((tab) => tab.entityId === filePath)
  ).toHaveLength(1);
  expect(readFileSync(filePath, 'utf8')).toBe(original);
});

test('a real strain search presents its exact native record and reuses its tab identity', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);
  await page.evaluate(async () =>
    (window as unknown as { __test: Bridge }).__test.setAnalyticsConsent(false)
  );
  const name = 'E2E3354_PRIVATE_STRAIN';
  const genotype = 'E2E3354_PRIVATE_GENOTYPE';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Strains' }).click();
  await page
    .getByRole('menu', { name: 'Strains actions' })
    .getByRole('menuitem', { name: 'Create' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Create strain' });
  await dialog.getByRole('button', { name: basename(workspace.dir) }).click();
  await dialog.getByTestId('strain-name-input').fill(name);
  await dialog.getByTestId('strain-field-genotypeCanonical').fill(genotype);
  await dialog.getByRole('button', { name: 'Create strain' }).click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  const preview = page.getByTestId('lims-registry-preview');
  await expect(preview).toContainText(genotype);
  const artifactName = readdirSync(workspace.dir).find((file) => file.endsWith('.entity.json'));
  expect(artifactName).toBeTruthy();
  const artifactPath = join(workspace.dir, artifactName!);
  const bytes = readFileSync(artifactPath, 'utf8');
  const artifact = JSON.parse(bytes) as { id: string };
  const workspaceId = await page.evaluate(async (root) => {
    const [owner] = await window.electronAPI.db.select<Array<{ id: number }>>(
      'SELECT id FROM workspaces WHERE path=?',
      [root]
    );
    return owner?.id;
  }, workspace.dir);
  expect(workspaceId).toBeGreaterThan(0);
  const snapshot = async (stage: string) => {
    const value = await page.evaluate(
      async ({ name, id, path, root }) => {
        const db = window.electronAPI.db;
        const catalog = await db.select<
          Array<{
            id: string;
            type: string;
            storage_type: string;
            locator: string;
            workspace_id: number;
          }>
        >(
          'SELECT id,type,storage_type,locator,workspace_id FROM catalog_entities WHERE name LIKE ? OR id=?',
          [name + '%', id]
        );
        const bindings = await db.select<
          Array<{ file_kind: string; status: string; workspace_id: number }>
        >('SELECT file_kind,status,workspace_id FROM catalog_entity_files WHERE path=?', [path]);
        const roots = await db.select<Array<{ id: number }>>(
          'SELECT id FROM workspaces WHERE path=?',
          [root]
        );
        const entities = await window.electronAPI.lims.queryEntities({ id });
        return {
          catalog: catalog.map((row) => ({
            type: row.type,
            storageType: row.storage_type,
            idMatchesArtifact: row.id === id,
            locatorMatchesId: row.locator === `entity://lims/${row.id}`,
            correctRoot: row.workspace_id === roots[0]?.id,
          })),
          bindings,
          limsCount: entities.length,
        };
      },
      { name, id: artifact.id, path: artifactPath, root: workspace.dir }
    );
    console.log('[strain catalog diagnostic]', stage, JSON.stringify(value));
  };
  await snapshot('after-creation');

  await page.getByTestId('files-button').click();
  await expect(preview).not.toBeVisible();
  await page.evaluate(async () =>
    (window as unknown as { __test: Bridge }).__test.setAnalyticsConsent(true)
  );
  const before = await page.evaluate(() =>
    (window as unknown as { __test: Bridge }).__test.getCanvasState()
  );
  await page.getByTestId('search-button').click();
  await page.getByPlaceholder('Search pages, sequences, primers...').fill(name);
  const selected = page.getByRole('button', { name: /^Open E2E3354_PRIVATE_STRAIN/ });
  try {
    await expect(selected).toHaveCount(1);
  } catch (error) {
    await snapshot('failed-search');
    throw error;
  }
  const cursor = collector.cursor();
  await selected.click();
  const record = page.getByTestId('entity-record-tab');
  await expect(record).toBeVisible();
  await expect(record).toHaveAttribute('data-entity-id', artifact.id);
  await expect(record).toHaveAttribute('data-workspace-id', String(workspaceId));
  await expect(record).toContainText(name);
  await expect(record).toContainText(genotype);
  const receipt = await openResult(cursor);
  expect(receipt.properties).toMatchObject({
    workflow_status: 'needs_action',
    outcome_kind: 'catalog_presented',
  });
  const after = await page.evaluate(() =>
    (window as unknown as { __test: Bridge }).__test.getCanvasState()
  );
  const recordTabs = after.panels
    .flatMap((panel) => panel.tabs)
    .filter((tab) => tab.type === 'record' && tab.entityId === artifact.id);
  expect(recordTabs).toHaveLength(1);
  expect(
    after.panels
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.entityId !== artifact.id)
      .map((tab) => tab.id)
      .sort()
  ).toEqual(
    before.panels
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.entityId !== artifact.id)
      .map((tab) => tab.id)
      .sort()
  );
  await expect(page.getByPlaceholder('Search pages, sequences, primers...')).toBeVisible();
  await expect(selected).toHaveCount(1);
  const reuseCursor = collector.cursor();
  await selected.click();
  await expect(record).toBeVisible();
  await expect(record).toHaveAttribute('data-entity-id', artifact.id);
  await expect(record).toContainText(genotype);
  const reuseReceipt = await openResult(reuseCursor);
  expect(reuseReceipt.properties).toMatchObject({
    workflow_status: 'needs_action',
    outcome_kind: 'catalog_presented',
  });
  const reused = await page.evaluate(() =>
    (window as unknown as { __test: Bridge }).__test.getCanvasState()
  );
  expect(
    reused.panels
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.type === 'record' && tab.entityId === artifact.id)
      .map((tab) => tab.id)
  ).toEqual(recordTabs.map((tab) => tab.id));
  expect(readFileSync(artifactPath, 'utf8')).toBe(bytes);
});

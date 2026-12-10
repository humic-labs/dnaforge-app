// @electron-lane linux
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import {
  NATIVE_WORKSPACE_MANIFEST_PATH,
  NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
  serializeNativeWorkspaceManifest,
} from '../../apps/desktop/src/shared/native-workspace-manifest';
import {
  scopedProjectionId,
  workspaceScopeKey,
} from '../../apps/desktop/src/shared/workspace-scoped-identity';

const sources = [
  { name: 'Loose.faa', sequence: 'MKTW', rawId: null, type: 'protein' },
  { name: 'Manifest.faa', sequence: 'MWTR', rawId: 'manifest-faa-protein', type: 'protein' },
  { name: 'Ambiguous.fasta', sequence: 'MKQL', rawId: 'manifest-fasta-protein', type: 'protein' },
  { name: 'DNA.faa', sequence: 'ACGTACGT', rawId: 'manifest-faa-dna', type: 'sequence' },
  { name: 'protein.fna', sequence: 'PEPT', rawId: 'manifest-fna-protein', type: 'protein' },
] as const;
const fasta = (source: (typeof sources)[number]) => `>${source.name}\n${source.sequence}\n`;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

type NativeRuntime = {
  __test?: {
    waitForWorkspaceReconcileIdle(root: string): Promise<void>;
    getCanvasStore(): {
      focusedPanelId: string | null;
      panels: Record<
        string,
        { activeTabId: string | null; tabs: Array<{ id: string; type: string; entityId: string }> }
      >;
    };
    getSequenceStore(): { getSequence(id: string): { sequence: string } | undefined };
  };
  electronAPI: { db: { select<T>(sql: string, params: unknown[]): Promise<T> } };
};
type Projection = {
  id: string;
  type: string;
  name: string;
  path: string;
  object_uuid: string;
  file_kind: string;
  status: string;
};
const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'e2e3661-protein-discovery', empty: true });
    try {
      for (const source of sources) writeFileSync(join(workspace.dir, source.name), fasta(source));
      const manifestPath = join(workspace.dir, NATIVE_WORKSPACE_MANIFEST_PATH);
      mkdirSync(dirname(manifestPath), { recursive: true });
      writeFileSync(
        manifestPath,
        serializeNativeWorkspaceManifest({
          schema: NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
          entities: sources.flatMap((source) =>
            source.rawId
              ? [
                  {
                    id: source.rawId,
                    type: source.type,
                    name: source.name,
                    placement: {
                      kind: 'file' as const,
                      relativePath: source.name,
                      fileKind: 'fasta',
                    },
                  },
                ]
              : []
          ),
          links: [],
        }),
        { flag: 'wx' }
      );
      workspace.git('add .');
      workspace.git('commit -m "Seed native FASTA discovery sources"');
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]');
    await use(page);
  },
});
test.use({ startupMode: 'empty-e2e' });

async function selectRows<T>(page: Page, sql: string, params: unknown[] = []): Promise<T[]> {
  return page.evaluate(
    ({ query, values }) =>
      (window as unknown as NativeRuntime).electronAPI.db.select<T[]>(query, values),
    { query: sql, values: params }
  );
}
async function projections(page: Page, root: string): Promise<Projection[]> {
  return selectRows<Projection>(
    page,
    `SELECT e.id,e.type,e.name,f.path,f.object_uuid,f.file_kind,f.status
       FROM catalog_entities e JOIN catalog_entity_files f ON f.entity_id=e.id
       JOIN workspaces w ON w.id=e.workspace_id
      WHERE w.path=? AND f.file_kind='fasta' ORDER BY f.path`,
    [root]
  );
}
async function openNativeSource(
  page: Page,
  root: string,
  source: (typeof sources)[number],
  identity: Projection
) {
  const sourcePath = join(root, source.name);
  const exact = page.locator(
    `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(sourcePath)}]`
  );
  await expect(exact).toBeVisible();
  await exact.dblclick();
  const expectedEntityId = source.type === 'protein' ? sourcePath : identity.id;
  await expect
    .poll(() =>
      page.evaluate(() => {
        const canvas = (window as unknown as NativeRuntime).__test?.getCanvasStore();
        const panel = canvas?.focusedPanelId ? canvas.panels[canvas.focusedPanelId] : null;
        const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
        return active ? { type: active.type, entityId: active.entityId } : null;
      })
    )
    .toEqual({ type: source.type, entityId: expectedEntityId });
  if (source.type === 'protein') {
    const viewer = page.locator('[data-testid="protein-sequence-tab"]:visible');
    await expect(viewer).toHaveCount(1);
    const residues = viewer.getByTestId('protein-residue-track').locator('[data-position]');
    await expect
      .poll(async () => (await residues.allTextContents()).join(''))
      .toBe(source.sequence);
    await expect(residues).toHaveCount(source.sequence.length);
    expect((await residues.allTextContents()).join('')).toBe(source.sequence);
    await expect(page.getByTestId('protein-tab-error')).toHaveCount(0);
    return;
  }
  await expect(page.locator('[data-testid="sequence-loaded"]:visible')).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const sequence = (window as unknown as NativeRuntime).__test
          ?.getSequenceStore()
          .getSequence(id)?.sequence;
        return sequence ? { id, sequence, length: sequence.length } : null;
      }, identity.id)
    )
    .toEqual({ id: identity.id, sequence: source.sequence, length: source.sequence.length });
  await expect
    .poll(() =>
      selectRows<{ document_id: string; length: number; path: string }>(
        page,
        'SELECT s.document_id,s.length,f.path FROM sequences s JOIN indexed_files f ON f.id=s.file_id WHERE s.document_id=?',
        [identity.id]
      )
    )
    .toEqual([{ document_id: identity.id, length: source.sequence.length, path: sourcePath }]);
}

async function mountNativeWorkspace(page: Page, root: string) {
  await mountRendererWorkspace(page, root);
  await page.evaluate(
    (path) => (window as unknown as NativeRuntime).__test!.waitForWorkspaceReconcileIdle(path),
    root
  );
}

test('protein discovery preserves loose and manifest identities across reopening the native workspace', async ({
  page,
  workspace,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    const value = message.text();
    if (
      message.type() === 'error' ||
      /Failed to reconcile workspace|Native workspace catalog reconstruction failed|Catalog identity belongs to a different entity kind/u.test(
        value
      )
    )
      failures.push(value);
  });
  const sourceRoot = realpathSync(workspace.dir);
  await mountNativeWorkspace(page, sourceRoot);
  const workspaces = await selectRows<{ id: number; repo_uuid: string | null; path: string }>(
    page,
    'SELECT id,repo_uuid,path FROM workspaces WHERE path=? AND archived_at IS NULL AND trashed_at IS NULL',
    [sourceRoot]
  );
  expect(workspaces).toHaveLength(1);
  const owner = workspaces[0];
  const root = realpathSync(owner.path);
  expect(owner.path).toBe(root);
  const before = await projections(page, root);
  expect(before).toHaveLength(sources.length);
  for (const source of sources) {
    const row = before.find((entry) => entry.path === join(root, source.name));
    expect(row).toMatchObject({ type: source.type, file_kind: 'fasta', status: 'current' });
    expect(row!.object_uuid).toMatch(/^[0-9a-f-]{36}$/u);
    if (source.rawId)
      expect(row!.id).toBe(
        scopedProjectionId(workspaceScopeKey(owner.repo_uuid, owner.id), source.rawId)
      );
    expect(readFileSync(join(root, source.name), 'utf8')).toBe(fasta(source));
    await openNativeSource(page, root, source, row!);
  }
  const manifestBefore = readFileSync(join(root, '.forge/catalog.json'));
  const sourceHashes = sources.map((source) => digest(readFileSync(join(root, source.name))));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="files-button"]');
  await mountNativeWorkspace(page, root);
  await expect.poll(() => projections(page, root)).toEqual(before);
  for (const source of sources)
    await openNativeSource(
      page,
      root,
      source,
      before.find((row) => row.path === join(root, source.name))!
    );
  expect(sources.map((source) => digest(readFileSync(join(root, source.name))))).toEqual(
    sourceHashes
  );
  expect(await projections(page, root)).toEqual(before);
  expect(readFileSync(join(root, '.forge/catalog.json'))).toEqual(manifestBefore);
  expect(failures).toEqual([]);
});

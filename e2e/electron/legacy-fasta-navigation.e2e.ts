// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test as base } from './electron-fixtures';
import { buildMigrationDestinationLinkIndexWriterPayload } from '../../apps/desktop/src/shared/benchling-migration-destination-index';
import type { LegacyMigrationFastaRead } from '../../apps/desktop/src/shared/legacy-migration-read';
import { NATIVE_WORKSPACE_MANIFEST_PATH } from '../../apps/desktop/src/shared/native-workspace-manifest';
import { readLimsWorkspaceRetentionSnapshot } from './helpers/lims-audit-oracle';

const sources = [
  {
    name: 'protein.fna',
    bases: 'MKTW',
    readView: 'protein',
    id: 'historical-protein',
    alias: 'legacy-source-protein',
    title: 'Historical protein read',
  },
  {
    name: 'sequence.faa',
    bases: 'ACGTACGT',
    readView: 'sequence',
    id: 'historical-sequence',
    alias: 'legacy-source-sequence',
    title: 'Historical DNA read',
  },
] as const;
const sourceText = (source: (typeof sources)[number]) => `>${source.title}\n${source.bases}\n`;
const index = buildMigrationDestinationLinkIndexWriterPayload(
  sources.map((source) => ({
    destinationObjectId: source.id,
    sourceStableIds: [source.alias],
    title: source.title,
    locator: { kind: 'workspace_path', relativePath: source.name, tabType: source.readView },
  }))
);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Projection = { id: string; type: string; path: string; object_uuid: string; status: string };
type NativeRuntime = {
  __test?: {
    getCanvasStore(): {
      focusedPanelId: string | null;
      panels: Record<
        string,
        {
          activeTabId: string | null;
          tabs: Array<{
            id: string;
            type: string;
            entityId: string;
            readOnly?: boolean;
            isDirty?: boolean;
            sequenceDocument?: unknown;
            artifactDocument?: unknown;
            legacyMigrationRead?: LegacyMigrationFastaRead;
          }>;
        }
      >;
    };
  };
  __workspaceStore?: { getState(): { selectedPath: string | null } };
  electronAPI: { db: { select<T>(sql: string, params: unknown[]): Promise<T> } };
};
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    unlinkSync(workspace.gbFile);
    for (const source of sources) {
      writeFileSync(join(workspace.dir, source.name), sourceText(source));
    }
    const indexPath = join(workspace.dir, index.relativePath);
    mkdirSync(dirname(indexPath), { recursive: true });
    writeFileSync(indexPath, index.text);
    workspace.git('add -A');
    workspace.git('commit -m "Stage historical FASTA references"');
    await use(workspace);
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]');
    await use(page);
  },
});
async function selectRows<T>(page: Page, sql: string, params: unknown[] = []): Promise<T[]> {
  return page.evaluate(
    ({ query, values }) =>
      (window as unknown as NativeRuntime).electronAPI.db.select<T[]>(query, values),
    { query: sql, values: params }
  );
}
async function projections(page: Page, root: string) {
  return selectRows<Projection>(
    page,
    `SELECT e.id,e.type,f.path,f.object_uuid,f.status FROM catalog_entities e JOIN catalog_entity_files f ON f.entity_id=e.id JOIN workspaces w ON w.id=e.workspace_id WHERE w.path=? AND f.file_kind='fasta' ORDER BY f.path`,
    [root]
  );
}
async function scientificRows(
  page: Page,
  app: ElectronApplication,
  root: string,
  workspaceId: number
) {
  const paths = sources.map((source) => join(root, source.name));
  const [indexed, sequences, registry, declarations] = await Promise.all([
    selectRows<{ count: number }>(
      page,
      'SELECT COUNT(*) AS count FROM indexed_files WHERE path IN (?,?)',
      paths
    ),
    selectRows<{ count: number }>(
      page,
      'SELECT COUNT(*) AS count FROM sequences WHERE document_id IN (SELECT entity_id FROM catalog_entity_files WHERE path IN (?,?))',
      paths
    ),
    readLimsWorkspaceRetentionSnapshot(app, workspaceId),
    selectRows<{ count: number }>(
      page,
      "SELECT COUNT(*) AS count FROM catalog_entity_events WHERE event_type='native.fasta-kind-declaration.v1' AND entity_id IN (SELECT entity_id FROM catalog_entity_files WHERE path IN (?,?))",
      paths
    ),
  ]);
  return {
    indexed: indexed[0].count,
    sequences: sequences[0].count,
    registry: registry.entities.length,
    declarations: declarations[0].count,
  };
}
async function readHistoricalSource(page: Page, root: string, source: (typeof sources)[number]) {
  const path = join(root, source.name);
  await page.evaluate(
    ({ targetId, workspaceRoot }) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:open-entity', {
          detail: { entityType: 'native-catalog', entityId: targetId, owningRoot: workspaceRoot },
        })
      );
    },
    { targetId: source.alias, workspaceRoot: root }
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const canvas = (window as unknown as NativeRuntime).__test?.getCanvasStore();
        const panel = canvas?.focusedPanelId ? canvas.panels[canvas.focusedPanelId] : null;
        const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
        return active
          ? {
              type: active.type,
              entityId: active.entityId,
              readOnly: active.readOnly,
              dirty: active.isDirty === true,
              sequenceDocument: active.sequenceDocument ?? null,
              artifactDocument: active.artifactDocument ?? null,
              legacy: active.legacyMigrationRead,
            }
          : null;
      })
    )
    .toEqual({
      type: 'file',
      entityId: source.id,
      readOnly: true,
      dirty: false,
      sequenceDocument: null,
      artifactDocument: null,
      legacy: {
        source: 'migration-index',
        workspaceRoot: root,
        targetId: source.alias,
        destinationId: source.id,
        path,
        readView: source.readView,
        title: source.title,
        readOnly: true,
      },
    });
  const reader = page.locator('[data-testid="legacy-migration-fasta-read"]:visible');
  await expect(reader).toHaveCount(1);
  await expect(reader).toHaveAttribute('data-read-view', source.readView);
  await expect(reader).toContainText('Read-only');
  if (source.readView === 'protein') {
    const residues = reader.getByTestId('protein-residue-track').locator('[data-position]');
    await expect.poll(async () => (await residues.allTextContents()).join('')).toBe(source.bases);
    await expect(residues).toHaveCount(source.bases.length);
  } else {
    await expect(reader.getByTestId('legacy-migration-fasta-bases')).toHaveText(source.bases);
    await expect(reader.getByTestId('readonly-plasmid-viewer')).toBeVisible();
  }
  await expect(reader.getByRole('button', { name: 'Copy sequence' })).toBeEnabled();
  await expect(page.locator('[data-testid="sequence-loaded"]:visible')).toHaveCount(0);
  await expect(reader.getByTestId('protein-edit-sequence')).toHaveCount(0);
  await expect(reader.getByTestId('protein-menu-ask-ai')).toHaveCount(0);
  await expect(page.getByTestId('legacy-migration-fasta-unresolved')).toHaveCount(0);
  const tab = page.getByRole('tab', { name: source.title }).last();
  await tab.click({ button: 'right' });
  await page
    .getByTestId('tab-context-menu')
    .getByRole('menuitem', { name: 'Show in Project' })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as NativeRuntime).__workspaceStore?.getState().selectedPath ?? null
      )
    )
    .toBe(path);
  for (const entry of sources) {
    const entryPath = join(root, entry.name);
    const row = page
      .getByRole('treeitem', { selected: entryPath === path })
      .and(page.locator(`[data-entry-path=${JSON.stringify(entryPath)}]`));
    await expect(row).toBeVisible();
  }
}

test('legacy FASTA reference navigation preserves readonly protein.fna and sequence.faa views across reload', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    const value = message.text();
    if (
      message.type() === 'error' ||
      /Failed to reconcile workspace|Native workspace catalog reconstruction failed|Failed to reveal document/u.test(
        value
      )
    )
      failures.push(value);
  });
  const root = realpathSync(workspace.dir);
  const loadOwners = () =>
    selectRows<{ id: number; path: string }>(
      page,
      'SELECT id,path FROM workspaces WHERE path=? AND archived_at IS NULL AND trashed_at IS NULL',
      [root]
    );
  await expect.poll(loadOwners).toHaveLength(1);
  const owners = await loadOwners();
  expect(owners).toHaveLength(1);
  expect(owners[0].path).toBe(root);
  await expect.poll(() => projections(page, root)).toHaveLength(sources.length);
  const before = await projections(page, root);
  const manifestPath = join(root, NATIVE_WORKSPACE_MANIFEST_PATH);
  const manifestPresent = existsSync(manifestPath);
  expect(manifestPresent).toBe(false);
  await testInfo.attach(
    'legacy FASTA source and native projections before navigation',
    jsonAttachment({ owners, projections: before, manifestPresent })
  );
  for (const row of before) {
    expect(row.status).toBe('current');
    expect(row.object_uuid).toMatch(/^[0-9a-f-]{36}$/u);
    expect(sources.map((source) => source.id)).not.toContain(row.id);
  }
  expect(await scientificRows(page, electronApp, root, owners[0].id)).toEqual({
    indexed: 0,
    sequences: 0,
    registry: 0,
    declarations: 0,
  });
  const bytesBefore = sources.map((source) => digest(readFileSync(join(root, source.name))));
  const indexBefore = readFileSync(join(root, index.relativePath));
  expect(indexBefore.toString('utf8')).toBe(index.text);
  for (const source of sources) {
    expect(readFileSync(join(root, source.name), 'utf8')).toBe(sourceText(source));
    await readHistoricalSource(page, root, source);
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="files-button"]');
  await expect.poll(() => projections(page, root)).toEqual(before);
  for (const source of sources) await readHistoricalSource(page, root, source);
  expect(sources.map((source) => digest(readFileSync(join(root, source.name))))).toEqual(
    bytesBefore
  );
  expect(readFileSync(join(root, index.relativePath))).toEqual(indexBefore);
  expect(existsSync(manifestPath)).toBe(false);
  expect(await projections(page, root)).toEqual(before);
  expect(await scientificRows(page, electronApp, root, owners[0].id)).toEqual({
    indexed: 0,
    sequences: 0,
    registry: 0,
    declarations: 0,
  });
  expect(failures).toEqual([]);
});

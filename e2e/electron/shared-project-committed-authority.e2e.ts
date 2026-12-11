// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { readLimsEntityAndHistorySnapshot } from './helpers/lims-audit-oracle';
import { setWorkspaceIdentityFixture } from './helpers/workspace-identity-fixture';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import {
  openLimsRegistry,
  openImportWizard,
  proceedPastDestination,
  applyImport,
} from './lims-shared';
import { parseEntityArtifact } from '../../apps/desktop/src/shared/entity-artifact';

test('native committed project authority refuses same-renderer rollback admission and accepts committed promotion', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  await openLimsRegistry(page);
  await openImportWizard(page, 'strain');
  await page.getByTestId('lims-import-drop-input').setInputFiles({
    name: 'committed-authority.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Genotype\nCommitted authority strain,recA1\n'),
  });
  await proceedPastDestination(page);
  await applyImport(page);
  await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
  const initial = await page.evaluate(async () => {
    const [entity] = await window.electronAPI.lims.queryEntities({
      kind: 'strain',
      nameLike: 'Committed authority strain',
    });
    if (typeof entity.workspaceId !== 'number' || typeof entity.eventSeq !== 'number')
      throw new Error('Imported record has no native project/revision.');
    const [owner] = await window.electronAPI.db.select<
      Array<{ path: string; repo_uuid: string | null }>
    >('SELECT path, repo_uuid FROM workspaces WHERE id=?', [entity.workspaceId]);
    return {
      id: entity.id,
      workspaceId: entity.workspaceId,
      root: owner.path,
      workspaceUuid: owner.repo_uuid,
      fields: entity.fields,
      expectedEventSeq: entity.eventSeq,
    };
  });
  await setWorkspaceIdentityFixture(electronApp, {
    workspaceId: initial.workspaceId,
    workspaceRoot: initial.root,
    workspaceUuid: initial.workspaceUuid ?? randomUUID(),
  });
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceId: initial.workspaceId,
    role: 'viewer',
  });
  const artifact = initial.fields.artifact;
  if (
    !artifact ||
    typeof artifact !== 'object' ||
    Array.isArray(artifact) ||
    !('relativePath' in artifact) ||
    typeof artifact.relativePath !== 'string'
  )
    throw new Error('Imported record has no source locator.');
  const path = join(initial.root, artifact.relativePath);
  const original = readFileSync(path, 'utf8');
  const state = async () => {
    const value = await page.evaluate(
      async ({ id, workspaceId }) => ({
        preview: await window.electronAPI.lims.getRegistryPreview({ entityId: id }),
        outbox: await window.electronAPI.db.select(
          'SELECT * FROM native_catalog_publication_outbox WHERE workspace_id=?',
          [workspaceId]
        ),
        roles: await window.electronAPI.db.select(
          'SELECT access_role FROM workspace_sync_bindings WHERE workspace_id=?',
          [workspaceId]
        ),
      }),
      initial
    );
    const { history } = await readLimsEntityAndHistorySnapshot(electronApp, [initial.id]);
    return { ...value, history };
  };
  const before = await state();
  const refused = await page.evaluate(async ({ id, workspaceId, expectedEventSeq }) => {
    const api = window.electronAPI;
    await api.db.execute('BEGIN');
    try {
      let promotion: { accepted: true } | { refused: string };
      try {
        await api.db.execute(
          "UPDATE workspace_sync_bindings SET access_role='editor' WHERE workspace_id=?",
          [workspaceId]
        );
        promotion = { accepted: true };
      } catch (error) {
        promotion = { refused: String(error) };
      }
      try {
        await api.lims.updateEntity({
          id,
          name: 'Uncommitted replacement',
          expectedEventSeq,
          operationId: crypto.randomUUID(),
        });
        return { promotion, edit: { accepted: true } };
      } catch (error) {
        return { promotion, edit: { refused: String(error) } };
      }
    } finally {
      await api.db.execute('ROLLBACK');
    }
  }, initial);
  expect(refused).toMatchObject({
    promotion: { refused: expect.stringContaining('MAIN_AUTHORITY_REQUIRES_NATIVE_COMMAND') },
    edit: {
      refused: expect.stringMatching(
        /DATABASE_(?:TRANSACTION_OWNED_BY_ANOTHER_RENDERER|UNCOMMITTED_AUTHORITY_READ)/
      ),
    },
  });
  expect(readFileSync(path, 'utf8')).toBe(original);
  expect(await state()).toEqual(before);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceId: initial.workspaceId,
    role: 'editor',
  });
  const promoted = await page.evaluate(async ({ id, expectedEventSeq }) => {
    return window.electronAPI.lims.updateEntity({
      id,
      name: 'Committed promotion edit',
      expectedEventSeq,
      operationId: crypto.randomUUID(),
    });
  }, initial);
  expect(promoted.name).toBe('Committed promotion edit');
  const saved = readFileSync(path, 'utf8');
  expect(parseEntityArtifact(saved)).toMatchObject({
    id: initial.id,
    name: 'Committed promotion edit',
    fields: initial.fields,
  });
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  expect((await state()).preview.entity.name).toBe('Committed promotion edit');
  expect(readFileSync(path, 'utf8')).toBe(saved);
  await info.attach(
    'committed-authority-native',
    jsonAttachment({
      initial,
      before,
      refused,
      promoted,
      after: await state(),
      original,
      saved,
    })
  );
});

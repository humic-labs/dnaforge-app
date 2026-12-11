// @electron-lane linux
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
import { jsonAttachment } from '../helpers/test-attachments';

test('native Registry edits refuse viewers and honor current offline promotion', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  await openLimsRegistry(page);
  await openImportWizard(page, 'strain');
  await page.getByTestId('lims-import-drop-input').setInputFiles({
    name: 'viewer-registry.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Genotype\nViewer authority strain,recA1\n'),
  });
  await proceedPastDestination(page);
  await applyImport(page);
  await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
  const initial = await page.evaluate(async () => {
    const [entity] = await window.electronAPI.lims.queryEntities({
      kind: 'strain',
      nameLike: 'Viewer authority strain',
    });
    const [owner] = await window.electronAPI.db.select<
      Array<{ path: string; repo_uuid: string | null }>
    >('SELECT path, repo_uuid FROM workspaces WHERE id=?', [entity.workspaceId]);
    await window.electronAPI.lims.updateEntity({
      id: entity.id,
      name: 'Editor baseline',
      expectedEventSeq: entity.eventSeq!,
      operationId: crypto.randomUUID(),
    });
    if (typeof entity.workspaceId !== 'number')
      throw new Error('Imported record has no project owner.');
    return {
      id: entity.id,
      workspaceId: entity.workspaceId,
      root: owner.path,
      workspaceUuid: owner.repo_uuid,
      locator: entity.fields.artifact as { relativePath: string },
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
    sharedWithOthers: true,
  });
  const path = join(initial.root, initial.locator.relativePath);
  const state = async () => {
    const value = await page.evaluate(
      async ({ id, workspaceId }) => ({
        entity: (await window.electronAPI.lims.queryEntities({ id, includeArchived: true }))[0],
        outbox: await window.electronAPI.db.select(
          'SELECT * FROM native_catalog_publication_outbox WHERE workspace_id=?',
          [workspaceId]
        ),
      }),
      initial
    );
    const { history } = await readLimsEntityAndHistorySnapshot(electronApp, [initial.id]);
    return { ...value, history };
  };
  const setRole = (role: 'viewer' | 'editor') =>
    setWorkspaceSyncRoleFixture(electronApp, { workspaceId: initial.workspaceId, role });
  const command = (action: 'update' | 'archive' | 'restore' | 'revert' | 'relationships') =>
    page.evaluate(
      async ({ id, action }) => {
        const api = window.electronAPI.lims;
        const [entity] = await api.queryEntities({ id, includeArchived: true });
        const input = {
          id,
          expectedEventSeq: entity.eventSeq!,
          operationId: crypto.randomUUID(),
        };
        try {
          const value =
            action === 'update'
              ? await api.updateEntity({ ...input, name: 'Promoted edit' })
              : action === 'archive'
                ? await api.archiveEntity(input)
                : action === 'restore'
                  ? await api.restoreEntity(input)
                  : action === 'relationships'
                    ? await api.replaceOutgoingRelationships({
                        ...input,
                        entityId: id,
                        relationships: [],
                      })
                    : await api.revertEntity(input);
          return { kind: 'accepted', value };
        } catch (error) {
          return { kind: 'refused', message: String(error) };
        }
      },
      { id: initial.id, action }
    );
  const before = await state();
  const bytes = readFileSync(path, 'utf8');
  const refusals = [];
  for (const action of ['update', 'archive', 'revert', 'relationships'] as const) {
    const result = await command(action);
    expect(result).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('This shared project is view only.'),
    });
    refusals.push({ action, result });
    expect(await state()).toEqual(before);
    expect(readFileSync(path, 'utf8')).toBe(bytes);
  }
  await setRole('editor');
  expect(await command('archive')).toMatchObject({ kind: 'accepted' });
  expect(parseEntityArtifact(readFileSync(path, 'utf8')).archived).toBe(true);
  await setRole('viewer');
  const archived = await state();
  const archivedBytes = readFileSync(path, 'utf8');
  const restore = await command('restore');
  expect(restore).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(await state()).toEqual(archived);
  expect(readFileSync(path, 'utf8')).toBe(archivedBytes);
  await setRole('editor');
  expect(await command('restore')).toMatchObject({ kind: 'accepted' });
  expect(await command('update')).toMatchObject({ kind: 'accepted' });
  expect(parseEntityArtifact(readFileSync(path, 'utf8'))).toMatchObject({
    name: 'Promoted edit',
    archived: false,
  });
  await info.attach(
    'viewer-registry-authority',
    jsonAttachment(
      {
        refusals,
        restore,
        final: await state(),
        authority:
          'synthetic persisted role; actual native Registry IPC and canonical file publication; no server authorization or release claim',
      },
      2
    )
  );
});

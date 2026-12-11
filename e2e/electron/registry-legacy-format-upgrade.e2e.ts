// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import {
  readLimsEntityAndHistorySnapshot,
  probeUncommittedLegacyEntityUpgrade,
} from './helpers/lims-audit-oracle';
import { setWorkspaceIdentityFixture } from './helpers/workspace-identity-fixture';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import {
  openLimsRegistry,
  openImportWizard,
  proceedPastDestination,
  applyImport,
} from './lims-shared';
import {
  ENTITY_ARTIFACT_SCHEMA,
  ENTITY_ARTIFACT_CURRENT_SCHEMA,
  parseEntityArtifact,
} from '../../apps/desktop/src/shared/entity-artifact';

for (const archived of [false, true]) {
  test(`native viewer reconstructs legacy Registry format without content or history changes (${archived})`, async ({
    page,
    electronApp,
  }, info) => {
    test.setTimeout(120_000);
    const name = `Legacy viewer format ${archived}`;
    await openLimsRegistry(page);
    await openImportWizard(page, 'strain');
    await page.getByTestId('lims-import-drop-input').setInputFiles({
      name: 'legacy-viewer.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`Name,Genotype\n${name},recA1\n`),
    });
    await proceedPastDestination(page);
    await applyImport(page);
    await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
    const initial = await page.evaluate(
      async ({ name, archived }) => {
        const api = window.electronAPI;
        const [entity] = await api.lims.queryEntities({ kind: 'strain', nameLike: name });
        const workspaceId = entity.workspaceId;
        if (typeof workspaceId !== 'number')
          throw new Error('Imported record has no project owner.');
        const [owner] = await api.db.select<Array<{ path: string; repo_uuid: string | null }>>(
          'SELECT path, repo_uuid FROM workspaces WHERE id=?',
          [entity.workspaceId]
        );
        const definition = (await api.lims.listSchemas()).find(
          (schema) => schema.entityKind === entity.kind
        );
        if (!definition) throw new Error('Imported record has no schema.');
        await api.lims.refineSchema({
          schemaId: definition.schemaId,
          fields: [
            ...definition.fields,
            {
              key: `later_${archived}`,
              label: 'Later required field',
              type: 'text',
              required: true,
            },
          ],
        });
        if (archived)
          await api.lims.archiveEntity({
            id: entity.id,
            expectedEventSeq: entity.eventSeq!,
            operationId: crypto.randomUUID(),
          });
        return { entity, root: owner.path, workspaceId, workspaceUuid: owner.repo_uuid };
      },
      { name, archived }
    );
    await setWorkspaceIdentityFixture(electronApp, {
      workspaceId: initial.workspaceId,
      workspaceRoot: initial.root,
      workspaceUuid: initial.workspaceUuid ?? randomUUID(),
    });
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceId: initial.workspaceId,
      role: 'viewer',
    });
    const artifact = initial.entity.fields.artifact;
    if (
      !artifact ||
      typeof artifact !== 'object' ||
      Array.isArray(artifact) ||
      !('relativePath' in artifact) ||
      typeof artifact.relativePath !== 'string'
    )
      throw new Error('Imported record has no checked source locator.');
    const path = join(initial.root, artifact.relativePath);
    const current = parseEntityArtifact(readFileSync(path, 'utf8'));
    if (current.schema !== ENTITY_ARTIFACT_CURRENT_SCHEMA)
      throw new Error('Import did not produce the current Registry format.');
    const {
      schemaRevisionId: _revision,
      schemaSnapshot: _snapshot,
      archived: _archive,
      ...legacy
    } = current;
    const original = JSON.stringify({
      ...legacy,
      schema: ENTITY_ARTIFACT_SCHEMA,
      topExtension: { retained: true },
      source: { ...legacy.source, sourceExtension: ['original'] },
    });
    const state = async () => {
      const value = await page.evaluate(
        async ({ id, workspaceId }) => ({
          preview: await window.electronAPI.lims.getRegistryPreview({ entityId: id }),
          outbox: await window.electronAPI.db.select(
            'SELECT * FROM native_catalog_publication_outbox WHERE workspace_id=?',
            [workspaceId]
          ),
        }),
        { id: initial.entity.id, workspaceId: initial.workspaceId }
      );
      const { history } = await readLimsEntityAndHistorySnapshot(electronApp, [initial.entity.id]);
      return { ...value, history };
    };
    const before = await state();
    const expectedContentHash = createHash('sha256').update(original).digest('hex');
    const input = {
      workspaceId: initial.workspaceId,
      workspaceRoot: initial.root,
      path,
      entityId: initial.entity.id,
      expectedContentHash,
    };
    const unleased = await page.evaluate(async (input) => {
      try {
        return await window.electronAPI.lims.upgradeLegacyEntityArtifact(input, '');
      } catch (error) {
        return { refused: String(error) };
      }
    }, input);
    expect(unleased).toMatchObject({
      refused: expect.stringContaining('WORKSPACE_MUTATION_TOKEN_INVALID'),
    });
    expect(parseEntityArtifact(readFileSync(path, 'utf8'))).toEqual(current);
    expect(await state()).toEqual(before);
    const mutationToken = await page.evaluate(
      (root) => window.electronAPI.fs.beginWorkspaceMutation(root, undefined, true),
      initial.root
    );
    let uncommittedArchiveRefusal: unknown;
    try {
      writeFileSync(path, original);
      uncommittedArchiveRefusal = await probeUncommittedLegacyEntityUpgrade(electronApp, page, {
        input,
        mutationToken,
        archived,
      });
      expect(uncommittedArchiveRefusal).toMatchObject({
        authorityWrite: expect.stringContaining('REGISTRY_AUTHORITY_REQUIRES_NATIVE_COMMAND'),
        refused: expect.stringMatching(
          /DATABASE_(?:TRANSACTION_OWNED_BY_ANOTHER_RENDERER|UNCOMMITTED_AUTHORITY_READ)/
        ),
      });
      expect(readFileSync(path, 'utf8')).toBe(original);
      expect(await state()).toEqual(before);
    } finally {
      await page.evaluate(
        (token) => window.electronAPI.fs.endWorkspaceMutation(token),
        mutationToken
      );
    }
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible();
    await expect
      .poll(() => parseEntityArtifact(readFileSync(path, 'utf8')).schema, { timeout: 30_000 })
      .toBe(ENTITY_ARTIFACT_CURRENT_SCHEMA);
    const saved = parseEntityArtifact(readFileSync(path, 'utf8'));
    expect(saved).toMatchObject({
      schemaRevisionId: current.schemaRevisionId,
      schemaSnapshot: current.schemaSnapshot,
      archived,
      fields: current.fields,
      topExtension: { retained: true },
      source: { sourceExtension: ['original'] },
    });
    expect(await state()).toEqual(before);
    const contentMutation = await page.evaluate(async (id) => {
      const [entity] = await window.electronAPI.lims.queryEntities({ id, includeArchived: true });
      try {
        await window.electronAPI.lims.updateEntity({
          id,
          name: 'Unauthorized replacement',
          expectedEventSeq: entity.eventSeq!,
          operationId: crypto.randomUUID(),
        });
        return { accepted: true };
      } catch (error) {
        return { refused: String(error) };
      }
    }, initial.entity.id);
    expect(contentMutation).toMatchObject({
      refused: expect.stringContaining('This shared project is view only.'),
    });
    expect(await state()).toEqual(before);
    const upgradedBytes = readFileSync(path, 'utf8');
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible();
    expect(await state()).toEqual(before);
    expect(readFileSync(path, 'utf8')).toBe(upgradedBytes);
    await info.attach(
      'legacy-viewer-upgrade',
      jsonAttachment({
        input,
        before,
        saved,
        originalLegacySource: original,
        upgradedSource: upgradedBytes,
        contentMutation,
        uncommittedArchiveRefusal,
        sourceHashAfter: createHash('sha256').update(upgradedBytes).digest('hex'),
      })
    );
  });
}

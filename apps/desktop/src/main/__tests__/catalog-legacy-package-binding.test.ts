import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { insertWorkspaceRow } from './test-db';
import { registerCatalogEntityInDb } from '../catalog-entity-registration';
import { SEQUENCE_PACKAGE_FILE_KIND } from '../../db/sequence-package';
import {
  acquireWorkspaceSyncMutationLease,
  workspaceMutationRootIdentity,
} from '../workspace-sync-mutation-lease';
import { catalogBindingFixture } from './catalog-binding-fixture';

describe('native legacy sequence package binding adoption', () => {
  const fixture = catalogBindingFixture();

  it('adopts a generic directory from canonical marker identity while preserving physical UUID and old binding history', async () => {
    const { db, packageRoot, targetId, priorId, bytes, request, invoke, setup } = fixture();
    const before = setup();
    const sourceBytes = bytes();
    await expect(invoke('bindCatalogEntityFile', request())).resolves.toMatchObject({
      id: before.id,
      object_uuid: before.object_uuid,
      entity_id: targetId,
      workspace_id: 7,
      path: packageRoot,
      file_kind: SEQUENCE_PACKAGE_FILE_KIND,
    });
    const event = db
      .prepare('SELECT entity_id,event_type,payload FROM catalog_entity_events WHERE entity_id=?')
      .get(priorId) as { entity_id: string; event_type: string; payload: string };
    expect(event.event_type).toBe('file_historical');
    expect(JSON.parse(event.payload)).toMatchObject({
      previousBinding: { entity_id: priorId, object_uuid: before.object_uuid },
      replacementEntityId: targetId,
      reason: 'canonical-sequence-package-adoption',
    });
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM catalog_entity_files WHERE path=?').get(packageRoot)
    ).toEqual({ count: 1 });
    expect(bytes()).toEqual(sourceBytes);
  });

  it('adopts an exact accepted design and its version with atomic produces lineage', async () => {
    const { db, targetId, priorId, bytes, request, invoke, setup } = fixture();
    setup('design');
    const sourceBytes = bytes();
    await invoke('bindCatalogEntityFile', request());
    expect(
      db
        .prepare(
          'SELECT source_entity_id,relation,target_entity_id,confidence FROM catalog_entity_links'
        )
        .all()
    ).toEqual([
      {
        source_entity_id: priorId,
        relation: 'produces',
        target_entity_id: targetId,
        confidence: 'confirmed',
      },
    ]);
    expect(bytes()).toEqual(sourceBytes);
    expect(db.prepare('SELECT status FROM catalog_entities WHERE id=?').get(priorId)).toEqual({
      status: 'active',
    });
  });

  it.each(['file', 'design'] as const)(
    'repairs a reference-project %s projection without changing project bytes',
    async (kind) => {
      const { db, packageRoot, targetId, priorId, snapshot, bytes, request, invoke, setup } =
        fixture();
      setup(kind);
      db.prepare("UPDATE workspaces SET access_mode='reference' WHERE id=7").run();
      const sourceBytes = bytes();
      await expect(invoke('bindCatalogEntityFile', request())).resolves.toMatchObject({
        entity_id: targetId,
      });
      expect(bytes()).toEqual(sourceBytes);
      if (kind === 'design') {
        const exact = {
          sourceEntityId: priorId,
          relation: 'produces',
          targetEntityId: targetId,
          confidence: 'confirmed',
          evidence: {
            source: 'sequence-package-root-binding-migration',
            packageId: targetId,
            packageRoot,
          },
        };
        const before = snapshot();
        await expect(invoke('linkCatalogEntities', exact)).resolves.toMatchObject({
          source_entity_id: priorId,
          target_entity_id: targetId,
        });
        expect(snapshot()).toEqual(before);
        await expect(
          invoke('linkCatalogEntities', {
            ...exact,
            evidence: { ...exact.evidence, changed: true },
          })
        ).rejects.toThrow(/WORKSPACE_READ_ONLY/);
        expect(snapshot()).toEqual(before);
        expect(bytes()).toEqual(sourceBytes);
      }
    }
  );

  it.each([
    'marker-id',
    'design-id',
    'accepted-version',
    'unrelated-scientific',
    'missing-marker',
    'marker-symlink',
    'symlink-product',
    'other-owner',
    'inactive-owner',
  ] as const)('refuses %s without partial catalog mutation', async (problem) => {
    const { db, root, marker, product, priorId, snapshot, request, invoke, source, setup } =
      fixture();
    setup(
      problem === 'unrelated-scientific'
        ? 'sequence'
        : ['design-id', 'accepted-version'].includes(problem)
          ? 'design'
          : 'file'
    );
    if (problem === 'marker-id') source({ id: 'another-package' });
    if (problem === 'design-id') source({ designId: 'another-design' });
    if (problem === 'accepted-version') source({ designId: priorId, versionId: 'another-version' });
    if (problem === 'missing-marker') rmSync(marker);
    if (problem === 'marker-symlink') {
      const outside = join(root, 'outside-marker.json');
      writeFileSync(outside, readFileSync(marker));
      rmSync(marker);
      symlinkSync(outside, marker);
    }
    if (problem === 'symlink-product') {
      const outside = join(root, 'outside.gb');
      writeFileSync(outside, readFileSync(product));
      rmSync(product);
      symlinkSync(outside, product);
    }
    if (problem === 'other-owner') {
      insertWorkspaceRow(db, 'Other', join(root, 'Other'), 1, { id: 8 });
      db.prepare('UPDATE catalog_entities SET workspace_id=8 WHERE id=?').run(priorId);
    }
    if (problem === 'inactive-owner')
      db.prepare('UPDATE workspaces SET archived_at=1 WHERE id=7').run();
    const before = snapshot();
    await expect(invoke('bindCatalogEntityFile', request())).rejects.toThrow();
    expect(snapshot()).toEqual(before);
  });

  it('refuses a same-project path-owner substitution queued behind the native lease', async () => {
    const { db, root, packageRoot, snapshot, request, invoke, setup } = fixture();
    setup();
    registerCatalogEntityInDb(db, {
      id: 'substituted-owner',
      type: 'file',
      name: 'Substituted',
      locator: 'entity://file/substituted-owner',
      storageType: 'file',
      workspaceRoot: root,
    });
    const release = await acquireWorkspaceSyncMutationLease(root);
    const pending = invoke('bindCatalogEntityFile', request());
    await Promise.resolve();
    db.prepare('UPDATE catalog_entity_files SET entity_id=? WHERE path=?').run(
      'substituted-owner',
      packageRoot
    );
    const before = snapshot();
    release();
    await expect(pending).rejects.toThrow(/authority changed while waiting/);
    expect(snapshot()).toEqual(before);
  });

  it('rechecks package marker identity after the queued native lease', async () => {
    const { root, snapshot, request, invoke, source, setup } = fixture();
    setup();
    const release = await acquireWorkspaceSyncMutationLease(root);
    const pending = invoke('bindCatalogEntityFile', request());
    await Promise.resolve();
    source({ id: 'substituted-marker' });
    const before = snapshot();
    release();
    await expect(pending).rejects.toThrow(/marker identity/);
    expect(snapshot()).toEqual(before);
  });

  it('accepts an actual macOS root alias for the same owner and refuses duplicate registered owner identities', async ({
    skip,
  }) => {
    const { db, root, packageRoot, targetId, snapshot, request, invoke, setup } = fixture();
    if (process.platform !== 'darwin' || !root.startsWith('/private/var/')) skip();
    const before = setup();
    const aliasRoot = root.slice('/private'.length);
    const aliasPackage = packageRoot.slice('/private'.length);
    expect(workspaceMutationRootIdentity(aliasRoot)).toBe(workspaceMutationRootIdentity(root));
    await expect(
      invoke('bindCatalogEntityFile', {
        ...request(),
        workspaceRoot: aliasRoot,
        path: aliasPackage,
      })
    ).resolves.toMatchObject({
      id: before.id,
      object_uuid: before.object_uuid,
      entity_id: targetId,
      path: packageRoot,
    });
    insertWorkspaceRow(db, 'Different registered owner', aliasRoot, 1, { id: 8 });
    const current = snapshot();
    await expect(
      invoke('bindCatalogEntityFile', {
        ...request(),
        workspaceRoot: aliasRoot,
        path: aliasPackage,
      })
    ).rejects.toThrow(/unique canonical project owner/);
    expect(snapshot()).toEqual(current);
  });

  it('rolls back binding retirement and lineage if the atomic database commit fails', async () => {
    const { db, snapshot, request, invoke, setup } = fixture();
    setup('design');
    db.exec(
      "CREATE TEMP TRIGGER refuse_lineage BEFORE INSERT ON catalog_entity_links BEGIN SELECT RAISE(ABORT,'fixture-lineage-refusal'); END"
    );
    const before = snapshot();
    await expect(invoke('bindCatalogEntityFile', request())).rejects.toThrow(
      'fixture-lineage-refusal'
    );
    expect(snapshot()).toEqual(before);
  });
});

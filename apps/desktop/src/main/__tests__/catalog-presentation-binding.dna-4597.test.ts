import { describe, expect, it } from 'vitest';
import { SEQUENCE_PACKAGE_FILE_KIND } from '../../db/sequence-package';
import { acquireWorkspaceSyncMutationLease } from '../workspace-sync-mutation-lease';
import { catalogBindingFixture } from './catalog-binding-fixture';

describe(' catalog presentation binding', () => {
  const fixture = catalogBindingFixture();

  it.each(['previous-owner', 'next-owner', 'binding'] as const)(
    ' preserves package adoption across queued %s presentation updates',
    async (changed) => {
      const { db, root, packageRoot, targetId, priorId, bytes, request, invoke, setup } = fixture();
      const original = setup();
      const sourceBytes = bytes();
      const release = await acquireWorkspaceSyncMutationLease(root);
      const pending = invoke('bindCatalogEntityFile', request());
      await Promise.resolve();
      try {
        if (changed === 'binding') {
          db.prepare('UPDATE catalog_entity_files SET updated_at=updated_at+1 WHERE path=?').run(
            packageRoot
          );
        } else {
          db.prepare('UPDATE catalog_entities SET name=?,updated_at=updated_at+1 WHERE id=?').run(
            'Updated presentation',
            changed === 'previous-owner' ? priorId : targetId
          );
        }
      } finally {
        release();
      }
      await expect(pending).resolves.toMatchObject({
        id: original.id,
        object_uuid: original.object_uuid,
        entity_id: targetId,
        workspace_id: 7,
        path: packageRoot,
        file_kind: SEQUENCE_PACKAGE_FILE_KIND,
      });
      expect(bytes()).toEqual(sourceBytes);
      expect(
        db.prepare('SELECT entity_id FROM catalog_entity_files WHERE path=?').get(packageRoot)
      ).toEqual({ entity_id: targetId });
    }
  );
});

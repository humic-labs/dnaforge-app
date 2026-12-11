// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { serializeGenBank } from '@waypoint/sequence-utils';
import {
  buildSequencePackageDocument,
  parseSequencePackageDocument,
  sequencePackagePaths,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import { BUILTIN_SEQUENCE_SCHEMA_SNAPSHOT } from '../../apps/desktop/src/shared/sequence-entity-schema';
import { MANAGED_SEQUENCE_PROJECTION_VERSION } from '../../apps/desktop/src/shared/managed-sequence-registry-projection';
import { expect, openSequenceDocument, test } from './electron-fixtures';
import { seedHistoricalPlasmidProjection } from './helpers/lims-audit-oracle';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';

const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');

async function reconcile(page: Page, root: string, open: boolean) {
  await page.evaluate(
    async ({ root, open }) => {
      const bridge = window.__test;
      if (
        !bridge ||
        !('openWorkspaceFolder' in bridge) ||
        typeof bridge.openWorkspaceFolder !== 'function' ||
        !('reconcileWorkspaceRootForTest' in bridge) ||
        typeof bridge.reconcileWorkspaceRootForTest !== 'function'
      )
        throw new Error('The actual workspace lifecycle bridge is unavailable.');
      if (open) await bridge.openWorkspaceFolder(root);
      await bridge.reconcileWorkspaceRootForTest(root);
    },
    { root, open }
  );
}

test('native viewer reconstructs historical Plasmid metadata on read and reopens unchanged', async ({
  page,
  electronApp,
  workspace,
}, info) => {
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  const imported = await page.evaluate(
    (input) => window.electronAPI.workspace.importSequenceFromContent(input),
    {
      targetRoot: managed.repoPath,
      relativePath: 'historical-plasmid.gb',
      content: serializeGenBank({
        id: 'fixture',
        name: 'Historical Plasmid',
        sequence: 'AACCGGTT',
        length: 8,
        circular: true,
        annotations: [],
        description: '',
      }),
      collisionPolicy: 'refuse' as const,
    }
  );
  if (imported.kind !== 'imported' || imported.packageRoots.length !== 1)
    throw new Error(`The native import did not create one package: ${JSON.stringify(imported)}`);
  const packageRoot = imported.packageRoots[0];
  const productPath = imported.packageProductPaths[0];
  const metadataPath = sequencePackagePaths(packageRoot).metaPath;
  await reconcile(page, managed.repoPath, true);
  const beforeDocument = parseSequencePackageDocument(readFileSync(metadataPath, 'utf8'));
  const binding = await page.evaluate(
    async ({ packageRoot, packageId }) => {
      const rows = await window.electronAPI.db.select<Array<{ id: string; workspaceId: number }>>(
        `SELECT e.id,f.workspace_id AS workspaceId FROM catalog_entities e
       JOIN catalog_entity_files f ON f.entity_id=e.id
       WHERE f.path=? AND f.status='current' AND e.type='sequence' AND e.status='active'`,
        [packageRoot]
      );
      if (rows.length !== 1 || rows[0].id !== packageId)
        throw new Error('The native fixture has no matching actual package owner.');
      const [entity] = await window.electronAPI.lims.queryEntities({ id: packageId });
      return { ...rows[0], registryId: entity.registryId };
    },
    { packageRoot, packageId: beforeDocument.id }
  );
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceId: binding.workspaceId,
    role: 'viewer',
    sharedWithOthers: true,
  });
  await seedHistoricalPlasmidProjection(electronApp, beforeDocument.id);
  const historical = buildSequencePackageDocument({
    ...beforeDocument,
    assembly: {
      ...beforeDocument.assembly,
      accepted: { type: 'accepted_assembly', acceptedAssemblyVersionId: beforeDocument.id },
    },
    entity: {
      schema: BUILTIN_SEQUENCE_SCHEMA_SNAPSHOT,
      fields: { description: 'Package source retained' },
      registrationStatus: 'tracked',
      domainStatus: null,
      registryId: null,
      relationships: beforeDocument.entity.relationships,
      source: { fixture: 'historical-source' },
    },
  });
  const originalProduct = readFileSync(productPath, 'utf8');
  writeFileSync(metadataPath, serializeSequencePackageDocument(historical));
  await reconcile(page, managed.repoPath, false);
  const adoptedBytes = readFileSync(metadataPath, 'utf8');
  const adopted = parseSequencePackageDocument(adoptedBytes);
  expect(adopted.entity).toMatchObject({
    schema: { name: 'plasmid', baseKind: 'sequence' },
    registryId: binding.registryId,
    registrationStatus: 'registered',
    domainStatus: 'ready',
    fields: {
      description: 'Package source retained',
      notes: 'Historical Registry note',
      cloningMethod: 'gibson',
    },
    source: { fixture: 'historical-source' },
  });
  expect(adopted.entity.relationships).toEqual(historical.entity.relationships);
  expect(adopted.assembly).toEqual(historical.assembly);
  expect(adopted.members).toEqual(historical.members);
  expect(readFileSync(productPath, 'utf8')).toBe(originalProduct);
  const opened = await openSequenceDocument(page, productPath);
  expect(opened.documentId).toBe(beforeDocument.id);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await reconcile(page, managed.repoPath, true);
  expect((await openSequenceDocument(page, productPath)).documentId).toBe(beforeDocument.id);
  expect(readFileSync(metadataPath, 'utf8')).toBe(adoptedBytes);
  expect(readFileSync(productPath, 'utf8')).toBe(originalProduct);
  const [projected] = await page.evaluate(
    (id) => window.electronAPI.lims.queryEntities({ id }),
    beforeDocument.id
  );
  expect(projected).toMatchObject({
    kind: 'plasmid',
    registryId: binding.registryId,
    registrationStatus: 'registered',
    domainStatus: 'ready',
    fields: {
      notes: 'Historical Registry note',
      _managedSequenceProjectionVersion: MANAGED_SEQUENCE_PROJECTION_VERSION,
    },
  });
  const role = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ access_role: string }>>(
        'SELECT access_role FROM workspace_sync_bindings WHERE workspace_id=?',
        [id]
      ),
    binding.workspaceId
  );
  expect(role).toEqual([{ access_role: 'viewer' }]);
  await info.attach(
    'legacy-plasmid-source-reconstruction',
    jsonAttachment(
      {
        packageId: beforeDocument.id,
        metadataSha256: sha256(adoptedBytes),
        productSha256: sha256(originalProduct),
        scope:
          'persisted synthetic viewer; actual native import, checked reconstruction, renderer reconciliation and reload/open; no Cloud authorization or release claim',
      },
      2
    )
  );
});

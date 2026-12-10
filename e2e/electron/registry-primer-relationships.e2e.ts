// @electron-lane linux
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeChecksum } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { collectLimsRuntimeFailures, openLimsRegistry } from './lims-shared';
import { primerRelationshipProjectionOracle } from './helpers/lims-audit-oracle';

test('recovered primer relationships survive projection loss and remain visible across projects', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}) => {
  test.setTimeout(120_000);
  const failures = collectLimsRuntimeFailures(page);
  const bases = 'ACGTTGCAAGTCCTGATCGA';
  const contentHash = await computeChecksum(bases);
  const fixture = await page.evaluate(
    async ({ bases, contentHash }) => {
      const owner = await window.electronAPI.workspace.createEmptyWorkspace({
        name: 'Relationship owner',
        originalDefaultProject: true,
      });
      const targetProject = await window.electronAPI.workspace.createEmptyWorkspace({
        name: 'Relationship target',
      });
      const [ownerRow] = await window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path = ?',
        [owner.rootPath]
      );
      const [targetRow] = await window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path = ?',
        [targetProject.rootPath]
      );
      const primerId = `e2e3346-relationships-${crypto.randomUUID()}`;
      const targetId = `e2e3346-target-${crypto.randomUUID()}`;
      const localId = `e2e3346-local-${crypto.randomUUID()}`;
      await window.electronAPI.lims.registerEntity({
        id: primerId,
        kind: 'oligo',
        name: 'Primer with retained relationships',
        workspaceId: ownerRow.id,
        fields: {
          use: 'primer',
          sequence: {
            mode: 'inline',
            bases,
            contentHash,
            length: bases.length,
            topology: 'linear',
          },
        },
      });
      await window.electronAPI.lims.registerEntity({
        id: targetId,
        kind: 'strain',
        name: 'Related record in another project',
        workspaceId: targetRow.id,
        fields: { genotypeCanonical: 'test' },
      });
      await window.electronAPI.lims.registerEntity({
        id: localId,
        kind: 'strain',
        name: 'Incoming related record',
        workspaceId: ownerRow.id,
        fields: { genotypeCanonical: 'test' },
      });
      await window.electronAPI.lims.linkEntities({
        id: `e2e3346-link-outgoing-${crypto.randomUUID()}`,
        fromEntityId: primerId,
        toEntityId: targetId,
        type: 'associated_with',
        workspaceId: ownerRow.id,
        actor: 'historical-importer',
        payload: { note: 'Retain cross-project reference', nested: { rank: 2 } },
      });
      await window.electronAPI.lims.linkEntities({
        id: `e2e3346-link-incoming-${crypto.randomUUID()}`,
        fromEntityId: localId,
        toEntityId: primerId,
        type: 'associated_with',
        workspaceId: ownerRow.id,
        actor: 'historical-importer',
        payload: { note: 'Retain incoming reference' },
      });
      return { owner, targetWorkspaceId: targetRow.id, targetId, primerId };
    },
    { bases, contentHash }
  );
  await page.waitForFunction(() => typeof window.__test?.mountFolderInPlace === 'function');
  const mount = () =>
    page.evaluate(async (root) => {
      await (
        window.__test as unknown as { mountFolderInPlace(root: string): Promise<void> }
      ).mountFolderInPlace(root);
    }, fixture.owner.rootPath);
  await mount();
  await expect
    .poll(async () =>
      page.evaluate(async (id) => {
        const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
        const reports = await window.electronAPI.db.select<Array<{ value: string }>>(
          "SELECT value FROM settings WHERE key LIKE 'primer_recovery_project_v1:%'"
        );
        return {
          artifact: entity?.fields.artifact,
          errors: reports.flatMap((row) => JSON.parse(row.value).errors ?? []),
        };
      }, fixture.primerId)
    )
    .toMatchObject({ artifact: { schema: 'dnaforge.primer' }, errors: [] });
  await page.evaluate(async (root) => {
    await (
      window.__test as unknown as { waitForWorkspaceReconcileIdle(root: string): Promise<void> }
    ).waitForWorkspaceReconcileIdle(root);
  }, fixture.owner.rootPath);
  const recovered = await page.evaluate(
    async (id) => (await window.electronAPI.lims.queryEntities({ id, limit: 1 }))[0],
    fixture.primerId
  );
  const artifact = recovered.fields.artifact as { relativePath: string };
  const path = join(fixture.owner.rootPath, artifact.relativePath);
  const bytes = readFileSync(path, 'utf8');
  expect(JSON.parse(bytes).registryRelationships).toHaveLength(2);
  const before = await primerRelationshipProjectionOracle(noWorkspaceElectronApp, {
    primerId: fixture.primerId,
    remove: true,
  });
  expect(before).toHaveLength(2);
  expect(
    await primerRelationshipProjectionOracle(noWorkspaceElectronApp, { primerId: fixture.primerId })
  ).toEqual([]);
  const rebuild = () =>
    page.evaluate(async (root) => {
      await (
        window.__test as unknown as {
          reconcileWorkspaceRootForTest(root: string): Promise<unknown>;
        }
      ).reconcileWorkspaceRootForTest(root);
    }, fixture.owner.rootPath);
  await rebuild();
  const after = await primerRelationshipProjectionOracle(noWorkspaceElectronApp, {
    primerId: fixture.primerId,
  });
  const state = (rows: Array<Record<string, unknown>>) =>
    rows.map(({ event_seq: _eventSeq, ...row }) => row);
  expect(state(after)).toEqual(state(before));
  await rebuild();
  expect(
    await primerRelationshipProjectionOracle(noWorkspaceElectronApp, { primerId: fixture.primerId })
  ).toEqual(after);
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  const [target] = await page.evaluate(
    async (id) => window.electronAPI.lims.queryEntities({ id }),
    fixture.targetId
  );
  expect(target.workspaceId).toBe(fixture.targetWorkspaceId);
  await openLimsRegistry(page);
  await page.getByTestId('lims-registry-compact-search').fill(recovered.name);
  await page
    .getByTestId(`lims-registry-compact-row-${fixture.primerId}`)
    .getByRole('button', { name: `Show details for ${recovered.name}`, exact: true })
    .click();
  await expect(page.getByTestId('lims-registry-preview')).toContainText(
    'Related record in another project'
  );
  await expect(page.getByTestId('lims-registry-preview')).toContainText('Incoming related record');
  expect(failures).toEqual([]);
});

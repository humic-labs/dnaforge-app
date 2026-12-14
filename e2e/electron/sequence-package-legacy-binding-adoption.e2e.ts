// @electron-lane linux
import { randomUUID } from 'node:crypto';
import fs, { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import git from 'isomorphic-git';
import Database from 'better-sqlite3';
import {
  parseSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import { closeAndVerifyExited, expect, test } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';

interface ScenarioBridge {
  applyDevScenarioPreset(id: string): Promise<void>;
}
type ScenarioWindow = Window & { __scenarios?: ScenarioBridge };

const nativeBinding = join(
  __dirname,
  '../../apps/desktop/src/main/__tests__/__fixtures__/better_sqlite3_node.node'
);

for (const kind of ['file', 'design'] as const) {
  test(`loads an old ${kind} package binding through its canonical identity without changing source bytes`, async ({
    page,
    electronApp,
    userDataProfile,
    relaunchElectron,
  }) => {
    await page.waitForFunction(() =>
      Boolean((window as ScenarioWindow).__scenarios?.applyDevScenarioPreset)
    );
    await page.evaluate(async () => {
      await (window as ScenarioWindow).__scenarios!.applyDevScenarioPreset(
        'sequence-package-metadata'
      );
    });
    const workspaceRoot = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
    const packageRoot = join(workspaceRoot, 'sequences', 'pUC19-package');
    const marker = join(packageRoot, '.forge', 'plasmid.json');
    const product = join(packageRoot, 'physical-pUC19.gb');
    const document = parseSequencePackageDocument(readFileSync(marker, 'utf8'));
    expect(document.id.startsWith('dev-sequence-metadata-')).toBe(true);
    expect(await electronApp.evaluate(({ app }) => app.getPath('userData'))).toBe(
      userDataProfile.path
    );
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    const legacyId = `legacy-${kind}-${randomUUID()}`;
    await closeAndVerifyExited(electronApp);

    const db = new Database(join(userDataProfile.path, 'dnaforge.db'), { nativeBinding });
    let physical: { id: string; object_uuid: string | null; workspace_id: number };
    try {
      physical = db
        .prepare(
          "SELECT id,object_uuid,workspace_id FROM catalog_entity_files WHERE entity_id=? AND path=? AND status='current'"
        )
        .get(document.id, packageRoot) as typeof physical;
      expect(physical).toBeTruthy();
      const owner = db
        .prepare('SELECT path FROM workspaces WHERE id=?')
        .get(physical.workspace_id) as { path: string };
      expect(realpathSync(owner.path)).toBe(realpathSync(workspaceRoot));
      db.transaction(() => {
        db.prepare(
          "INSERT INTO catalog_entities(id,type,name,locator,storage_type,status,workspace_id,metadata,created_at,updated_at) VALUES(?,?,?,?,?,'active',?,NULL,1,1)"
        ).run(
          legacyId,
          kind,
          'Historical package owner',
          `entity://${kind}/${legacyId}`,
          kind === 'design' ? 'localStorage' : 'file',
          physical.workspace_id
        );
        db.prepare('UPDATE catalog_entity_files SET entity_id=?,file_kind=? WHERE id=?').run(
          legacyId,
          kind === 'design' ? 'waypoint-plasmid' : 'file',
          physical.id
        );
      })();
    } finally {
      db.close();
    }
    if (kind === 'design') {
      writeFileSync(
        marker,
        serializeSequencePackageDocument({
          ...document,
          assembly: {
            ...document.assembly,
            accepted: { designId: legacyId, acceptedAssemblyVersionId: document.id },
          },
        })
      );
      await git.add({ fs, dir: workspaceRoot, filepath: relative(workspaceRoot, marker) });
      await git.commit({
        fs,
        dir: workspaceRoot,
        message: 'Restore historical accepted package fixture',
        author: { name: 'DNAForge fixture', email: 'fixture@dnaforge.test' },
      });
    }
    const markerBytes = readFileSync(marker);
    const productBytes = readFileSync(product);
    const relaunched = await relaunchElectron(workspaceRoot);
    const tree = relaunched.getByRole('tree', { name: 'Project files' });
    if (!(await tree.isVisible())) await relaunched.getByTestId('files-button').click();
    await expect(tree).toBeVisible();
    const entry = relaunched.locator(
      `[data-testid="file-tree-item"][data-entry-path="${packageRoot}"]`
    );
    await expect(entry).toHaveCount(1);
    await entry.dblclick();
    await expect(relaunched.getByTestId('sequence-loaded')).toBeVisible();
    await expect(relaunched.getByTestId('sequence-info-bar')).toContainText('2,686 bp');
    await relaunched.getByTestId('lims-button').click();
    const row = relaunched.getByTestId(`lims-registry-compact-row-${document.id}`);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(document.name);
    await row.click();
    const open = relaunched
      .getByTestId(`lims-registry-row-${document.id}`)
      .getByTestId(`lims-registry-open-${document.id}`);
    await expect(open).toBeEnabled();
    await open.click();
    await expect(relaunched.getByTestId('sequence-loaded')).toBeVisible();

    const projected = await relaunched.evaluate(
      async ({ packageRoot, legacyId, entityId }) => {
        const files = await window.electronAPI!.db.select<
          Array<{ id: string; object_uuid: string | null; entity_id: string; file_kind: string }>
        >(
          'SELECT id,object_uuid,entity_id,file_kind FROM catalog_entity_files WHERE path=? AND status=?',
          [packageRoot, 'current']
        );
        const retired = await window.electronAPI!.db.select<Array<{ payload: string }>>(
          'SELECT payload FROM catalog_entity_events WHERE entity_id=? AND event_type=?',
          [legacyId, 'file_historical']
        );
        const links = await window.electronAPI!.db.select<Array<{ confidence: string }>>(
          'SELECT confidence FROM catalog_entity_links WHERE source_entity_id=? AND relation=? AND target_entity_id=?',
          [legacyId, 'produces', entityId]
        );
        return { files, retired, links };
      },
      { packageRoot, legacyId, entityId: document.id }
    );
    expect(projected.files).toEqual([
      {
        id: physical.id,
        object_uuid: physical.object_uuid,
        entity_id: document.id,
        file_kind: 'waypoint-sequence',
      },
    ]);
    expect(projected.retired).toHaveLength(1);
    expect(JSON.parse(projected.retired[0].payload)).toMatchObject({
      replacementEntityId: document.id,
      previousBinding: { entity_id: legacyId, object_uuid: physical.object_uuid },
    });
    expect(projected.links).toEqual(kind === 'design' ? [{ confidence: 'confirmed' }] : []);
    expect(readFileSync(marker)).toEqual(markerBytes);
    expect(readFileSync(product)).toEqual(productBytes);
  });
}

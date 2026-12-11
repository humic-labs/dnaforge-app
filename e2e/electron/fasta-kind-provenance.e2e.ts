// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ElectronApplication, Page } from '@playwright/test';
import { closeAndVerifyExited, expect, test } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { FASTA_KIND_DECLARATION_EVENT } from '../../apps/desktop/src/shared/fasta-kind';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const PROJECT = 'E2E-3661 FASTA kind provenance';
const SCENARIO_ROOT = '/mock/test/workspace/e2e3661-fasta-kind-provenance';
const legacyBytes = '>Legacy\nMKTW\n';
const dnaBytes = '>DNA\nACGTACGT\n';
const classificationScopes = [
  'read-workspace',
  'read-sequences',
  'create-entity',
  'write-workspace',
] as const;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Binding = {
  entity_id: string;
  binding_id: string;
  object_uuid: string;
  workspace_id: number;
  type: string;
  path: string;
};
type KindAuthority = {
  status: string;
  kind?: string;
  storedKind?: string;
  legacyReadView?: string;
  authority?: string;
  readOnly?: boolean;
  entityId: string;
  bindingId: string;
  objectUuid: string;
  revision: string;
};
type ScenarioWindow = Window & {
  __scenarios?: { applyScenarioDev(scenario: AppScenario): Promise<void> };
};

async function binding(page: Page, path: string): Promise<Binding> {
  const rows = await page.evaluate(
    (path) =>
      window.electronAPI!.db.select<Binding[]>(
        "SELECT e.id entity_id,e.type,f.id binding_id,f.object_uuid,f.workspace_id,f.path FROM catalog_entity_files f JOIN catalog_entities e ON e.id=f.entity_id WHERE f.path=? AND f.status='current'",
        [path]
      ),
    path
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function declarations(page: Page, entityId: string): Promise<number> {
  const rows = await page.evaluate(
    ({ entityId, event }) =>
      window.electronAPI!.db.select<Array<{ count: number }>>(
        'SELECT COUNT(*) count FROM catalog_entity_events WHERE entity_id=? AND event_type=?',
        [entityId, event]
      ),
    { entityId, event: FASTA_KIND_DECLARATION_EVENT }
  );
  return rows[0].count;
}

async function prepareRelaunch(app: ElectronApplication, root: string): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.getByTestId('files-button').waitFor();
  await page.waitForFunction(() => Boolean(window.__test?.mountFolderInPlace));
  await page.evaluate(async (root) => {
    await window.__test!.mountFolderInPlace(root);
    await window.__test!.rebindRendererAgentBridgeForTest();
  }, root);
  return page;
}

async function openProtein(page: Page, path: string) {
  const tree = page.getByRole('tree', { name: 'Project files' });
  if (!(await tree.isVisible())) await page.getByTestId('files-button').click();
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(path)}]`)
    .dblclick();
  await expect
    .poll(() =>
      page.evaluate((path) => {
        const canvas = window.__test!.getCanvasStore();
        return Object.values(canvas.panels).some((panel) =>
          panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === path)
        );
      }, path)
    )
    .toBe(true);
  const residues = page
    .locator('[data-testid="protein-sequence-tab"]:visible')
    .getByTestId('protein-residue-track')
    .locator('[data-position]');
  await expect.poll(async () => (await residues.allTextContents()).join('')).toBe('MKTW');
  await expect(residues).toHaveCount(4);
}

function errorCode(value: Record<string, any>): unknown {
  return value.error?.code ?? value.code;
}

test('native FASTA provenance separates legacy reads from agent classification and survives reopening', async ({
  page,
  electronApp,
  relaunchElectron,
  userDataProfile,
}, testInfo) => {
  test.setTimeout(180_000);
  const observations: Record<string, unknown> = {};
  const calls: Array<{ name: string; args: Record<string, unknown>; result: unknown }> = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const runMcp = async (
    target: Page,
    label: string,
    run: (
      call: <T = Record<string, any>>(
        name: string,
        args?: Record<string, unknown>,
        failure?: boolean
      ) => Promise<T>
    ) => Promise<void>,
    scopes: readonly string[] = classificationScopes
  ) => {
    const client = new Client({ name: label, version: '1.0.0' });
    await withLocalMcpGrant(
      target,
      client,
      async () => {
        await run(async <T>(name: string, args = {}, failure = false) => {
          const response = await client.callTool({ name, arguments: args });
          const text = response.content.find((item) => item.type === 'text');
          const envelope =
            response.structuredContent ?? JSON.parse(text?.type === 'text' ? text.text : '{}');
          const result = envelope.ok === true ? envelope.result : envelope;
          calls.push({ name, args, result });
          if (!failure) {
            expect(envelope, `${name}: ${JSON.stringify(envelope)}`).toMatchObject({ ok: true });
            expect(result).not.toMatchObject({ ok: false });
          }
          return result as T;
        });
      },
      { label, scopes }
    );
  };
  try {
    const scenario: AppScenario = {
      dev: { scenarioId: 'e2e3661-fasta-kind-provenance', initializeGit: true },
      workspace: { folders: [{ path: SCENARIO_ROOT, name: PROJECT }], selectedPath: SCENARIO_ROOT },
      files: {
        [`${SCENARIO_ROOT}/Legacy.faa`]: legacyBytes,
        [`${SCENARIO_ROOT}/DNA.faa`]: dnaBytes,
      },
    };
    await page.waitForFunction(() =>
      Boolean((window as ScenarioWindow).__scenarios?.applyScenarioDev)
    );
    await page.evaluate(async (scenario) => {
      await (window as ScenarioWindow).__scenarios!.applyScenarioDev(scenario);
      await window.__test!.rebindRendererAgentBridgeForTest();
    }, scenario);
    const rows = await page.evaluate(
      (name) =>
        window.electronAPI!.db.select<Array<{ path: string }>>(
          'SELECT path FROM workspaces WHERE name=? AND archived_at IS NULL AND trashed_at IS NULL',
          [name]
        ),
      PROJECT
    );
    expect(rows).toHaveLength(1);
    const root = realpathSync(rows[0].path);
    const legacyPath = join(root, 'Legacy.faa');
    const movedPath = join(root, 'Renamed protein.fna');
    const dnaPath = join(root, 'DNA.faa');
    const legacy = await binding(page, legacyPath);
    const dna = await binding(page, dnaPath);
    const sourceHashes = [legacyPath, dnaPath].map((path) => digest(readFileSync(path)));
    await runMcp(page, 'e2e3661-declared-dna', async (call) => {
      const inspected = await call<KindAuthority>('inspect_fasta_kind', { path: dnaPath });
      expect(
        await call('classify_fasta', {
          path: dnaPath,
          kind: 'sequence',
          expectedRevision: inspected.revision,
        })
      ).toMatchObject({ status: 'declared', kind: 'sequence', entityId: dna.entity_id });
    });
    await closeAndVerifyExited(electronApp);
    const db = new Database(join(userDataProfile.path, 'dnaforge.db'), {
      nativeBinding: join(
        __dirname,
        '../../apps/desktop/src/main/__tests__/__fixtures__/better_sqlite3_node.node'
      ),
    });
    try {
      db.transaction(() => {
        db.prepare('DELETE FROM catalog_entity_events WHERE entity_id=? AND event_type=?').run(
          legacy.entity_id,
          FASTA_KIND_DECLARATION_EVENT
        );
        db.prepare("UPDATE catalog_entities SET type='sequence',metadata=? WHERE id=?").run(
          JSON.stringify({
            discoveredFrom: 'workspace-reconcile',
            path: legacyPath,
            relativePath: 'Legacy.faa',
            fileKind: 'fasta',
          }),
          legacy.entity_id
        );
      })();
    } finally {
      db.close();
    }
    const reopenedApp = await relaunchElectron(root, 'app');
    const reopened = await prepareRelaunch(reopenedApp, root);
    reopened.on('pageerror', (error) => errors.push(error.message));
    let publicUrl = '';
    await runMcp(reopened, 'e2e3661-legacy-fasta-classification', async (call) => {
      const old = await call<KindAuthority>('inspect_fasta_kind', { path: legacyPath });
      const declaredDna = await call<KindAuthority>('inspect_fasta_kind', { path: dnaPath });
      expect(old).toMatchObject({
        status: 'needs-classification',
        storedKind: 'sequence',
        legacyReadView: 'protein',
        readOnly: true,
        entityId: legacy.entity_id,
      });
      expect(declaredDna).toMatchObject({
        status: 'declared',
        kind: 'sequence',
        authority: 'native-declaration',
        entityId: dna.entity_id,
      });
      expect(declaredDna.objectUuid).toBe(dna.object_uuid);
      expect(await declarations(reopened, legacy.entity_id)).toBe(0);
      await openProtein(reopened, legacyPath);
      await expect(
        reopened.getByRole('button', { name: 'Predict Structure', exact: true })
      ).toHaveCount(0);
      const countReferences = () =>
        reopened.evaluate(async () => {
          const rows = await window.electronAPI!.db.select<Array<{ count: number }>>(
            'SELECT COUNT(*) count FROM entity_references'
          );
          return rows[0].count;
        });
      const referenceCount = await countReferences();
      const rejected = await call(
        'create_reference',
        {
          entityType: 'protein',
          filePath: legacyPath,
          displayLabel: 'Unclassified legacy protein',
        },
        true
      );
      expect(rejected.referenceId ?? null).toBeNull();
      expect(String(rejected.error?.message ?? rejected.error)).toContain(
        'FASTA_KIND_CLASSIFICATION_REQUIRED'
      );
      expect(await countReferences()).toBe(referenceCount);
      writeFileSync(legacyPath, '>Legacy\nMWTR\n');
      const stale = await call<Record<string, any>>(
        'classify_fasta',
        { path: legacyPath, kind: 'protein', expectedRevision: old.revision },
        true
      );
      expect(errorCode(stale)).toBe('FASTA_KIND_STALE');
      expect(await declarations(reopened, legacy.entity_id)).toBe(0);
      expect((await binding(reopened, legacyPath)).type).toBe('sequence');
      writeFileSync(legacyPath, legacyBytes);
      const current = await call<KindAuthority>('inspect_fasta_kind', { path: legacyPath });
      const classified = await call<KindAuthority>('classify_fasta', {
        path: legacyPath,
        kind: 'protein',
        expectedRevision: current.revision,
      });
      expect(classified).toMatchObject({
        status: 'declared',
        kind: 'protein',
        entityId: legacy.entity_id,
        bindingId: legacy.binding_id,
        objectUuid: legacy.object_uuid,
      });
      expect(await declarations(reopened, legacy.entity_id)).toBe(1);
      expect(await binding(reopened, legacyPath)).toMatchObject({ ...legacy, type: 'protein' });
      await openProtein(reopened, legacyPath);
      await expect(
        reopened.getByRole('button', { name: 'Predict Structure', exact: true })
      ).toBeVisible();
      const reference = await call<{ referenceId: string; target: { entityId: string } }>(
        'create_reference',
        {
          entityType: 'protein',
          filePath: legacyPath,
          displayLabel: 'Declared legacy protein',
        }
      );
      expect(reference.referenceId).toEqual(expect.any(String));
      expect(reference.target.entityId).toBe(legacy.entity_id);
      const link = await call<{ externalUrl: string; target: { entityId: string } }>(
        'get_entity_link',
        { entityId: legacy.entity_id, workspace: root, referenceId: reference.referenceId }
      );
      expect(link.target.entityId).toBe(legacy.entity_id);
      publicUrl = link.externalUrl;
      const moveSource = await call<{ revision: string }>('workspace_files', {
        operation: { kind: 'inspect', path: legacyPath },
      });
      const moved = await call('workspace_files', {
        operation: {
          kind: 'relocate',
          path: legacyPath,
          destination: movedPath,
          expectedRevision: moveSource.revision,
        },
      });
      expect(await binding(reopened, movedPath)).toMatchObject({
        ...legacy,
        path: movedPath,
        type: 'protein',
      });
      const movedLink = await call<{ externalUrl: string }>('get_entity_link', {
        entityId: legacy.entity_id,
        workspace: root,
        referenceId: reference.referenceId,
      });
      expect(movedLink.externalUrl).toBe(publicUrl);
      await reopened.evaluate(() => {
        const canvas = window.__test!.getCanvasStore();
        for (const panel of Object.values(canvas.panels))
          for (const tab of [...panel.tabs]) canvas.closeTab(panel.id, tab.id);
      });
      await reopenedApp.evaluate(
        ({ app }, url) => app.emit('open-url', { preventDefault() {} }, url),
        publicUrl
      );
      await expect
        .poll(async () =>
          (
            await reopened
              .locator(
                '[data-testid="protein-sequence-tab"]:visible [data-testid="protein-residue-track"] [data-position]'
              )
              .allTextContents()
          ).join('')
        )
        .toBe('MKTW');
      observations.authorities = {
        old,
        declaredDna,
        classified,
        reference,
        link,
        moved,
        movedLink,
      };
    });
    const coldApp = await relaunchElectron(root, 'app', publicUrl);
    const cold = await prepareRelaunch(coldApp, root);
    cold.on('pageerror', (error) => errors.push(error.message));
    await expect
      .poll(async () =>
        (
          await cold
            .locator(
              '[data-testid="protein-sequence-tab"]:visible [data-testid="protein-residue-track"] [data-position]'
            )
            .allTextContents()
        ).join('')
      )
      .toBe('MKTW');
    expect(await binding(cold, movedPath)).toMatchObject({
      ...legacy,
      path: movedPath,
      type: 'protein',
    });
    expect(await binding(cold, dnaPath)).toMatchObject({ ...dna, type: 'sequence' });
    expect(await declarations(cold, legacy.entity_id)).toBe(1);
    expect([movedPath, dnaPath].map((path) => digest(readFileSync(path)))).toEqual(sourceHashes);
    expect(errors).toEqual([]);
    observations.sourceHashes = sourceHashes;
  } finally {
    await testInfo.attach(
      'FASTA native kind provenance',
      jsonAttachment({ observations, calls, errors }, 2)
    );
  }
});

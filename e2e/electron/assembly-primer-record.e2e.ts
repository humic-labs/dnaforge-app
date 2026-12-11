// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { SEQUENCE_PACKAGE_SCHEMA } from '../../apps/desktop/src/db/sequence-package-contract';
import { test, expect } from './electron-fixtures';
import { injectReadyAssembly } from './helpers/ready-assembly';
import { deleteLimsEntityProjection } from './helpers/lims-audit-oracle';
import { deletePrimerProjectionRows } from './helpers/search-native-fixture-oracles';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function finalizeDesignInPanel(page: Page, panelId: string): Promise<void> {
  const finalizeButton = page.locator(
    `[data-panel-content="${panelId}"] [data-testid="finalize-accepted-assembly"]`
  );
  await expect(finalizeButton).toBeVisible({ timeout: 20_000 });
  await expect(finalizeButton).toBeEnabled({ timeout: 20_000 });
  await finalizeButton.click();
}

async function waitForCommitCount(
  workspace: { git: (cmd: string) => string },
  baseHead: string,
  expected: number
): Promise<void> {
  await expect
    .poll(() => workspace.git(`rev-list --count ${baseHead}..HEAD`), { timeout: 30_000 })
    .toBe(String(expected));
}

async function waitForDesignTabMaturation(page: Page, designId: string): Promise<void> {
  await expect
    .poll(
      () => page.evaluate((id) => !window.__canvasStore.getState().findTab('design', id), designId),
      { timeout: 20_000 }
    )
    .toBe(true);
}

async function readPrimerRows(
  page: Page
): Promise<{ id: string; origin: string | null; sequence: string }[]> {
  return page.evaluate(async () => {
    const api = (window as unknown as DesktopTestWindow).electronAPI!;
    return (await api.db.select(`SELECT id, origin, sequence FROM primers`)) as {
      id: string;
      origin: string | null;
      sequence: string;
    }[];
  });
}

test.describe('assembly primer recording', () => {
  test('finalize records designed primers as assembly-sourced oligos in one commit', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);

    const { id: designId, panelId } = await injectReadyAssembly(
      page,
      'realAssemblyGibsonPcrPcr',
      workspace.dir
    );
    workspace.git('add .');
    workspace.git('commit -m "Save assembly draft fixture"');
    const headBefore = workspace.git('rev-parse HEAD');
    await finalizeDesignInPanel(page, panelId);
    await waitForCommitCount(workspace, headBefore, 1);

    await waitForDesignTabMaturation(page, designId);

    const primersDir = join(workspace.dir, 'primers');
    await expect
      .poll(() => (existsSync(primersDir) ? readdirSync(primersDir).length : 0), {
        timeout: 15_000,
      })
      .toBe(4);
    const primerFiles = readdirSync(primersDir).filter((f) => f.endsWith('.primer.json'));
    expect(primerFiles).toHaveLength(4);

    for (const file of primerFiles) {
      const artifact = JSON.parse(readFileSync(join(primersDir, file), 'utf8')) as {
        metadata: { source: string };
      };
      expect(artifact.metadata.source).toBe('assembly');
    }

    const assembliesDir = join(workspace.dir, 'assemblies');
    const packageDirs = readdirSync(assembliesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(packageDirs.length).toBeGreaterThanOrEqual(1);

    const packageRoot = join(assembliesDir, packageDirs[0]);
    const packageMembers = readdirSync(packageRoot);

    expect(packageMembers.some((f) => f.endsWith('.gb'))).toBe(true);

    expect(existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);

    expect(readdirSync(assembliesDir).filter((f) => f.endsWith('.gb'))).toHaveLength(0);

    const record = JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8'));
    expect(record.schema).toBe(SEQUENCE_PACKAGE_SCHEMA);
    expect(record.assembly?.accepted?.artifacts?.productGenBankPath).not.toMatch(/^\//);
    expect(record.entity.schema).toMatchObject({
      schemaRevisionId: 'schema-entity-plasmid-v2',
      name: 'plasmid',
      baseKind: 'sequence',
      version: 2,
    });
    const productEntity = await page.evaluate(
      (id) => window.electronAPI.lims.queryEntities({ id }),
      record.id as string
    );
    expect(productEntity).toHaveLength(1);
    expect(productEntity[0].schemaRevisionId).toBe('schema-entity-plasmid-v2');
    expect(productEntity[0].kind).toBe('plasmid');

    const savedOwners = await page.evaluate(
      (id) =>
        window.electronAPI.db.select(
          `SELECT c.id,c.type,c.storage_type,c.workspace_id AS catalog_workspace_id,
            f.workspace_id AS file_workspace_id,f.file_kind,f.path,f.status
           FROM catalog_entities c LEFT JOIN catalog_entity_files f
             ON f.entity_id=c.id AND f.status='current'
           WHERE c.id=?`,
          [id]
        ),
      record.id as string
    );
    await test
      .info()
      .attach(
        'finalized-sequence-saved-owner',
        jsonAttachment({ entity: productEntity[0], savedOwners }, 2)
      );
    expect(savedOwners).toEqual([
      expect.objectContaining({
        id: record.id,
        type: 'sequence',
        storage_type: 'file',
        catalog_workspace_id: productEntity[0].workspaceId,
        file_workspace_id: productEntity[0].workspaceId,
        file_kind: 'waypoint-sequence',
        path: packageRoot,
        status: 'current',
      }),
    ]);

    const registry = await page.evaluate(async () => {
      const api = (window as unknown as DesktopTestWindow).electronAPI!;
      const primers = (await api.db.select(`SELECT id, origin FROM primers`)) as {
        id: string;
        origin: string | null;
      }[];
      const oligos = await window.electronAPI.lims.queryEntities({ kind: 'oligo' });
      return {
        primers,
        oligoSources: oligos.map((oligo) => (oligo.fields.source as string | undefined) ?? null),
      };
    });
    expect(registry.primers).toHaveLength(4);
    for (const primer of registry.primers) expect(primer.origin).toBe('assembly');
    expect(registry.oligoSources).toHaveLength(4);
    for (const source of registry.oligoSources) expect(source).toBe('assembly');

    const assemblyUnion = await page.evaluate(
      async (ids: string[]) => {
        const api = (window as unknown as DesktopTestWindow).electronAPI!;
        if (typeof api.lims?.getAllPrimers !== 'function') {
          throw new Error('lims:getAllPrimers IPC missing — cannot verify library visibility');
        }
        const rows = (await api.lims.getAllPrimers()) as {
          id: string;
          origin: string | null;
          limsEntityId: string | null;
        }[];
        const idSet = new Set(ids);
        const ours = rows.filter(
          (r) => idSet.has(r.id) || (r.limsEntityId != null && idSet.has(r.limsEntityId))
        );
        return { total: ours.length, assembly: ours.filter((r) => r.origin === 'assembly').length };
      },
      registry.primers.map((p) => p.id)
    );
    expect(assemblyUnion.total).toBeGreaterThanOrEqual(4);
    expect(assemblyUnion.assembly).toBe(assemblyUnion.total);

    const commitsSince = workspace.git(`rev-list --count ${headBefore}..HEAD`);
    expect(commitsSince).toBe('1');
    const committedFiles = workspace
      .git('show --name-only --format= HEAD')
      .split('\n')
      .filter(Boolean);

    const committedPrimerFiles = committedFiles.filter((f) => f.startsWith('primers/'));
    expect(committedPrimerFiles).toHaveLength(4);

    expect(committedFiles.some((f) => f.startsWith('assemblies/') && f.endsWith('.gb'))).toBe(true);

    expect(
      committedFiles.some((f) => f.startsWith('assemblies/') && f.endsWith('/.forge/plasmid.json'))
    ).toBe(true);
    expect(committedFiles.filter((f) => f.startsWith('assemblies/')).length).toBeGreaterThanOrEqual(
      2
    );

    expect(committedFiles.some((f) => f.startsWith('.waypoint/lims/'))).toBe(true);

    const dirty = workspace.git('status --porcelain');
    expect(dirty).not.toContain('.primer.json');
    expect(dirty).not.toContain('.waypoint/lims/');
    expect(dirty).not.toContain('assemblies/');

    const primerIds = registry.primers.map((p) => p.id);
    for (const id of primerIds) {
      expect(await deleteLimsEntityProjection(electronApp, id)).toBe(1);
    }
    expect(await deletePrimerProjectionRows(electronApp, workspace.dir, primerIds)).toMatchObject({
      primers: primerIds.length,
    });

    await page.evaluate(
      ({ workspaceRoot }) => {
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', {
            detail: { workspaceRoot, path: `${workspaceRoot}/primers` },
          })
        );
      },
      { workspaceRoot: workspace.dir }
    );

    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const api = (window as unknown as DesktopTestWindow).electronAPI!;
            const rows = (await api.db.select(`SELECT origin FROM primers`)) as {
              origin: string | null;
            }[];
            const oligos = await window.electronAPI.lims.queryEntities({ kind: 'oligo' });
            return {
              count: rows.length,
              allAssembly: rows.length > 0 && rows.every((r) => r.origin === 'assembly'),
              oligos: oligos.length,
              allOligosAssembly:
                oligos.length > 0 && oligos.every((oligo) => oligo.fields.source === 'assembly'),
            };
          }),
        { timeout: 20_000 }
      )
      .toEqual({ count: 4, allAssembly: true, oligos: 4, allOligosAssembly: true });
  });

  test('two different assemblies into one workspace both fully record in separate commits (RT1)', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(150_000);
    const primersDir = join(workspace.dir, 'primers');
    const countPrimerFiles = () =>
      existsSync(primersDir)
        ? readdirSync(primersDir).filter((f) => f.endsWith('.primer.json')).length
        : 0;

    const first = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcr', workspace.dir);
    workspace.git('add .');
    workspace.git('commit -m "Save first assembly draft fixture"');
    const rootHead = workspace.git('rev-parse HEAD');
    await finalizeDesignInPanel(page, first.panelId);
    await waitForCommitCount(workspace, rootHead, 1);

    await waitForDesignTabMaturation(page, first.id);
    const firstFinalHead = workspace.git('rev-parse HEAD');
    expect(workspace.git('status --porcelain')).toBe('');
    expect(countPrimerFiles()).toBe(4);

    const second = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcrSpacer', workspace.dir);
    workspace.git('add .');
    workspace.git('commit -m "Save second assembly draft fixture"');
    const secondDraftHead = workspace.git('rev-parse HEAD');
    await finalizeDesignInPanel(page, second.panelId);
    await waitForCommitCount(workspace, secondDraftHead, 1);
    expect(countPrimerFiles()).toBe(8);

    const rows = await readPrimerRows(page);
    expect(rows).toHaveLength(8);
    for (const row of rows) expect(row.origin).toBe('assembly');

    expect(new Set(rows.map((r) => r.sequence)).size).toBe(8);

    expect(workspace.git(`rev-list --count ${rootHead}..${firstFinalHead}`)).toBe('1');
    expect(workspace.git(`rev-list --count ${secondDraftHead}..HEAD`)).toBe('1');
    expect(workspace.git(`rev-list --count ${rootHead}..HEAD`)).toBe('3');
    const head = workspace.git('show --name-only --format= HEAD').split('\n').filter(Boolean);
    const prev = workspace
      .git(`show --name-only --format= ${firstFinalHead}`)
      .split('\n')
      .filter(Boolean);
    const headPrimers = head.filter((f) => f.startsWith('primers/'));
    const prevPrimers = prev.filter((f) => f.startsWith('primers/'));
    expect(headPrimers).toHaveLength(4);
    expect(prevPrimers).toHaveLength(4);

    expect(headPrimers.some((f) => prevPrimers.includes(f))).toBe(false);

    const dirty = workspace.git('status --porcelain');
    expect(dirty).not.toContain('.primer.json');
    expect(dirty).not.toContain('assemblies/');
    expect(dirty).not.toContain('.waypoint/lims/');
  });
});

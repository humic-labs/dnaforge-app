// @electron-lane linux
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ElectronApplication, Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { expect, test } from './electron-fixtures';
import { WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE } from '../../apps/desktop/src/shared/workspace-sync-errors';
import {
  ENTITY_ARTIFACT_CURRENT_SCHEMA,
  parseEntityArtifact,
} from '../../apps/desktop/src/shared/entity-artifact';
import {
  deleteLimsEntityProjection,
  deleteLimsEntityProjectionGraph,
} from './helpers/lims-audit-oracle';
import { createDevMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  applyImport,
  collectLimsRuntimeFailures,
  openImportWizard,
  openLimsRegistry,
  proceedPastDestination,
} from './lims-shared';
import { listAllTools } from './helpers/mcp-tool-list';
import type { InstalledMainTestGlobals } from '../../apps/desktop/src/main/test-bridge';

type ProteinProjection = {
  id: string;
  name: string;
  kind: string;
  registryId?: string | null;
  workspaceId?: number | null;
  tombstone?: boolean;
  fields: {
    artifact?: { relativePath?: string };
    sequence?: { mode?: string; aminoAcids?: string; length?: number; contentHash?: string };
  };
};

type ProteinArtifact = {
  schema: string;
  id: string;
  kind: string;
  name: string;
  fields: {
    artifact?: { relativePath?: string };
    sequence?: { mode?: string; aminoAcids?: string; length?: number; contentHash?: string };
  };
};

type OligoProjection = {
  id: string;
  name: string;
  kind: 'oligo' | 'rna_oligo';
  fields: { artifact?: { relativePath?: string } };
};

type OligoArtifact = {
  schema: string;
  id: string;
  name: string;
  sequence: { bases: string };
  oligo?: { vendor: string; orderType: 'dna' | 'rna'; notation: string };
  registry: { kind: string };
  file: { workspaceRelativePath: string };
};

type ImportSetManifest = {
  schema: string;
  source: { type?: string; name?: string; snapshotRelativePath?: string };
  partitions: Array<{
    forcedKind?: string;
    members: Array<{ entityId?: string; entityKind?: string; artifactRelativePath?: string }>;
  }>;
  presentation?: unknown;
};

type CreateProteinToolResult = {
  changed: true;
  proteinId: string;
  name: string;
  sequenceLength: number;
  artifactPath: string;
  registryEntityId: string;
  gitCommitted: boolean;
};

type ImportEntitiesToolResult = {
  changed: boolean;
  entityType: 'dna_oligo' | 'rna_oligo' | 'protein';
  imported: number;
  skipped: number;
  failed: number;
  artifactPaths: string[];
  importSet: { id: string; manifestRelativePath: string } | null;
};

const REAL_PROTEINS = {
  gfp: {
    accession: 'P42212',
    entryName: 'GFP_AEQVI',
    sequence:
      'MSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPTLVTTFSYGVQCFSRYPDHMKQHDFFKSAMPEGYVQERTIFFKDDGNYKTRAEVKFEGDTLVNRIELKGIDFKEDGNILGHKLEYNYNSHNVYIMADKQKNGIKVNFKIRHNIEDGSVQLADHYQQNTPIGDGPVLLPDNHYLSTQSALSKDPNEKRDHMVLLEFVTAAGITHGMDELYK',
  },
  l28: {
    accession: 'P0A7M2',
    entryName: 'RL28_ECOLI',
    sequence: 'MSRVCQVTGKRPVTGNNRSHALNATKRRFLPNLHSHRFWVESEKRFVTLRVSAKGMRVIDKKGIDTVLAELRARGEKY',
  },
  l29: {
    accession: 'P0A7M6',
    entryName: 'RL29_ECOLI',
    sequence: 'MKAKELREKSVEELNTELLNLLREQFNLRMQAASGQLQQSHLLKQVRRDVARVKTLLNEKAGA',
  },
  l25: {
    accession: '4V6L:VA',
    entryName: 'RL25_ECOLI',
    sequence:
      'MFTINAEVRKEQGKGASRRLRAANKFPAIIYGGKEAPLAIELDHDKVMNMQAKAEFYSEVLTIVVDGKEIKVKAQDVQRHPYKPKLQHIDFVRA',
  },
  l27: {
    accession: '4V6L:WA',
    entryName: 'RL27_ECOLI',
    sequence:
      'MAHKKAGGSTRNGRDSEAKRLGVKRFGGESVLAGSIIVRQRGTKFHAGANVGCGRDHTLFAKADGKVKFEVKGPKNRKFISIEAE',
  },
  s18: {
    accession: '4V6L:V',
    entryName: 'RS18_ECOLI',
    sequence: 'MARYFRRRKFCRFTAEGVQEIDYKDIATLKNYITESGKIVPSRITGTRAKYQRQLARAIKRARYLSLLPYTDRHQ',
  },
  s20: {
    accession: '4V6L:DA',
    entryName: 'RS20_ECOLI',
    sequence:
      'MANIKSAKKRAIQSEKARKHNASRRSMMRTFIKKVYAAIEAGDKAAAQKAFNEMQPIVDRQAAKGLIHKNKAARHKANLTAQINKLA',
  },
  s21: {
    accession: '4V6L:Y',
    entryName: 'RS21_ECOLI',
    sequence: 'MPVIKVRENEPFDVALRRFKRSCEKAGVLAEVRRREFYEKPTTERKRAKASAVKRHAKKLARENARRTRLY',
  },
} as const;

function proteinWorkbookBuffer(
  rows: readonly (readonly string[])[],
  bookType: 'biff8' | 'xlsx'
): Buffer {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows.map((row) => [...row]));
  XLSX.utils.book_append_sheet(workbook, sheet, 'Proteins');
  return XLSX.write(workbook, { type: 'buffer', bookType }) as Buffer;
}

async function openProteinAction(page: Page, action: 'Create' | 'Import'): Promise<void> {
  const picker = await openRootAddPicker(page);
  await picker.getByRole('menuitem', { name: 'Proteins' }).click();
  await page
    .getByRole('menu', { name: 'Proteins actions' })
    .getByRole('menuitem', { name: action })
    .click();
}

async function openProteinImport(page: Page): Promise<void> {
  await openProteinAction(page, 'Import');
  await expect(page.getByTestId('lims-import-wizard')).toBeVisible();
  await expect(page.getByTestId('lims-import-wizard')).toContainText('Import proteins');
}

async function importProteinFile(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
  expectedNames: readonly string[]
): Promise<void> {
  const expectedCount = expectedNames.length;
  await openProteinImport(page);
  await page.getByTestId('lims-import-drop-input').setInputFiles(file);
  await expect(page.getByTestId('lims-import-plan-overlay')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('lims-import-status-line')).toContainText(
    new RegExp(`${expectedCount} (?:protein${expectedCount === 1 ? '' : 's'}|new)`)
  );
  await applyImport(page, `Add ${expectedCount} protein${expectedCount === 1 ? '' : 's'}`);
  await expect
    .poll(
      async () => {
        let rows: ProteinProjection[];
        try {
          rows = await proteinRows(page);
        } catch (error) {
          if (String(error).includes(WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE)) return null;
          throw error;
        }
        const names = new Set(rows.map((row) => row.name));
        return expectedNames.every((name) => names.has(name));
      },
      { timeout: 20_000 }
    )
    .toBe(true);
}

async function proteinRows(page: Page, nameLike?: string): Promise<ProteinProjection[]> {
  return page.evaluate(
    async (name) =>
      (await window.electronAPI.lims.queryEntities({
        kind: 'protein',
        ...(name ? { nameLike: name } : {}),
        limit: 100,
      })) as ProteinProjection[],
    nameLike
  );
}

async function oligoRows(
  page: Page,
  kind: 'oligo' | 'rna_oligo',
  nameLike?: string
): Promise<OligoProjection[]> {
  return page.evaluate(
    async ({ entityKind, name }) =>
      (await window.electronAPI.lims.queryEntities({
        kind: entityKind,
        ...(name ? { nameLike: name } : {}),
        limit: 100,
      })) as OligoProjection[],
    { entityKind: kind, name: nameLike }
  );
}

function readOligoArtifact(workspaceRoot: string, row: OligoProjection): OligoArtifact {
  const relativePath = row.fields.artifact?.relativePath;
  if (!relativePath) throw new Error(`Oligo ${row.id} has no package path.`);
  return JSON.parse(readFileSync(join(workspaceRoot, relativePath), 'utf8')) as OligoArtifact;
}

function readProteinArtifact(workspaceRoot: string, row: ProteinProjection): ProteinArtifact {
  const relativePath = row.fields.artifact?.relativePath;
  if (!relativePath) throw new Error(`Protein ${row.id} has no package path.`);
  return JSON.parse(readFileSync(join(workspaceRoot, relativePath), 'utf8')) as ProteinArtifact;
}

function assertPortableProteinPackage(
  workspaceRoot: string,
  row: ProteinProjection,
  expectedSequence: string
): void {
  const relativePath = row.fields.artifact?.relativePath;
  expect(relativePath).toMatch(/\.entity\.json$/);
  if (!relativePath) throw new Error(`Protein ${row.id} has no package path.`);
  expect(existsSync(join(workspaceRoot, relativePath))).toBe(true);
  const artifact = parseEntityArtifact(readFileSync(join(workspaceRoot, relativePath), 'utf8'));
  expect(artifact).toMatchObject({
    id: row.id,
    kind: 'protein',
    name: row.name,
    fields: {
      sequence: {
        mode: 'inline',
        aminoAcids: expectedSequence,
        length: expectedSequence.length,
        contentHash: expect.stringMatching(/^sha256:/),
      },
    },
  });
}

async function sidecarConnection(
  page: Page,
  electronApp: ElectronApplication
): Promise<{ apiUrl: string; sessionToken: string }> {
  const apiUrl = await page.evaluate(() => window.electronAPI?.config?.getApiUrl?.());
  const sessionToken = await electronApp.evaluate(() => {
    const bridge = (globalThis as Partial<InstalledMainTestGlobals>).__waypointTest;
    return bridge?.getSidecarSessionState().token ?? null;
  });
  if (!apiUrl || !sessionToken) throw new Error('E2E-2242 sidecar connection is unavailable.');
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`);
          return response.ok ? 'ok' : `http-${response.status}`;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { timeout: 45_000, intervals: [250, 500, 1_000] }
    )
    .toBe('ok');
  return { apiUrl, sessionToken };
}

async function callCreateProtein(
  client: Client,
  input: Record<string, unknown>
): Promise<CreateProteinToolResult> {
  const response = await client.callTool({ name: 'create_protein', arguments: input });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: CreateProteinToolResult } })
    .structuredContent.result;
}

async function callImportEntities(
  client: Client,
  input: Record<string, unknown>
): Promise<ImportEntitiesToolResult> {
  const response = await client.callTool({ name: 'import_entities', arguments: input });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: ImportEntitiesToolResult } })
    .structuredContent.result;
}

test.describe('protein create/import authority', () => {
  test('a missing authoritative protein package retains its Registry record without exposing an error', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(60_000);
    const failures = collectLimsRuntimeFailures(page);
    const proteinName = 'Missing authority recovery protein';

    await openProteinAction(page, 'Create');
    const creationTab = page.getByTestId('protein-creation-tab');
    await creationTab.getByTestId('protein-draft-name').fill(proteinName);
    await creationTab.getByTestId('protein-draft-sequence').fill('MPEPTIDE');
    await creationTab.getByTestId('protein-draft-save').click();
    await expect(page.getByTestId('protein-sequence-tab')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => proteinRows(page, proteinName)).toHaveLength(1);

    const projection = (await proteinRows(page, proteinName))[0];
    expect(projection.registryId).toEqual(expect.any(String));
    const relativePath = projection.fields.artifact?.relativePath;
    expect(relativePath).toMatch(/\.entity\.json$/);
    if (!relativePath) throw new Error('Protein projection did not retain its package locator.');
    const artifactPath = join(workspace.dir, relativePath);
    expect(existsSync(artifactPath)).toBe(true);
    unlinkSync(artifactPath);
    await page.evaluate(() => window.__test?.closeAllTabs?.());

    await openLimsRegistry(page);
    const compactSearch = page.getByTestId('lims-registry-compact-search');
    await compactSearch.fill(proteinName);
    const row = page.getByTestId(`lims-registry-compact-row-${projection.id}`);
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.click();

    await expect(page.getByTestId('lims-registry-search')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId(`lims-registry-row-${projection.id}`)).toBeVisible();
    await expect(page.getByTestId('protein-sequence-tab')).toHaveCount(0);
    await expect(page.getByTestId('protein-tab-missing-entity')).toHaveCount(0);
    await expect(page.getByTestId('protein-tab-missing-file')).toHaveCount(0);
    await expect(page.getByTestId('protein-tab-error')).toHaveCount(0);
    await expect(page.getByText('The authoritative protein package is not mounted.')).toHaveCount(
      0
    );
    await expect(
      page.getByText('This protein entity was deleted or archived and is no longer available.')
    ).toHaveCount(0);
    await expect.poll(() => proteinRows(page, proteinName)).toHaveLength(1);

    const retained = await page.evaluate(async (entityId) => {
      const [entity] = (await window.electronAPI.lims.queryEntities({
        id: entityId,
        includeArchived: true,
        limit: 1,
      })) as ProteinProjection[];
      return entity ?? null;
    }, projection.id);
    expect(retained).toMatchObject({
      id: projection.id,
      name: proteinName,
      kind: 'protein',
      registryId: projection.registryId,
      workspaceId: projection.workspaceId,
      tombstone: false,
    });
    expect(retained?.fields).toEqual(projection.fields);
    expect(failures).toEqual([]);
  });

  test('a restored protein tab is pruned without archiving its registered record', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(60_000);
    const failures = collectLimsRuntimeFailures(page);
    const proteinName = 'Missing restored protein authority';

    await openProteinAction(page, 'Create');
    const creationTab = page.getByTestId('protein-creation-tab');
    await creationTab.getByTestId('protein-draft-name').fill(proteinName);
    await creationTab.getByTestId('protein-draft-sequence').fill('MPEPTIDE');
    await creationTab.getByTestId('protein-draft-save').click();
    await expect(page.getByTestId('protein-sequence-tab')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => proteinRows(page, proteinName)).toHaveLength(1);

    const projection = (await proteinRows(page, proteinName))[0];
    expect(projection.registryId).toEqual(expect.any(String));
    const relativePath = projection.fields.artifact?.relativePath;
    expect(relativePath).toMatch(/\.entity\.json$/);
    if (!relativePath) throw new Error('Protein projection did not retain its package locator.');
    await expect
      .poll(() =>
        page.evaluate(
          (entityId) =>
            localStorage.getItem('waypoint-desktop-canvas')?.includes(entityId) ?? false,
          projection.id
        )
      )
      .toBe(true);
    unlinkSync(join(workspace.dir, relativePath));

    await page.reload();
    await page.getByTestId('files-button').waitFor({ state: 'visible', timeout: 20_000 });
    await expect
      .poll(() =>
        page.evaluate((entityId) => {
          const state = window.__canvasStore.getState();
          return Object.values(state.panels).some((panel) =>
            panel.tabs.some((tab) => tab.type === 'protein' && tab.entityId === entityId)
          );
        }, projection.id)
      )
      .toBe(false);
    await expect(page.getByTestId('protein-sequence-tab')).toHaveCount(0);
    await expect(page.getByTestId('protein-tab-missing-entity')).toHaveCount(0);
    await expect(page.getByTestId('protein-tab-missing-file')).toHaveCount(0);
    await expect(page.getByTestId('protein-tab-error')).toHaveCount(0);
    await expect(page.getByText('The authoritative protein package is not mounted.')).toHaveCount(
      0
    );
    await expect(
      page.getByText('This protein entity was deleted or archived and is no longer available.')
    ).toHaveCount(0);
    await expect.poll(() => proteinRows(page, proteinName)).toHaveLength(1);

    const retained = await page.evaluate(async (entityId) => {
      const [entity] = (await window.electronAPI.lims.queryEntities({
        id: entityId,
        includeArchived: true,
        limit: 1,
      })) as ProteinProjection[];
      return entity ?? null;
    }, projection.id);
    expect(retained).toMatchObject({
      id: projection.id,
      name: proteinName,
      kind: 'protein',
      registryId: projection.registryId,
      workspaceId: projection.workspaceId,
      tombstone: false,
    });
    expect(retained?.fields).toEqual(projection.fields);
    expect(failures).toEqual([]);
  });

  test('a scratch protein keeps its scientific draft through Metadata and reopens with the same identity', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(60_000);
    let proteinName = 'Editable protein';

    await openProteinAction(page, 'Create');
    const creationTab = page.getByTestId('protein-creation-tab');
    await creationTab.getByTestId('protein-draft-name').fill(proteinName);
    await creationTab.getByTestId('protein-draft-sequence').fill('MPEPTIDE');
    await creationTab.getByTestId('protein-draft-save').click();

    const proteinTab = page.getByTestId('protein-sequence-tab');
    await expect(proteinTab).toBeVisible({ timeout: 20_000 });
    await proteinTab.getByTestId('protein-edit-sequence').click();
    const sequenceEditor = proteinTab.getByRole('textbox', { name: 'Amino-acid sequence' });
    await sequenceEditor.fill('MPEPTIDEAC');
    await expect.poll(() => proteinRows(page, proteinName)).toHaveLength(1);
    const original = (await proteinRows(page, proteinName))[0];
    await page
      .locator('[role="tab"][data-tab-label="Editable protein"]')
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Metadata', exact: true }).click();
    const metadata = page.getByTestId('entity-details-panel');
    await metadata.getByRole('button', { name: 'Edit Name', exact: true }).click();
    proteinName = 'Metadata-renamed protein';
    await metadata.getByRole('textbox', { name: 'Name', exact: true }).fill(proteinName);
    await metadata.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect(metadata).toHaveAttribute('data-editing', 'false');
    await expect(sequenceEditor).toHaveValue('MPEPTIDEAC');
    await expect(proteinTab).toContainText(proteinName);
    await expect(
      page.locator('[role="tab"][data-tab-label="Metadata-renamed protein"]')
    ).toBeVisible();
    await metadata.getByRole('button', { name: 'Show in Registry', exact: true }).click();
    await expect(page.getByTestId(`lims-registry-row-${original.id}`)).toBeVisible();
    await expect(
      page
        .getByTestId('lims-registry-preview')
        .getByRole('button', { name: 'Edit Name', exact: true })
    ).toHaveText(proteinName);
    await page.getByTestId('lims-registry-collapse').click();
    await metadata.getByRole('button', { name: 'Close metadata', exact: true }).click();
    await proteinTab.getByTestId('protein-save-sequence').click();

    await expect(proteinTab.getByTestId('protein-sequence-editor')).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(proteinTab).toContainText('10 aa');
    await expect.poll(() => proteinRows(page, proteinName)).toHaveLength(1);
    const projection = (await proteinRows(page, proteinName))[0];
    assertPortableProteinPackage(workspace.dir, projection, 'MPEPTIDEAC');
    expect(readProteinArtifact(workspace.dir, projection).schema).toBe(
      ENTITY_ARTIFACT_CURRENT_SCHEMA
    );

    const relativePath = projection.fields.artifact?.relativePath;
    if (!relativePath) throw new Error('Edited protein projection has no package path.');
    await page.evaluate(() => window.__test?.closeAllTabs?.());
    await expect(proteinTab).toHaveCount(0);

    await page.getByTestId('files-button').click();
    const projectTree = page.getByRole('tree', { name: 'Project files', exact: true });
    await expect(projectTree).toBeVisible();
    const projectRoot = projectTree.locator(`[data-entry-path=${JSON.stringify(workspace.dir)}]`);
    if ((await projectRoot.getAttribute('aria-expanded')) === 'false') await projectRoot.click();
    await page
      .locator(`[data-testid="file-tree-item"][data-entry-name="${relativePath.split('/').pop()}"]`)
      .dblclick();
    await expect(proteinTab).toBeVisible({ timeout: 20_000 });
    await expect(proteinTab).toContainText('10 aa');
    await expect(proteinTab.getByTestId('protein-residue-track')).toContainText('MPEPTIDEAC');
    expect((await proteinRows(page, proteinName))[0]?.id).toBe(projection.id);
  });

  test('real FASTA, multi-FASTA, CSV, TSV, XLS, XLSX, and MCP imports write one protein package model that rebuilds Registry', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const failures = collectLimsRuntimeFailures(page);

    await openProteinAction(page, 'Create');
    const creationTab = page.getByTestId('protein-creation-tab');
    await expect(creationTab).toBeVisible();
    await creationTab.getByTestId('protein-draft-name').fill('Scratch protein');
    await creationTab.getByTestId('protein-draft-sequence').fill('MKKIGYSARX*');
    await creationTab.getByTestId('protein-draft-save').click();
    await expect(creationTab).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId('protein-sequence-tab')).toBeVisible({ timeout: 20_000 });

    await expect.poll(() => proteinRows(page, 'Scratch protein')).toHaveLength(1);
    const scratch = (await proteinRows(page, 'Scratch protein'))[0];
    assertPortableProteinPackage(workspace.dir, scratch, 'MKKIGYSARX*');
    expect(workspace.git('log -1 --format=%s')).toBe('Add protein Scratch protein');
    await page.evaluate(async (workspaceRoot) => {
      const waitForReconcileIdle = window.__test?.waitForWorkspaceReconcileIdle;
      if (!waitForReconcileIdle) throw new Error('The reconcile idle test bridge is unavailable.');
      await waitForReconcileIdle(workspaceRoot);
    }, workspace.dir);

    expect(await deleteLimsEntityProjection(electronApp, scratch.id)).toBe(1);
    await expect.poll(() => proteinRows(page, 'Scratch protein')).toHaveLength(0);
    await page.evaluate((workspaceRoot) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot },
        })
      );
    }, workspace.dir);
    await expect
      .poll(() => proteinRows(page, 'Scratch protein'), { timeout: 20_000 })
      .toHaveLength(1);
    assertPortableProteinPackage(
      workspace.dir,
      (await proteinRows(page, 'Scratch protein'))[0],
      'MKKIGYSARX*'
    );

    const connection = await sidecarConnection(page, electronApp);
    writeFileSync(
      join(workspace.dir, 'agent-protein-import.csv'),
      [
        'Name,Sequence,Organism,Accession',
        `MCP ${REAL_PROTEINS.l25.accession} ${REAL_PROTEINS.l25.entryName},${REAL_PROTEINS.l25.sequence},Escherichia coli,${REAL_PROTEINS.l25.accession}`,
        '',
      ].join('\n')
    );
    writeFileSync(
      join(workspace.dir, 'agent-dna-oligos.csv'),
      'Name,Sequence\nAgent DNA oligo,/5Phos/ACGTACGTAC\n'
    );
    writeFileSync(
      join(workspace.dir, 'agent-rna-oligos.csv'),
      'Name,Sequence\nAgent RNA oligo,/5Phos/rArCrGrUrArCrGrUrArC\n'
    );
    const mcpClient = new Client({ name: 'e2e2242-protein-authority', version: '0.0.0' });
    await mcpClient.connect(
      createDevMcpStdioTransport({
        apiUrl: connection.apiUrl,
        sessionToken: connection.sessionToken,
        agentIdentity: 'e2e2242-protein-authority-e2e',
        capabilities: ['read-workspace', 'create-entity'],
      })
    );
    try {
      const toolNames = (await listAllTools(mcpClient)).tools.map((tool) => tool.name);
      expect(toolNames).toContain('create_protein');
      expect(toolNames).toContain('import_entities');
      const created = await callCreateProtein(mcpClient, {
        name: 'Agent protein',
        sequence: 'mpep tide x*',
        destinationPath: 'agent-proteins',
      });
      expect(created).toMatchObject({
        changed: true,
        name: 'Agent protein',
        sequenceLength: 10,
        registryEntityId: created.proteinId,
        gitCommitted: true,
      });
      expect(created.artifactPath).toMatch(/^agent-proteins\/.+\.entity\.json$/);
      await expect.poll(() => proteinRows(page, 'Agent protein')).toHaveLength(1);
      assertPortableProteinPackage(
        workspace.dir,
        (await proteinRows(page, 'Agent protein'))[0],
        'MPEPTIDEX*'
      );
      const importedByAgent = await callImportEntities(mcpClient, {
        sourcePath: 'agent-protein-import.csv',
        entityType: 'protein',
        destinationPath: 'agent-proteins',
      });
      expect(importedByAgent).toMatchObject({
        changed: true,
        entityType: 'protein',
        imported: 1,
        skipped: 0,
        failed: 0,
        importSet: { id: expect.stringMatching(/^import-set-/) },
      });
      expect(importedByAgent.artifactPaths).toHaveLength(1);
      const mcpImportedName = `MCP ${REAL_PROTEINS.l25.accession} ${REAL_PROTEINS.l25.entryName}`;
      await expect.poll(() => proteinRows(page, mcpImportedName)).toHaveLength(1);
      assertPortableProteinPackage(
        workspace.dir,
        (await proteinRows(page, mcpImportedName))[0],
        REAL_PROTEINS.l25.sequence
      );

      const deniedOligoImport = await mcpClient.callTool({
        name: 'import_entities',
        arguments: {
          sourcePath: 'agent-dna-oligos.csv',
          entityType: 'dna_oligo',
          destinationPath: 'denied-oligos',
        },
      });
      expect(deniedOligoImport.isError).toBe(true);
      expect(JSON.stringify(deniedOligoImport)).toMatch(/INSUFFICIENT_SCOPE/);
      expect(existsSync(join(workspace.dir, 'denied-oligos'))).toBe(false);
    } finally {
      await mcpClient.close();
    }

    const oligoClient = new Client({ name: 'e2e2242-oligo-import', version: '0.0.0' });
    await oligoClient.connect(
      createDevMcpStdioTransport({
        apiUrl: connection.apiUrl,
        sessionToken: connection.sessionToken,
        agentIdentity: 'e2e2242-oligo-import-e2e',
        capabilities: ['read-workspace', 'create-entity', 'edit-primers'],
      })
    );
    try {
      const importedDna = await callImportEntities(oligoClient, {
        sourcePath: 'agent-dna-oligos.csv',
        entityType: 'dna_oligo',
        destinationPath: 'agent-oligos',
      });
      const importedRna = await callImportEntities(oligoClient, {
        sourcePath: 'agent-rna-oligos.csv',
        entityType: 'rna_oligo',
        destinationPath: 'agent-oligos',
      });
      expect(importedDna).toMatchObject({
        changed: true,
        entityType: 'dna_oligo',
        imported: 1,
        failed: 0,
        importSet: { id: expect.stringMatching(/^import-set-/) },
      });
      expect(importedRna).toMatchObject({
        changed: true,
        entityType: 'rna_oligo',
        imported: 1,
        failed: 0,
        importSet: { id: expect.stringMatching(/^import-set-/) },
      });
      await expect.poll(() => oligoRows(page, 'oligo', 'Agent DNA oligo')).toHaveLength(1);
      await expect.poll(() => oligoRows(page, 'rna_oligo', 'Agent RNA oligo')).toHaveLength(1);
      expect(
        readOligoArtifact(workspace.dir, (await oligoRows(page, 'oligo', 'Agent DNA oligo'))[0])
      ).toMatchObject({
        sequence: { bases: 'ACGTACGTAC' },
        oligo: { vendor: 'idt', notation: '/5Phos/ACGTACGTAC' },
      });
      expect(
        readOligoArtifact(workspace.dir, (await oligoRows(page, 'rna_oligo', 'Agent RNA oligo'))[0])
      ).toMatchObject({
        sequence: { bases: 'ACGUACGUAC' },
        oligo: {
          vendor: 'idt',
          orderType: 'rna',
          notation: '/5Phos/rArCrGrUrArCrGrUrArC',
        },
      });
    } finally {
      await oligoClient.close();
    }

    await importProteinFile(
      page,
      {
        name: 'single-real-protein.fasta',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          `>sp|${REAL_PROTEINS.gfp.accession}|${REAL_PROTEINS.gfp.entryName} Green fluorescent protein OS=Aequorea victoria\n${REAL_PROTEINS.gfp.sequence}\n`
        ),
      },
      [`sp|${REAL_PROTEINS.gfp.accession}|${REAL_PROTEINS.gfp.entryName}`]
    );

    await importProteinFile(
      page,
      {
        name: 'multi-real-proteins.faa',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          [
            `>sp|${REAL_PROTEINS.l28.accession}|${REAL_PROTEINS.l28.entryName} Large ribosomal subunit protein bL28 OS=Escherichia coli (strain K12)`,
            REAL_PROTEINS.l28.sequence,
            `>sp|${REAL_PROTEINS.l29.accession}|${REAL_PROTEINS.l29.entryName} Large ribosomal subunit protein uL29 OS=Escherichia coli (strain K12)`,
            REAL_PROTEINS.l29.sequence,
            '',
          ].join('\n')
        ),
      },
      [
        `sp|${REAL_PROTEINS.l28.accession}|${REAL_PROTEINS.l28.entryName}`,
        `sp|${REAL_PROTEINS.l29.accession}|${REAL_PROTEINS.l29.entryName}`,
      ]
    );

    await importProteinFile(
      page,
      {
        name: 'real-protein.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          `Name,Sequence,Organism,Accession\nCSV ${REAL_PROTEINS.l27.accession} ${REAL_PROTEINS.l27.entryName},${REAL_PROTEINS.l27.sequence},Escherichia coli,${REAL_PROTEINS.l27.accession}\n`
        ),
      },
      [`CSV ${REAL_PROTEINS.l27.accession} ${REAL_PROTEINS.l27.entryName}`]
    );

    await importProteinFile(
      page,
      {
        name: 'real-protein.tsv',
        mimeType: 'text/tab-separated-values',
        buffer: Buffer.from(
          `Name\tSequence\tOrganism\tAccession\nTSV ${REAL_PROTEINS.s20.accession} ${REAL_PROTEINS.s20.entryName}\t${REAL_PROTEINS.s20.sequence}\tEscherichia coli\t${REAL_PROTEINS.s20.accession}\n`
        ),
      },
      [`TSV ${REAL_PROTEINS.s20.accession} ${REAL_PROTEINS.s20.entryName}`]
    );

    await importProteinFile(
      page,
      {
        name: 'real-protein.xls',
        mimeType: 'application/vnd.ms-excel',
        buffer: proteinWorkbookBuffer(
          [
            ['Name', 'Sequence', 'Organism', 'Accession'],
            [
              `XLS ${REAL_PROTEINS.s21.accession} ${REAL_PROTEINS.s21.entryName}`,
              REAL_PROTEINS.s21.sequence,
              'Escherichia coli',
              REAL_PROTEINS.s21.accession,
            ],
          ],
          'biff8'
        ),
      },
      [`XLS ${REAL_PROTEINS.s21.accession} ${REAL_PROTEINS.s21.entryName}`]
    );

    await importProteinFile(
      page,
      {
        name: 'real-protein.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: proteinWorkbookBuffer(
          [
            ['Name', 'Sequence', 'Organism', 'Accession'],
            [
              `XLSX ${REAL_PROTEINS.s18.accession} ${REAL_PROTEINS.s18.entryName}`,
              REAL_PROTEINS.s18.sequence,
              'Escherichia coli',
              REAL_PROTEINS.s18.accession,
            ],
          ],
          'xlsx'
        ),
      },
      [`XLSX ${REAL_PROTEINS.s18.accession} ${REAL_PROTEINS.s18.entryName}`]
    );

    const imported = await proteinRows(page);
    const expectedByName = new Map([
      ['Scratch protein', 'MKKIGYSARX*'],
      ['Agent protein', 'MPEPTIDEX*'],
      [
        `MCP ${REAL_PROTEINS.l25.accession} ${REAL_PROTEINS.l25.entryName}`,
        REAL_PROTEINS.l25.sequence,
      ],
      [
        `sp|${REAL_PROTEINS.gfp.accession}|${REAL_PROTEINS.gfp.entryName}`,
        REAL_PROTEINS.gfp.sequence,
      ],
      [
        `sp|${REAL_PROTEINS.l28.accession}|${REAL_PROTEINS.l28.entryName}`,
        REAL_PROTEINS.l28.sequence,
      ],
      [
        `sp|${REAL_PROTEINS.l29.accession}|${REAL_PROTEINS.l29.entryName}`,
        REAL_PROTEINS.l29.sequence,
      ],
      [
        `CSV ${REAL_PROTEINS.l27.accession} ${REAL_PROTEINS.l27.entryName}`,
        REAL_PROTEINS.l27.sequence,
      ],
      [
        `TSV ${REAL_PROTEINS.s20.accession} ${REAL_PROTEINS.s20.entryName}`,
        REAL_PROTEINS.s20.sequence,
      ],
      [
        `XLS ${REAL_PROTEINS.s21.accession} ${REAL_PROTEINS.s21.entryName}`,
        REAL_PROTEINS.s21.sequence,
      ],
      [
        `XLSX ${REAL_PROTEINS.s18.accession} ${REAL_PROTEINS.s18.entryName}`,
        REAL_PROTEINS.s18.sequence,
      ],
    ]);
    for (const row of imported) {
      const expected = expectedByName.get(row.name);
      if (expected) assertPortableProteinPackage(workspace.dir, row, expected);
    }
    expect(
      [...expectedByName.keys()].every((name) => imported.some((row) => row.name === name))
    ).toBe(true);

    const importSetRoot = join(workspace.dir, '.waypoint', 'import-sets');
    const manifests = readdirSync(importSetRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) =>
        JSON.parse(readFileSync(join(importSetRoot, entry.name, 'manifest.json'), 'utf8'))
      ) as ImportSetManifest[];
    const expectedImportSources = [
      'agent-dna-oligos.csv',
      'agent-protein-import.csv',
      'agent-rna-oligos.csv',
      'multi-real-proteins.faa',
      'real-protein.csv',
      'real-protein.tsv',
      'real-protein.xls',
      'real-protein.xlsx',
      'single-real-protein.fasta',
    ].sort();
    expect(manifests).toHaveLength(expectedImportSources.length);
    expect(manifests.map((manifest) => manifest.source.name).sort()).toEqual(expectedImportSources);
    for (const manifest of manifests) {
      expect(manifest.schema).toBe('dnaforge.import-set');
      expect(manifest.source.type).toBe('file');
      expect(manifest.source.snapshotRelativePath).toBeTruthy();
      if (!manifest.source.snapshotRelativePath) {
        throw new Error(
          `Import set for ${manifest.source.name ?? 'unknown source'} has no snapshot.`
        );
      }
      expect(existsSync(join(workspace.dir, manifest.source.snapshotRelativePath))).toBe(true);
      const members = manifest.partitions.flatMap((partition) => partition.members);
      if (manifest.source.name === 'agent-dna-oligos.csv') {
        expect(manifest.partitions.every((partition) => partition.forcedKind === 'oligo')).toBe(
          true
        );
        expect(members.every((member) => member.entityKind === 'oligo')).toBe(true);
      } else if (manifest.source.name === 'agent-rna-oligos.csv') {
        expect(manifest.partitions.every((partition) => partition.forcedKind === 'rna_oligo')).toBe(
          true
        );
        expect(members.every((member) => member.entityKind === 'rna_oligo')).toBe(true);
      } else {
        expect(manifest.partitions.every((partition) => partition.forcedKind === 'protein')).toBe(
          true
        );
        expect(
          members.every(
            (member) =>
              member.entityKind === 'protein' &&
              member.artifactRelativePath?.endsWith('.entity.json')
          )
        ).toBe(true);
      }
      expect(manifest).not.toHaveProperty('presentation');
    }
    expect(workspace.git('log --format=%s -12').match(/Import 1 primer/g)?.length ?? 0).toBe(2);
    const committedPaths = workspace.git('log -12 --name-only --format=');
    for (const row of imported) {
      const relativePath = row.fields.artifact?.relativePath;
      if (relativePath) expect(committedPaths).toContain(relativePath);
    }
    expect(workspace.git('status --porcelain').split('\n').sort()).toEqual([
      '?? agent-dna-oligos.csv',
      '?? agent-protein-import.csv',
      '?? agent-rna-oligos.csv',
    ]);

    const expectedRows = imported.filter((row) => expectedByName.has(row.name));
    expect(expectedRows).toHaveLength(expectedByName.size);
    await expect(
      deleteLimsEntityProjectionGraph(
        electronApp,
        expectedRows.map((row) => row.id)
      )
    ).resolves.toMatchObject({ entities: expectedRows.length });
    await page.evaluate((workspaceRoot) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot } })
      );
    }, workspace.dir);
    await expect
      .poll(
        async () => {
          const rebuiltById = new Map((await proteinRows(page)).map((row) => [row.id, row]));
          return expectedRows.filter((row) => rebuiltById.has(row.id)).length;
        },
        { timeout: 20_000 }
      )
      .toBe(expectedRows.length);
    const rebuiltById = new Map((await proteinRows(page)).map((row) => [row.id, row]));
    for (const original of expectedRows) {
      const rebuilt = rebuiltById.get(original.id);
      if (!rebuilt) throw new Error(`Protein ${original.id} did not rebuild from its package.`);
      assertPortableProteinPackage(workspace.dir, rebuilt, expectedByName.get(original.name)!);
    }
    expect(failures).toEqual([]);
  });

  test('nested DNA/RNA oligo imports preserve exact chemistry and rebuild Registry', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const failures = collectLimsRuntimeFailures(page);
    const nestedDestination = join(workspace.dir, 'orders', 'oligos');
    mkdirSync(nestedDestination, { recursive: true });
    await page.evaluate((workspaceRoot) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot } })
      );
    }, workspace.dir);

    const importIntoNestedDestination = async (
      kind: 'oligo' | 'rna_oligo',
      fileName: string,
      csv: string
    ): Promise<void> => {
      await openLimsRegistry(page);
      await openImportWizard(page, kind);
      await page.getByTestId('lims-import-drop-input').setInputFiles({
        name: fileName,
        mimeType: 'text/csv',
        buffer: Buffer.from(csv),
      });
      await proceedPastDestination(page);
      await page.getByTestId('lims-import-next').click();
      await expect(page.getByTestId('lims-import-step-destination')).toHaveAttribute(
        'data-active',
        'true'
      );
      const destinationTree = page.getByTestId('lims-import-destination-tree');
      const ordersRow = destinationTree.locator(
        `[data-testid="file-tree-item"][data-entry-path="${join(workspace.dir, 'orders')}"]`
      );
      await expect(ordersRow).toBeVisible({ timeout: 20_000 });
      if ((await ordersRow.getAttribute('aria-expanded')) !== 'true') await ordersRow.click();
      const nestedRow = destinationTree.locator(
        `[data-testid="file-tree-item"][data-entry-path="${nestedDestination}"]`
      );
      await expect(nestedRow).toBeVisible({ timeout: 20_000 });
      await nestedRow.click();
      await expect(page.getByTestId('lims-import-destination-current')).toContainText(
        nestedDestination
      );
      await applyImport(page);
      await expect(page.getByTestId('lims-import-wizard')).toHaveCount(0, { timeout: 20_000 });
    };

    await importIntoNestedDestination(
      'oligo',
      'chemistry-twins.csv',
      [
        'Name,Sequence',
        'Plain DNA twin,ACGTACGTAC',
        'Phosphorylated DNA twin,/5Phos/ACGTACGTAC',
      ].join('\n')
    );
    await expect.poll(() => oligoRows(page, 'oligo', 'DNA twin')).toHaveLength(2);
    await importIntoNestedDestination(
      'rna_oligo',
      'rna-orders.csv',
      'Name,Sequence\nModified RNA order,/5Phos/rArCrGrUrArCrGrUrArC\n'
    );
    await expect.poll(() => oligoRows(page, 'rna_oligo', 'Modified RNA order')).toHaveLength(1);

    const dnaRows = await oligoRows(page, 'oligo', 'DNA twin');
    const rnaRow = (await oligoRows(page, 'rna_oligo', 'Modified RNA order'))[0];
    expect(new Set(dnaRows.map((row) => row.id)).size).toBe(2);
    const artifacts = [
      ...dnaRows.map((row) => readOligoArtifact(workspace.dir, row)),
      readOligoArtifact(workspace.dir, rnaRow),
    ];
    expect(artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Plain DNA twin',
          sequence: expect.objectContaining({ bases: 'ACGTACGTAC' }),
        }),
        expect.objectContaining({
          name: 'Phosphorylated DNA twin',
          sequence: expect.objectContaining({ bases: 'ACGTACGTAC' }),
          oligo: expect.objectContaining({ vendor: 'idt', notation: '/5Phos/ACGTACGTAC' }),
        }),
        expect.objectContaining({
          name: 'Modified RNA order',
          sequence: expect.objectContaining({ bases: 'ACGUACGUAC' }),
          oligo: expect.objectContaining({
            vendor: 'idt',
            orderType: 'rna',
            notation: '/5Phos/rArCrGrUrArCrGrUrArC',
          }),
        }),
      ])
    );
    for (const artifact of artifacts) {
      expect(artifact.file.workspaceRelativePath).toMatch(/^orders\/oligos\/.*\.primer\.json$/);
      expect(existsSync(join(workspace.dir, artifact.file.workspaceRelativePath))).toBe(true);
    }

    const importSetRoot = join(workspace.dir, '.waypoint', 'import-sets');
    const manifests = readdirSync(importSetRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) =>
        JSON.parse(readFileSync(join(importSetRoot, entry.name, 'manifest.json'), 'utf8'))
      ) as ImportSetManifest[];
    expect(manifests).toHaveLength(2);
    expect(manifests.map((manifest) => manifest.source.name).sort()).toEqual([
      'chemistry-twins.csv',
      'rna-orders.csv',
    ]);
    expect(
      manifests
        .flatMap((manifest) => manifest.partitions)
        .flatMap((partition) => partition.members)
        .every((member) => member.artifactRelativePath?.startsWith('orders/oligos/'))
    ).toBe(true);
    const committedPaths = workspace.git('log -6 --name-only --format=');
    for (const artifact of artifacts) {
      expect(committedPaths).toContain(artifact.file.workspaceRelativePath);
    }
    expect(workspace.git('status --porcelain')).toBe('');

    const expectedRows = [...dnaRows, rnaRow];
    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    for (const original of expectedRows) {
      await expect
        .poll(() => oligoRows(page, original.kind, original.name))
        .toEqual([expect.objectContaining({ id: original.id })]);
    }
    await expect(
      deleteLimsEntityProjectionGraph(
        electronApp,
        expectedRows.map((row) => row.id)
      )
    ).resolves.toMatchObject({ entities: expectedRows.length });
    await page.evaluate((workspaceRoot) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot },
        })
      );
    }, workspace.dir);
    for (const original of expectedRows) {
      await expect
        .poll(() => oligoRows(page, original.kind, original.name), { timeout: 20_000 })
        .toEqual([expect.objectContaining({ id: original.id })]);
    }
    expect(failures).toEqual([]);
  });
});

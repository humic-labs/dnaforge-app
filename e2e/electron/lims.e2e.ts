// @electron-lane linux
import { setRegistryArchived } from './lims-shared';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { basename, join, relative } from 'path';
import { type ElectronApplication } from '@playwright/test';
import { parseEntityArtifact } from '../../apps/desktop/src/shared/entity-artifact';
import { WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE } from '../../apps/desktop/src/shared/workspace-sync-errors';
import {
  buildSequencePackageDocument,
  sequencePackagePaths,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { createDisposableScenarioTestProfile } from '../helpers/disposable-scenario-profile';
import {
  readLimsAuditEvents,
  readLimsStartupRepairSnapshot,
  seedLegacyManagedSequenceReference,
  seedLimsStartupRepairCandidate,
} from './helpers/lims-audit-oracle';
import { expect, resolveSequenceDocumentId, test } from './electron-fixtures';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';
import { createTestWorkspace, fixturePath } from './fixtures/git-workspace';
import { declareStandaloneGenBank, standaloneGenBankTest } from './fixtures/standalone-genbank';
import {
  TEST_USERDATA_ROOT,
  BUILD_ENV_LOCAL,
  collectLimsRuntimeFailures,
  ensureOriginalProjectForRegistryFixture,
  launchRestartProofElectron,
  closeElectronApp,
  openLimsRegistry,
  expandLimsRegistry,
  xlsxBuffer,
  XLSX_MIME,
  openImportWizard,
  openImportWizardAuto,
  loadDevScenario,
  dropSequenceFile,
  applyImport,
  proceedPastDestination,
  sha256,
  mutateFirstOriginBase,
  registryRow,
  registryDeclaredFieldCell,
} from './lims-shared';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.describe('LIMS slice workflows', () => {
  test('startup clears a deleted-project safety candidate and repairs an exact package-backed Registry row', async ({
    workspace,
  }) => {
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = createDisposableScenarioTestProfile(
      TEST_USERDATA_ROOT,
      'lims-startup-repair-userdata-'
    );
    const entityId = 'e2e-startup-repaired-sequence';
    const entityName = 'E2E startup repaired sequence';
    const packageRoot = join(workspace.dir, entityId);
    const packagePaths = sequencePackagePaths(packageRoot);
    const productBytes = readFileSync(workspace.gbFile);
    const primaryFile = workspace.gbFile;

    let phase1: ElectronApplication | null = null;
    let phase2: ElectronApplication | null = null;
    const runtimeFailures: string[][] = [];
    try {
      const first = await launchRestartProofElectron(
        userDataDir,
        workspace.dir,
        basename(workspace.gbFile)
      );
      phase1 = first.app;
      runtimeFailures.push(first.failures);

      await first.page.evaluate(
        async ({ id, name, root }) => {
          const workspaces = await window.electronAPI.db.select<Array<{ id: number }>>(
            'SELECT id FROM workspaces WHERE path = ?',
            [root]
          );
          const workspaceId = workspaces[0]?.id;
          if (!workspaceId) throw new Error(`Mounted project was not persisted: ${root}`);
          await window.electronAPI.lims.registerEntity({
            id,
            kind: 'sequence',
            name,
            fields: {},
            workspaceId,
            actor: 'e2e-startup-repair-seed',
          });
          await window.electronAPI.lims.archiveEntity({
            id,
            actor: 'workspace-reconcile-missing-authority',
          });
        },
        { id: entityId, name: entityName, root: workspace.dir }
      );
      await seedLegacyManagedSequenceReference(phase1, entityId, packageRoot);

      await seedLimsStartupRepairCandidate(phase1, 2147483646);
      await closeElectronApp(phase1);
      phase1 = null;
      mkdirSync(packagePaths.metaDir, { recursive: true });
      writeFileSync(packagePaths.productPath, productBytes);
      writeFileSync(
        packagePaths.metaPath,
        serializeSequencePackageDocument(
          buildSequencePackageDocument({
            id: entityId,
            name: entityName,
            product: { file: basename(packagePaths.productPath) },
          })
        ),
        'utf8'
      );

      const second = await launchRestartProofElectron(
        userDataDir,
        workspace.dir,
        relative(workspace.dir, sequenceFixtureCatalogPath(workspace.dir, primaryFile))
      );
      phase2 = second.app;
      runtimeFailures.push(second.failures);
      await openLimsRegistry(second.page);
      await expandLimsRegistry(second.page);
      await second.page.locator('[data-testid="lims-registry-search"]').fill(entityName);
      await expect(registryRow(second.page, entityId)).toBeVisible({ timeout: 20_000 });

      const entity = await second.page.evaluate(async (id) => {
        const [entity] = await window.electronAPI.lims.queryEntities({
          id,
          includeArchived: true,
          limit: 1,
        });
        return entity;
      }, entityId);

      expect(entity).toMatchObject({ id: entityId, tombstone: false });
      await expect(second.page.locator('body')).not.toContainText(
        /LIMS registry temporarily unavailable|No registry records/i
      );
      expect(runtimeFailures.flat()).toEqual([]);

      await expect(readLimsStartupRepairSnapshot(phase2, entityId)).resolves.toEqual({
        candidateCount: 0,
        eventType: 'entity_restored',
        actor: 'workspace-reconcile-missing-authority-repair',
      });
      await closeElectronApp(phase2);
      phase2 = null;
    } finally {
      await closeElectronApp(phase2);
      await closeElectronApp(phase1);
      if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  standaloneGenBankTest(
    'persists E2E-509 demo registry evidence across a full Electron restart',
    async ({ workspace }) => {
      mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
      const userDataDir = createDisposableScenarioTestProfile(
        TEST_USERDATA_ROOT,
        'lims-restart-userdata-'
      );
      const workspaceFileName = basename(workspace.gbFile);
      let phase1: ElectronApplication | null = null;
      let phase2: ElectronApplication | null = null;
      const runtimeFailures: string[][] = [];

      try {
        const first = await launchRestartProofElectron(
          userDataDir,
          workspace.dir,
          workspaceFileName
        );
        phase1 = first.app;
        runtimeFailures.push(first.failures);
        await openLimsRegistry(first.page);
        await loadDevScenario(first.page, 'demo');
        await expect(registryRow(first.page, 'demo-e2e509-strain-argf')).toBeVisible({
          timeout: 20000,
        });

        const beforeRestart = await first.page.evaluate(() =>
          Promise.all([
            window.electronAPI.lims.queryEntities({
              id: 'demo-e2e509-strain-argf',
              includeArchived: true,
              limit: 5,
            }),
            window.electronAPI.lims.queryEntities({
              id: 'demo-e2e509-plasmid-puc19',
              includeArchived: true,
              limit: 5,
            }),
            window.electronAPI.lims.getStrainGenomeSummary({
              strainEntityId: 'demo-e2e509-strain-argf',
            }),
          ])
        );
        expect(beforeRestart[0]).toHaveLength(1);
        expect(beforeRestart[1]).toHaveLength(1);
        expect(beforeRestart[2].gap.status).toBe('mismatch');

        await closeElectronApp(phase1);
        phase1 = null;

        const second = await launchRestartProofElectron(
          userDataDir,
          workspace.dir,
          workspaceFileName
        );
        phase2 = second.app;
        runtimeFailures.push(second.failures);
        await openLimsRegistry(second.page);
        await expandLimsRegistry(second.page);

        const afterRestart = await second.page.evaluate(() =>
          Promise.all([
            window.electronAPI.lims.queryEntities({
              id: 'demo-e2e509-strain-argf',
              includeArchived: true,
              limit: 5,
            }),
            window.electronAPI.lims.queryEntities({
              id: 'demo-e2e509-plasmid-puc19',
              includeArchived: true,
              limit: 5,
            }),
            window.electronAPI.lims.getStrainGenomeSummary({
              strainEntityId: 'demo-e2e509-strain-argf',
            }),
            window.electronAPI.lims.queryRegistrySummaries({
              search: 'pUC19',
              representationKind: 'file_sequence',
              limit: 10,
            }),
          ])
        );
        expect(afterRestart[0]).toHaveLength(1);
        expect(afterRestart[1]).toHaveLength(1);
        expect(afterRestart[2]).toMatchObject({
          parentGenome: expect.objectContaining({ name: 'MG1655 parent region' }),
          hypothesisGenome: expect.objectContaining({ name: 'Demo supplied genome hypothesis' }),
          verifiedGenome: expect.objectContaining({ name: 'Demo verified WGS' }),
          gap: expect.objectContaining({ status: 'mismatch', mismatchCount: 1 }),
        });
        expect(afterRestart[3].summaries).toHaveLength(1);
        expect(afterRestart[3].summaries[0]).toMatchObject({
          id: 'demo-e2e509-plasmid-puc19',
          name: 'pUC19',
          representation: expect.objectContaining({ kind: 'file_sequence', canOpen: true }),
        });

        await second.page.locator('[data-testid="lims-registry-search"]').fill('Demo argF');
        await registryRow(second.page, 'demo-e2e509-strain-argf').click();
        await expect(second.page.locator('[data-testid="lims-registry-preview"]')).toContainText(
          'Genome hypothesis disagrees with WGS',
          { timeout: 20000 }
        );

        await second.page.locator('[data-testid="lims-registry-collapse"]').click();
        await second.page.locator('[data-testid="lims-registry-compact-search"]').fill('pUC19');
        await second.page
          .locator('[data-testid="lims-registry-compact-open-demo-e2e509-plasmid-puc19"]')
          .click();
        await expect(second.page.locator('[data-testid="sequence-loaded"]')).toBeVisible({
          timeout: 30000,
        });
        expect(runtimeFailures.flat()).toEqual([]);
      } finally {
        await closeElectronApp(phase2);
        await closeElectronApp(phase1);
        if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
        rmSync(userDataDir, { recursive: true, force: true });
      }
    }
  );

  test('re-importing an identical oligo DEDUPS to the same file (skips the second)', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);

    const dropSame = async () => {
      await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
        name: 'e2e-dedup.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(['Name,Sequence', 'E2E Dedup Oligo,GTAAAACGACGGCCAGT'].join('\n')),
      });
      await proceedPastDestination(page);
    };

    await openImportWizard(page, 'oligo');
    await dropSame();
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await applyImport(page);
    await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible({ timeout: 20000 });

    await expect(page.locator('[data-testid="lims-import-drop-input"]')).toHaveCount(0);

    await openImportWizard(page, 'oligo');
    await dropSame();
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-record-row-2-accepted"]')).toBeChecked();
    await expect(page.locator('[data-testid="lims-import-record-row-2-reason"]')).toContainText(
      /already/i
    );
    await expect(page.locator('[data-testid="lims-import-done"]')).toHaveCount(0);
    await applyImport(page);

    await expect(page.getByText('0 entities, 0 links, 1 skipped')).toBeVisible({ timeout: 20000 });

    const rows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E Dedup Oligo' })
    );
    expect(rows).toHaveLength(1);
    expect(failures).toEqual([]);
  });

  test('undoes an edit and archives then restores a registry entity through real IPC', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const entityId = 'durability-primer-001';
    await ensureOriginalProjectForRegistryFixture(page);

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await page.evaluate(async (id) => {
      await window.electronAPI.lims.registerEntity({
        id,
        kind: 'oligo',
        name: 'Durability Primer',
        fields: {
          sequence: { mode: 'inline', bases: 'GTAAAACGACGGCCAGT', topology: 'linear', length: 17 },
          use: 'primer',
        },
      });
      await window.electronAPI.lims.updateEntity({ id, name: 'Durability Primer EDITED' });
    }, entityId);

    await page.locator('[data-testid="lims-registry-search"]').fill('Durability Primer');
    await expect(registryRow(page, entityId)).toContainText('Durability Primer EDITED', {
      timeout: 20000,
    });

    await registryRow(page, entityId).click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toBeVisible();
    await page.locator('[data-testid="lims-registry-preview-undo"]').click();
    await expect(page.locator('[data-testid="lims-registry-action-note"]')).toContainText(
      'previous saved state'
    );
    await expect
      .poll(async () =>
        page.evaluate(
          async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0]?.name,
          entityId
        )
      )
      .toBe('Durability Primer');

    await page.locator('[data-testid="lims-registry-preview-archive"]').click();
    await expect(registryRow(page, entityId)).toHaveCount(0, { timeout: 20000 });
    const archivedState = await page.evaluate(
      async (id) => (await window.electronAPI.lims.queryEntities({ id, includeArchived: true }))[0],
      entityId
    );
    expect(archivedState?.tombstone).toBe(true);

    await setRegistryArchived(page, true);
    await expect(registryRow(page, entityId)).toHaveAttribute('data-archived', 'true', {
      timeout: 20000,
    });
    await registryRow(page, entityId).click();
    await page.locator('[data-testid="lims-registry-preview-restore"]').click();
    await expect
      .poll(async () =>
        page.evaluate(
          async (id) => (await window.electronAPI.lims.queryEntities({ id }))[0]?.tombstone,
          entityId
        )
      )
      .toBe(false);

    expect(failures).toEqual([]);
  });

  test('imports primer CSV through the real Electron IPC path and persists after renderer reload', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);

    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-primers.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Name,Sequence,Description',
          'E2E Primer A,GTAAAACGACGGCCAGT,imported forward primer',
          'E2E Primer B,CAGGAAACAGCTATGAC,imported reverse primer',
        ].join('\n')
      ),
    });

    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('2 oligos');
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('2 new');
    await expect(page.locator('[data-testid="lims-import-summary"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-source-table"]')).toHaveCount(0);

    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'E2E Primer A'
    );
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-record-row-3"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'GTAAAACGACGGCCAGT'
    );

    const excludedRecord = page.locator('[data-testid="lims-import-record-row-3-accepted"]');
    await excludedRecord.click();
    await expect(excludedRecord).not.toBeChecked();
    await applyImport(page, 'Add 1 DNA oligo');
    await expect(page.getByText('1 entities, 0 links, 1 skipped')).toBeVisible();
    const rowsBeforeReload = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E Primer' })
    );
    expect(rowsBeforeReload.map((row) => row.name)).toEqual(['E2E Primer A']);

    const beforeArtifact = (rowsBeforeReload[0].fields as { artifact?: { relativePath?: string } })
      .artifact;
    expect(beforeArtifact?.relativePath).toMatch(/^E2E_Primer_A-[0-9a-f]{8}\.primer\.json$/);
    await page.locator('[data-testid="lims-registry-search"]').fill('E2E Primer');
    await expect(registryRow(page, rowsBeforeReload[0].id)).toContainText('E2E Primer A', {
      timeout: 15000,
    });
    await expect(page.getByText('E2E Primer B')).toHaveCount(0);

    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
    const rowsAfterReload = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E Primer' })
    );
    expect(rowsAfterReload.map((row) => row.name)).toEqual(['E2E Primer A']);

    expect((rowsAfterReload[0].fields as { artifact?: unknown }).artifact).toEqual(beforeArtifact);
    const registryAfterReload = await page.evaluate(() =>
      window.electronAPI.lims.queryRegistrySummaries({ search: 'E2E Primer' })
    );
    expect(registryAfterReload.summaries.map((row) => row.name)).toEqual(['E2E Primer A']);

    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-duplicate-primer.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(['Name,Sequence', 'Incoming Duplicate,GTAAAACGACGGCCAGT'].join('\n')),
    });
    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();

    await expect(page.getByText('1 possible duplicate found.')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-record-row-2-accepted"]')).toBeChecked();
    await expect(page.locator('[data-testid="lims-import-record-row-2-reason"]')).toContainText(
      /already has this sequence/i
    );
    await expect(page.locator('[data-testid="lims-import-done"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-next"]')).toBeEnabled();
    expect(failures).toEqual([]);
  });

  test('imports an RNA oligo as an authoritative artifact and preserves exact IDT notation', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(60_000);
    const failures = collectLimsRuntimeFailures(page);
    const name = 'E2E imported RNA oligo';
    const notation = '/5Phos/rArCrGrUrArCrGrUrArC';

    await openLimsRegistry(page);
    await openImportWizard(page, 'rna_oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-rna-oligos.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Name,Sequence,Vendor,Purification,Notes',
          `${name},${notation},IDT,HPLC,exact RNA order notation`,
        ].join('\n')
      ),
    });

    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('1 oligo');
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(notation);
    await applyImport(page, 'Add 1 RNA oligo');
    await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible({ timeout: 20_000 });

    const rows = await page.evaluate(
      (queryName) =>
        window.electronAPI.lims.queryEntities({ kind: 'rna_oligo', nameLike: queryName }),
      name
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'rna_oligo',
      name,
      fields: {
        sequence: { mode: 'inline', bases: 'ACGUACGUAC' },
        use: 'primer',
        vendor: 'IDT',
        purification: 'HPLC',
        notes: 'exact RNA order notation',
      },
    });
    const artifactRef = (rows[0].fields as { artifact?: { relativePath?: string } }).artifact;
    expect(artifactRef?.relativePath).toMatch(/^E2E_imported_RNA_oligo-[0-9a-f]{8}\.primer\.json$/);
    if (!artifactRef?.relativePath) throw new Error('Imported RNA oligo has no artifact path.');

    const artifactPath = join(workspace.dir, artifactRef.relativePath);
    await expect.poll(() => existsSync(artifactPath), { timeout: 10_000 }).toBe(true);
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
      id: string;
      sequence: { bases: string };
      oligo?: { vendor: string; orderType?: string; notation: string };
      registry: { kind: string };
      entity?: {
        schema: { name: string; schemaId: string; schemaRevisionId: string };
        fields: Record<string, unknown>;
      };
    };
    expect(artifact).toMatchObject({
      id: rows[0].id,
      sequence: { bases: 'ACGUACGUAC' },
      oligo: { vendor: 'idt', orderType: 'rna', notation },
      registry: { kind: 'rna_oligo' },
      entity: {
        schema: {
          name: 'rna_oligo',
          schemaId: 'schema-entity-rna_oligo',
          schemaRevisionId: 'schema-entity-rna_oligo-v1',
        },
        fields: {
          vendor: 'IDT',
          purification: 'HPLC',
          notes: 'exact RNA order notation',
        },
      },
    });

    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    const rowsAfterReload = await page.evaluate(
      (entityId) => window.electronAPI.lims.queryEntities({ id: entityId }),
      artifact.id
    );
    expect(rowsAfterReload[0]).toMatchObject({
      kind: 'rna_oligo',
      fields: { sequence: { mode: 'inline', bases: 'ACGUACGUAC' } },
    });

    await page.getByTestId('files-button').click();
    const artifactItem = page.locator(
      `[data-testid="file-tree-item"][data-entry-name="${basename(artifactPath)}"]`
    );
    await expect(artifactItem).toBeVisible();
    await artifactItem.dblclick();
    const creationTab = page.getByTestId('primer-creation-tab');
    await expect(creationTab.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
    const sequenceInput = creationTab.getByTestId('primer-sequence-input');
    await expect(sequenceInput).toHaveValue('*ACGUACGUAC');
    await expect(sequenceInput).toHaveAttribute('data-oligo-notation', notation);
    await sequenceInput.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy for IDT' }).click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(notation);
    expect(failures).toEqual([]);
  });

  test('opens the pUC19 registry entity into a real sequence tab', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);
    await loadDevScenario(page, 'demo');
    await expandLimsRegistry(page);
    await expect(registryRow(page, 'demo-e2e509-strain-argf')).toBeVisible({
      timeout: 20000,
    });

    const exactIdRows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({
        id: 'demo-e2e509-plasmid-puc19',
        includeArchived: true,
        limit: 1,
      })
    );
    expect(exactIdRows.map((row) => row.id)).toEqual(['demo-e2e509-plasmid-puc19']);
    expect(exactIdRows[0].kind).toBe('plasmid');

    const plasmids = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({
        id: 'demo-e2e509-plasmid-puc19',
        kind: 'plasmid',
      })
    );
    expect(plasmids).toHaveLength(1);
    expect(plasmids[0].name).toBe('pUC19');
    expect(plasmids[0].fields.sequence).toMatchObject({
      mode: 'file',
      topology: 'circular',
      length: 2686,
      sourceFormat: 'gb',
    });
    expect(String((plasmids[0].fields.sequence as { relPath?: unknown }).relPath)).toContain(
      'pUC19.gb'
    );

    await page.locator('[data-testid="lims-registry-search"]').fill('pUC19');
    await expect(registryRow(page, 'demo-e2e509-plasmid-puc19')).toContainText('pUC19', {
      timeout: 20000,
    });
    await registryRow(page, 'demo-e2e509-plasmid-puc19').click();
    const pUC19Preview = await page.evaluate(() =>
      window.electronAPI.lims.getRegistryPreview({
        entityId: 'demo-e2e509-plasmid-puc19',
      })
    );
    expect(pUC19Preview.summary.representation.openTarget).toMatchObject({
      kind: 'sequence_file',
      entityId: 'demo-e2e509-plasmid-puc19',
      label: 'pUC19',
    });
    expect(pUC19Preview.summary.sequenceSummary).toMatchObject({
      topology: 'circular',
      length: 2686,
      sourceFormat: 'gb',
    });
    expect(pUC19Preview.summary.sequenceSummary?.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    const recordFields = page.getByTestId('lims-registry-record-fields');
    await expect(recordFields).toContainText(pUC19Preview.schemaSnapshot.displayName);
    await expect(
      recordFields
        .locator('dt')
        .filter({ hasText: /^Topology$/ })
        .locator('..')
    ).toContainText(/circular/i);
    await expect(page.getByRole('region', { name: 'Sequence properties' })).toContainText('2,686');
    const m13ForwardLink = pUC19Preview.incomingLinks.find(
      (entry) => entry.entity.id === 'demo-e2e509-oligo-m13-forward'
    );
    expect(m13ForwardLink?.summary.representation).toMatchObject({
      kind: 'inline_sequence',
      label: 'Oligo sequence',
      canOpen: false,
    });

    await expect(
      page.locator('[data-testid="lims-registry-link-preview-demo-e2e509-oligo-m13-forward"]')
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="lims-registry-link-open-demo-e2e509-oligo-m13-forward"]')
    ).toBeDisabled();
    await page
      .locator('[data-testid="lims-registry-link-preview-demo-e2e509-oligo-m13-forward"]')
      .click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'M13-Forward',
      { timeout: 20000 }
    );
    const m13Preview = await page.evaluate(() =>
      window.electronAPI.lims.getRegistryPreview({ entityId: 'demo-e2e509-oligo-m13-forward' })
    );
    const sequenceField = m13Preview.schemaSnapshot.fields.find(
      (field) => field.key === 'sequence'
    );
    expect(sequenceField).toMatchObject({ type: 'dna_sequence', required: true });
    const sequenceRow = recordFields
      .locator('dt')
      .filter({ hasText: sequenceField!.label })
      .locator('..');
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText('pUC19', {
      timeout: 20000,
    });
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'associated with',
      { timeout: 20000 }
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).not.toContainText(
      'amplifies'
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).not.toContainText(
      'Inline sequence'
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).not.toContainText(
      'inline_sequence'
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).not.toContainText('linear');
    await expect(sequenceRow).toContainText('GTAAAACGACGGCCAGT', { timeout: 20000 });
    await expect(sequenceRow.locator('input, textarea, button')).toHaveCount(0);
    expect(m13Preview.summary.sequenceSummary?.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    await expect(page.locator('[data-testid="lims-registry-preview-open"]')).toHaveCount(0);

    await page
      .locator('[data-testid="lims-registry-link-preview-demo-e2e509-plasmid-puc19"]')
      .click();
    await expect(registryRow(page, 'demo-e2e509-plasmid-puc19')).toBeVisible({ timeout: 20000 });
    await registryRow(page, 'demo-e2e509-plasmid-puc19').click();
    await expect(recordFields).toContainText(pUC19Preview.schemaSnapshot.displayName);
    await expect(
      recordFields
        .locator('dt')
        .filter({ hasText: /^Topology$/ })
        .locator('..')
    ).toContainText(/circular/i);

    await page.locator('[data-testid="lims-registry-collapse"]').click();
    await page.locator('[data-testid="lims-registry-compact-search"]').fill('pUC19');
    await page
      .locator('[data-testid="lims-registry-compact-open-demo-e2e509-plasmid-puc19"]')
      .click();
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({
      timeout: 30000,
    });
    const sequenceDebugHandle = await page.waitForFunction(
      () => {
        const debugEntries = Object.values(
          (window as unknown as DesktopTestWindow).__sequencePrimerDebug ?? {}
        );
        return (
          debugEntries.find((entry: any) => {
            return (
              entry?.sequenceCircular === true &&
              entry?.sequenceAnnotationCount === 8 &&
              entry?.sequencePrimerBindAnnotationCount === 2 &&
              Array.isArray(entry?.sequenceAnnotationNames) &&
              entry.sequenceAnnotationNames.includes('M13 fwd')
            );
          }) ?? null
        );
      },
      { timeout: 30000 }
    );
    const sequenceDebug = await sequenceDebugHandle.jsonValue();
    expect(sequenceDebug).toMatchObject({
      sequenceCircular: true,
      sequenceAnnotationCount: 8,
      sequencePrimerBindAnnotationCount: 2,
    });
    await expect(page.locator('[data-testid="sequence-minimap"]')).toHaveAttribute(
      'data-circular',
      'true',
      { timeout: 30000 }
    );

    await expect(page.locator('[data-testid="sequence-minimap"]')).toHaveAttribute(
      'data-morph-to-circle',
      '1',
      { timeout: 30000 }
    );
    await page.waitForSelector('[data-testid="sequence-minimap"]', { timeout: 30000 });
    await assertCanvasHasContentEventually(page, 'sequence-minimap', { minNonBackground: 500 });

    const activeSequenceTab = await page.evaluate(() => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      const focusedPanel = store.focusedPanelId ? store.panels[store.focusedPanelId] : null;
      const activeTab = focusedPanel?.tabs.find((tab) => tab.id === focusedPanel.activeTabId);
      if (!activeTab) return null;
      return {
        type: activeTab.type,
        entityId: activeTab.entityId,
        label: activeTab.label,
        sequenceDocument: activeTab.sequenceDocument,
      };
    });
    expect(activeSequenceTab).toMatchObject({
      type: 'sequence',
      label: 'pUC19',
      entityId: pUC19Preview.entity.id,
      sequenceDocument: {
        kind: 'managed-sequence',
        packageId: pUC19Preview.entity.id,
      },
    });
    const activeBinding = await page.evaluate(async (entityId) => {
      const rows = await window.electronAPI.db.select<Array<{ path: string }>>(
        `SELECT path FROM catalog_entity_files
         WHERE entity_id = ? AND status = 'current'`,
        [entityId]
      );
      return rows[0]?.path ?? null;
    }, activeSequenceTab?.entityId);
    expect(activeBinding).toBe(
      (activeSequenceTab!.sequenceDocument as { packageRoot: string }).packageRoot
    );
    expect(failures).toEqual([]);
  });

  test('the multi-tab sheet-picker lets you DESELECT a tab so it is not imported', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');

    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'e2e-workbook.xlsx',
      mimeType: XLSX_MIME,
      buffer: xlsxBuffer([
        { name: 'ReadMe', rows: [['Internal order workbook — do not import this sheet.']] },
        {
          name: 'Primers',
          rows: [
            ['Name', 'Sequence'],
            ['E2E MT Primer 1', 'ACGTACGTACGT'],
            ['E2E MT Primer 2', 'TTTTGGGGCCCC'],
            ['E2E MT Primer 3', 'AAAACCCCGGGG'],
          ],
        },
        {
          name: 'Strains',
          rows: [
            ['Name', 'Genotype'],
            ['E2E MT Strain 1', 'wild-type'],
          ],
        },
      ]),
    });

    await expect(page.locator('[data-testid="lims-import-tab-strip"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-tab-Primers"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-tab-Strains"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-tab-ReadMe"]')).toHaveCount(0);

    await page.locator('[data-testid="lims-import-tab-Strains-check"]').uncheck();
    await expect(page.locator('[data-testid="lims-import-tab-Strains"]')).toHaveAttribute(
      'data-selected',
      'false'
    );
    await page.locator('[data-testid="lims-import-next"]').click();
    await proceedPastDestination(page);
    await applyImport(page);

    await expect(page.locator('[data-testid="lims-import-summary-status-Primers"]')).toContainText(
      'added'
    );
    await expect(page.locator('[data-testid="lims-import-summary-status-Strains"]')).toContainText(
      'not imported'
    );

    await expect(page.locator('[data-testid="lims-import-apply"]')).toHaveCount(0);
    const doneControl = page.locator('[data-testid="lims-import-done"]');
    await expect(doneControl).toBeVisible();
    await doneControl.click();
    await expect(page.locator('[data-testid="lims-import-wizard"]')).toHaveCount(0);

    const oligos = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E MT Primer' })
    );
    expect(oligos.map((o) => o.name).sort()).toEqual([
      'E2E MT Primer 1',
      'E2E MT Primer 2',
      'E2E MT Primer 3',
    ]);

    const strays = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E MT Strain' })
    );
    expect(strays).toHaveLength(0);
    expect(failures).toEqual([]);
  });

  test('loads demo dataset, shows the WGS gap, and persists after renderer reload', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);
    await loadDevScenario(page, 'demo');
    await expandLimsRegistry(page);

    await expect(registryRow(page, 'demo-e2e509-strain-argf')).toBeVisible({
      timeout: 20000,
    });
    await page.locator('[data-testid="lims-registry-search"]').fill('M13-Forward');
    await expect(registryRow(page, 'demo-e2e509-oligo-m13-forward')).toBeVisible({
      timeout: 20000,
    });
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await page.getByTestId('lims-registry-filter-option-kind-oligo').check();
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await expect(
      await registryDeclaredFieldCell(page, 'demo-e2e509-oligo-m13-forward', 'Sequence')
    ).toHaveText('GTAAAACGACGGCCAGT', { timeout: 20000 });
    await page.getByTestId('lims-registry-clear-filters').click();
    await page.locator('[data-testid="lims-registry-search"]').fill('Demo argF');
    await registryRow(page, 'demo-e2e509-strain-argf').click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'WGS verified with mismatch',
      { timeout: 20000 }
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'Genome hypothesis disagrees with WGS',
      { timeout: 20000 }
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).not.toContainText(
      /reconstructed|predicted genome|genotype-derived/i
    );
    const strains = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({
        kind: 'strain',
        nameLike: 'Demo argF deletion strain',
      })
    );
    expect(strains).toHaveLength(1);
    const strain = strains[0];

    const summaryBeforeReload = await page.evaluate(
      (strainEntityId) => window.electronAPI.lims.getStrainGenomeSummary({ strainEntityId }),
      strain.id
    );
    expect(summaryBeforeReload.gap.status).toBe('mismatch');
    expect(summaryBeforeReload.gap.mismatchCount).toBe(1);
    expect(summaryBeforeReload.parentGenome?.name).toBe('MG1655 parent region');
    expect(summaryBeforeReload.hypothesisGenome?.name).toBe('Demo supplied genome hypothesis');
    expect(summaryBeforeReload.verifiedGenome?.name).toBe('Demo verified WGS');

    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.locator('[data-testid="lims-registry-search"]').fill('Demo argF');
    await expect(registryRow(page, 'demo-e2e509-strain-argf')).toBeVisible({
      timeout: 20000,
    });
    await registryRow(page, 'demo-e2e509-strain-argf').click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'Genome hypothesis disagrees with WGS',
      { timeout: 20000 }
    );

    const summaryAfterReload = await page.evaluate(
      (strainEntityId) => window.electronAPI.lims.getStrainGenomeSummary({ strainEntityId }),
      strain.id
    );
    expect(summaryAfterReload.gap.status).toBe('mismatch');
    expect(summaryAfterReload.gap.mismatchCount).toBe(1);
    expect(failures).toEqual([]);
  });

  test('undoes an applied strain CSV import through the visible import result action', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);

    await openImportWizard(page, 'strain');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-undo-strains.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(['Name,Genotype', 'E2E Undo Strain,wild-type'].join('\n')),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toBeVisible();
    await applyImport(page);
    await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
    await expect(page.locator('[data-testid="lims-undo-last-import"]')).toBeVisible();

    const rowsBeforeUndo = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'strain', nameLike: 'E2E Undo Strain' })
    );
    expect(rowsBeforeUndo.map((row) => row.name)).toEqual(['E2E Undo Strain']);
    const undoArtifact = rowsBeforeUndo[0].fields.artifact as { relativePath?: unknown };
    const undoSourceMetadata = rowsBeforeUndo[0].fields.sourceMetadata as {
      values?: { workspaceRootPath?: unknown };
    };
    expect(typeof undoArtifact.relativePath).toBe('string');
    expect(typeof undoSourceMetadata.values?.workspaceRootPath).toBe('string');
    const undoArtifactAbsolutePath = join(
      undoSourceMetadata.values?.workspaceRootPath as string,
      undoArtifact.relativePath as string
    );
    expect(existsSync(undoArtifactAbsolutePath)).toBe(true);

    await page.locator('[data-testid="lims-undo-last-import"]').click();
    const undoConfirmation = page.getByTestId('confirm-dialog');
    await expect(undoConfirmation).toContainText('Undo import from lims-e2e-undo-strains.csv?');
    await undoConfirmation.getByTestId('confirm-dialog-confirm').click();

    await expect(page.getByText('Undid import: 1 entities, 0 links archived')).toBeVisible({
      timeout: 30000,
    });

    const rowsAfterUndo = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'strain', nameLike: 'E2E Undo Strain' })
    );
    expect(rowsAfterUndo).toEqual([]);
    expect(existsSync(undoArtifactAbsolutePath)).toBe(true);
    expect(parseEntityArtifact(readFileSync(undoArtifactAbsolutePath, 'utf8'))).toMatchObject({
      id: rowsBeforeUndo[0].id,
      archived: true,
    });
    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
    const rowsAfterReload = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'strain', nameLike: 'E2E Undo Strain' })
    );
    expect(rowsAfterReload).toEqual([]);
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.locator('[data-testid="lims-registry-search"]').fill('E2E Undo Strain');
    const registryAfterUndo = await page.evaluate(() =>
      window.electronAPI.lims.queryRegistrySummaries({ search: 'E2E Undo Strain' })
    );
    expect(registryAfterUndo.summaries).toEqual([]);
    expect(failures).toEqual([]);
  });

  test('Sequences door keeps chromosome-like content as a DNA sequence without a subtype pick', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const chromosomeGenBank = [
      'LOCUS       SYNTH_CHR                120 bp    DNA     linear   BCT 20-JUL-2026',
      'DEFINITION  Synthetic organism chromosome, complete genome.',
      'ACCESSION   SYNTH_CHR',
      'FEATURES             Location/Qualifiers',
      '     source          1..120',
      '                     /organism="synthetic construct"',
      '                     /chromosome="1"',
      'ORIGIN',
      '        1 atgcatgcat gcatgcatgc atgcatgcat gcatgcatgc atgcatgcat gcatgcatgc',
      '       61 atgcatgcat gcatgcatgc atgcatgcat gcatgcatgc atgcatgcat gcatgcatgc',
      '//',
      '',
    ].join('\n');

    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.evaluate(() => window.electronAPI.lims.resetRegistry());
    await openImportWizard(page, 'sequences');
    await dropSequenceFile(page, { name: 'confident-chr.gb', content: chromosomeGenBank });

    const kindLabel = page.locator('[data-testid="lims-import-record-sequence-file-1-kind"]');
    await expect(kindLabel).toHaveText('DNA sequence');
    await expect(kindLabel.locator('option')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-next"]')).toBeEnabled();
    await applyImport(page);

    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() =>
              window.electronAPI.lims.queryRegistrySummaries({
                representationKind: 'file_sequence',
                kinds: ['sequence'],
                limit: 10,
              })
            )
          ).totalCount,
        { timeout: 20000, message: 'chromosome-like DNA sequence never registered' }
      )
      .toBe(1);
    expect(failures).toEqual([]);
  });

  test('imports a STRAIN with an unmatched column preserved as source metadata (M5)', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.evaluate(() => window.electronAPI.lims.resetRegistry());

    await openImportWizard(page, 'strain');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'strains-with-extras.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        ['Strain,Genotype,Freezer Location', 'pnc-strain-M5,ΔlacZ::kanR,Box 7 slot A3'].join('\n')
      ),
    });
    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await applyImport(page);

    await expect
      .poll(
        async () => {
          try {
            return await page.evaluate(() =>
              window.electronAPI.lims
                .queryEntities({ kind: 'strain', nameLike: 'pnc-strain-M5' })
                .then((rows) => rows.length)
            );
          } catch (error) {
            if (String(error).includes(WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE)) return null;
            throw error;
          }
        },
        { timeout: 20000 }
      )
      .toBe(1);

    const strain = await page.evaluate(() =>
      window.electronAPI.lims
        .queryEntities({ kind: 'strain', nameLike: 'pnc-strain-M5' })
        .then((rows) => rows[0])
    );
    const sourceMetadata = (
      strain.fields as { sourceMetadata?: { values?: Record<string, unknown> } }
    ).sourceMetadata;
    expect(sourceMetadata?.values?.['Freezer Location']).toBe('Box 7 slot A3');
    expect(failures).toEqual([]);
  });

  test('a sequence-file registry import materializes the durable global-registry JSONL (M4)', async ({
    page,
    electronApp,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const content = readFileSync(fixturePath('smallCircular'), 'utf8');

    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.evaluate(() => window.electronAPI.lims.resetRegistry());

    await openImportWizard(page, 'sequences');
    await dropSequenceFile(page, { name: 'durable-plasmid.gb', content });
    await applyImport(page);
    await expect
      .poll(
        async () => {
          try {
            return await page.evaluate(() =>
              window.electronAPI.lims
                .queryRegistrySummaries({ kinds: ['sequence'], limit: 10 })
                .then((r) => r.totalCount)
            );
          } catch (error) {
            if (String(error).includes(WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE)) return null;
            throw error;
          }
        },
        { timeout: 20000 }
      )
      .toBeGreaterThan(0);

    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    const logDir = join(userData, 'lims-registry', '.waypoint', 'lims', 'log');
    await expect
      .poll(
        () =>
          existsSync(logDir)
            ? readdirSync(logDir).filter((name) => name.endsWith('.jsonl')).length
            : 0,
        { timeout: 15000, message: 'sequence import should materialize the global-registry JSONL' }
      )
      .toBeGreaterThan(0);
    const logText = readdirSync(logDir)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => readFileSync(join(logDir, name), 'utf8'))
      .join('\n');
    expect(logText).toContain('durable-plasmid');
    expect(failures).toEqual([]);
  });

  test('streams the registry past the first window via infinite scroll', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);
    await ensureOriginalProjectForRegistryFixture(page);

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await page.evaluate(async () => {
      for (let i = 1; i <= 60; i += 1) {
        const n = String(i).padStart(3, '0');
        await window.electronAPI.lims.registerEntity({
          id: `scroll-primer-${n}`,
          kind: 'oligo',
          name: `ScrollPrimer ${n}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
            use: 'primer',
          },
        });
      }
    });

    await page.locator('[data-testid="lims-registry-search"]').fill('ScrollPrimer');

    await page.locator('[data-testid="lims-registry-sort"]').click();
    await page.locator('[data-testid="lims-registry-sort-option-name_asc"]').click();
    const footer = page.locator('[data-testid="lims-registry-footer"]');

    await expect(footer).toContainText('of 60 registry rows', { timeout: 20000 });
    await expect(registryRow(page, 'scroll-primer-001')).toBeVisible({ timeout: 20000 });

    await expect(async () => {
      await page.locator('[data-testid="lims-registry-scroll"]').evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect(footer).toContainText('Showing 60 of 60 registry rows');
    }).toPass({ timeout: 20000 });
    await expect(registryRow(page, 'scroll-primer-060')).toBeVisible();

    expect(failures).toEqual([]);
  });

  test('imports an XLSX (single sheet) oligo table through the real wizard', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);

    await page.evaluate(() => window.electronAPI.lims.resetRegistry());
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'e2e-oligos.xlsx',
      mimeType: XLSX_MIME,
      buffer: xlsxBuffer([
        {
          name: 'Oligos',
          rows: [
            ['Name', 'Sequence'],
            ['E2E XLSX A', 'ACGTACGTACGT'],
            ['E2E XLSX B', 'TTTTGGGGCCCC'],
          ],
        },
      ]),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await applyImport(page);
    await expect(page.getByText('2 entities, 0 links, 0 skipped')).toBeVisible({ timeout: 20000 });

    const oligos = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E XLSX' })
    );
    expect(oligos.map((o) => o.name).sort()).toEqual(['E2E XLSX A', 'E2E XLSX B']);
    expect(failures).toEqual([]);
  });

  test('a sequence-less oligo is SKIPPED (a file-authoritative primer needs bases) — surfaced, not silently dropped', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'e2e-unresolved.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(['Name,Sequence', 'E2E Unresolved Oligo,'].join('\n')),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();

    await expect(page.locator('[data-testid="lims-import-next"]')).toBeEnabled();
    await applyImport(page);

    await expect(page.getByText('0 entities, 0 links, 1 skipped')).toBeVisible({ timeout: 20000 });

    const oligos = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E Unresolved Oligo' })
    );
    expect(oligos).toHaveLength(0);
    expect(failures).toEqual([]);
  });

  test('registers a linear file as a DNA sequence instead of inferring a subtype', async () => {
    const linearWorkspace = createTestWorkspace({
      name: 'lims-linear-registration',
      fixture: 'linearReference',
    });
    declareStandaloneGenBank(linearWorkspace, basename(linearWorkspace.gbFile));
    linearWorkspace.git('add -- .forge/catalog.json');
    linearWorkspace.git('commit -m "Declare standalone sequence file"');
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const userDataDir = createDisposableScenarioTestProfile(
      TEST_USERDATA_ROOT,
      'lims-linear-registration-userdata-'
    );
    let app: ElectronApplication | null = null;
    try {
      const launched = await launchRestartProofElectron(
        userDataDir,
        linearWorkspace.dir,
        basename(linearWorkspace.gbFile)
      );
      app = launched.app;
      const { page, failures } = launched;
      const fileItem = page.locator(
        `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(linearWorkspace.gbFile)}]`
      );

      await fileItem.dblclick();
      await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({
        timeout: 15000,
      });
      const documentId = await resolveSequenceDocumentId(page, linearWorkspace.gbFile);
      await expect(page.locator('[data-testid="lims-registration-badge"]')).toHaveText(
        'not registered',
        { timeout: 15000 }
      );

      await expect(page.getByTestId('lims-registration-badge')).not.toHaveAttribute(
        'aria-haspopup'
      );
      await page.getByTestId('toolbar-metadata').click();
      const drawer = page.getByTestId('sequence-metadata-drawer');
      await expect(drawer).toBeVisible();
      await drawer.getByTestId('sequence-metadata-register').click();
      const picker = page.getByTestId('lims-registration-kind-picker');
      await expect(picker).toBeVisible({ timeout: 15000 });
      const sequenceOption = picker.getByTestId('lims-registration-kind-sequence');
      await expect(sequenceOption).toBeEnabled();
      await sequenceOption.hover();
      await expect
        .poll(async () =>
          sequenceOption.evaluate((element) => window.getComputedStyle(element).backgroundColor)
        )
        .not.toBe('rgba(0, 0, 0, 0)');
      await sequenceOption.click();
      await expect(page.getByText('Registered open sequence')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('[data-testid="lims-registration-badge"]')).toHaveText(
        'registered',
        { timeout: 15000 }
      );

      const candidates = await page.evaluate(
        (stableDocumentId) =>
          window.electronAPI.lims.getRegistrationBadgeCandidates({ documentId: stableDocumentId }),
        documentId
      );
      expect(candidates).toHaveLength(1);
      expect(candidates[0].entity.kind).toBe('sequence');
      expect(candidates[0].entity.kind).not.toBe('genome');
      expect(candidates[0].entity.fields.sequence).toMatchObject({
        mode: 'file',
        documentId,
        topology: 'linear',
      });
      expect(failures).toEqual([]);
    } finally {
      await closeElectronApp(app);
      linearWorkspace.cleanup();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('applies the DNA oligo CSV dev scenario through the registered preset bridge', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await ensureOriginalProjectForRegistryFixture(page);

    await page.waitForFunction(
      () => {
        const w = window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: unknown };
          electronAPI?: { lims?: { queryEntities?: unknown } };
        };
        return Boolean(w.__scenarios?.applyDevScenarioPreset && w.electronAPI?.lims?.queryEntities);
      },
      undefined,
      { timeout: 30000 }
    );

    await page.evaluate(async () => {
      const scenarios = (
        window as unknown as {
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
        }
      ).__scenarios;
      await scenarios.applyDevScenarioPreset('lims-primer-csv-import');
    });

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            window.electronAPI.lims
              .queryEntities({ kind: 'oligo', nameLike: 'OL00', limit: 20 })
              .then((rows) =>
                rows
                  .map((row) => ({
                    id: row.id,
                    name: row.name,
                    bases:
                      row.fields.sequence &&
                      typeof row.fields.sequence === 'object' &&
                      'bases' in row.fields.sequence
                        ? row.fields.sequence.bases
                        : null,
                    use: row.fields.use,
                  }))
                  .sort((a, b) => a.name.localeCompare(b.name))
              )
          ),
        {
          timeout: 20000,
          message: 'LIMS DNA oligo CSV dev scenario should create queryable oligo entities',
        }
      )
      .toEqual([
        expect.objectContaining({ name: 'OL001', bases: 'ATGCGATCGATCGATCG', use: undefined }),
        expect.objectContaining({ name: 'OL002', bases: 'GCTAGCTAGCTAGCTAG', use: undefined }),
        expect.objectContaining({ name: 'OL003', bases: 'AATTCCGGAATTCCGG', use: undefined }),
        expect.objectContaining({ name: 'OL004', bases: 'GGATCCGGATCCGGATCC', use: undefined }),
        expect.objectContaining({ name: 'OL005', bases: 'GAATTCGAATTCGAATTC', use: undefined }),
        expect.objectContaining({ name: 'OL006', bases: 'CTCGAGCTCGAGCTCGAG', use: undefined }),
        expect.objectContaining({ name: 'OL007', bases: 'AAGCTTAAGCTTAAGCTT', use: undefined }),
        expect.objectContaining({ name: 'OL008', bases: 'GCGGCCGCGGCCGCGGCC', use: undefined }),
      ]);

    const oligos = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'OL001', limit: 5 })
    );
    expect(oligos).toHaveLength(1);

    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.locator('[data-testid="lims-registry-search"]').fill('OL001');
    await expect(registryRow(page, oligos[0].id)).toContainText('OL001', { timeout: 15000 });
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await page.getByTestId('lims-registry-filter-option-kind-oligo').check();
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await expect(await registryDeclaredFieldCell(page, oligos[0].id, 'Sequence')).toHaveText(
      'ATGCGATCGATCGATCG',
      {
        timeout: 15000,
      }
    );
    await registryRow(page, oligos[0].id).click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'ATGCGATCGATCGATCG',
      { timeout: 15000 }
    );

    await page.evaluate(async () => {
      const scenarios = (
        window as unknown as {
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
        }
      ).__scenarios;
      await scenarios.applyDevScenarioPreset('primer-csv-import');
    });
    const countAfterReplay = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'OL00', limit: 20 })
    );
    expect(countAfterReplay).toHaveLength(8);
    expect(failures).toEqual([]);
  });

  test('shows a version-history timeline with diffs in the registry preview', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);
    await ensureOriginalProjectForRegistryFixture(page);
    const entityId = 'history-primer-001';

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await page.evaluate(async (id) => {
      await window.electronAPI.lims.registerEntity({
        id,
        kind: 'oligo',
        name: 'History Primer',
        fields: {
          sequence: { mode: 'inline', bases: 'GTAAAACGACGGCCAGT', topology: 'linear', length: 17 },
          use: 'primer',
        },
      });
      await window.electronAPI.lims.updateEntity({ id, name: 'History Primer EDITED' });
    }, entityId);

    await page.locator('[data-testid="lims-registry-search"]').fill('History Primer');
    await registryRow(page, entityId).click();

    const history = page.locator('[data-testid="lims-registry-history"]');
    await expect(history).toBeVisible();

    await expect(history).toContainText('Edited');
    await expect(history).toContainText('Registered');

    await expect(history).toContainText('History Primer');
    await expect(history).toContainText('History Primer EDITED');

    expect(failures).toEqual([]);
  });

  standaloneGenBankTest(
    'shows sequence registration badge states from not registered to registered to edited',
    async ({ electronApp, page, workspace }) => {
      const failures = collectLimsRuntimeFailures(page);
      const fileItem = page.locator(
        `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(workspace.gbFile)}]`
      );

      await fileItem.dblclick();
      await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });
      const documentId = await resolveSequenceDocumentId(page, workspace.gbFile);
      await expect(page.locator('[data-testid="lims-registration-badge"]')).toHaveText(
        'not registered',
        { timeout: 15000 }
      );

      await expect(page.getByTestId('lims-registration-badge')).not.toHaveAttribute(
        'aria-haspopup'
      );
      await page.getByTestId('toolbar-metadata').click();
      const drawer = page.getByTestId('sequence-metadata-drawer');
      await expect(drawer).toBeVisible();
      await drawer.getByTestId('sequence-metadata-register').click();
      const picker = page.getByTestId('lims-registration-kind-picker');
      await expect(picker).toBeVisible({ timeout: 15000 });
      await expect
        .poll(async () =>
          picker.evaluate((element) => window.getComputedStyle(element).backgroundColor)
        )
        .not.toBe('rgba(0, 0, 0, 0)');
      await picker.getByTestId('lims-registration-kind-sequence').click();
      await expect(page.getByText('Registered open sequence')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('[data-testid="lims-registration-badge"]')).toHaveText(
        'registered',
        {
          timeout: 15000,
        }
      );
      const candidatesAfterRegister = await page.evaluate(
        (stableDocumentId) =>
          window.electronAPI.lims.getRegistrationBadgeCandidates({ documentId: stableDocumentId }),
        documentId
      );
      expect(candidatesAfterRegister).toHaveLength(1);
      expect(candidatesAfterRegister[0].entity.kind).toBe('sequence');

      const externalEditPath = `${workspace.gbFile}.external-edit`;
      writeFileSync(
        externalEditPath,
        mutateFirstOriginBase(readFileSync(workspace.gbFile, 'utf8')),
        'utf8'
      );
      renameSync(externalEditPath, workspace.gbFile);
      const mutatedFileHash = sha256(readFileSync(workspace.gbFile, 'utf8'));
      const candidatesAfterMutation = await page.evaluate(
        (stableDocumentId) =>
          window.electronAPI.lims.getRegistrationBadgeCandidates({ documentId: stableDocumentId }),
        documentId
      );
      expect(candidatesAfterMutation).toHaveLength(1);
      expect(candidatesAfterMutation[0].sequence.contentHash).not.toBe(mutatedFileHash);

      const badge = page.locator('[data-testid="lims-registration-badge"]');
      await expect(badge).toHaveText('edited', { timeout: 15000 });
      await expect(badge).not.toHaveClass(/text-warning/);
      await expect(badge).toHaveClass(/text-fg-muted/);

      const auditEvents = await readLimsAuditEvents(electronApp, {
        eventType: 'badge_consulted',
      });
      expect(auditEvents.length).toBeGreaterThanOrEqual(2);
      expect(failures).toEqual([]);
    }
  );

  test('opens messy primer CSV scenario with source-only extras as metadata', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);
    await loadDevScenario(page, 'messy-primer-csv');

    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="lims-import-plan-source"]')).toContainText(
      'messy-primer-order-sheet.csv'
    );
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('3 oligos');
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('3 new');
    await expect(page.locator('[data-testid="lims-import-source-table"]')).toHaveCount(0);

    const messyRow = page.locator('[data-testid="lims-import-record-row-2"]');
    await expect(messyRow).toContainText('MP001');
    await expect(messyRow).toContainText('Peter');
    await expect(messyRow).toContainText('Box A');
    await expect(messyRow).toContainText('GTAAAACGACGGCCAGT');

    await applyImport(page);
    await expect(page.getByText('3 entities, 0 links, 0 skipped')).toBeVisible({
      timeout: 20000,
    });
    const imported = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'MP001' })
    );
    expect(imported).toHaveLength(1);

    expect(imported[0].fields).toMatchObject({
      sequence: {
        mode: 'inline',
        bases: 'GTAAAACGACGGCCAGT',
      },
    });
    expect(
      (imported[0].fields as { artifact?: { relativePath?: string } }).artifact?.relativePath
    ).toMatch(/^MP001-[0-9a-f]{8}\.primer\.json$/);
    expect(failures).toEqual([]);
  });

  test('shows a non-standard CSV’s own columns; a file it cannot auto-map stays unimportable', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);

    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-weird-primer-export.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        ['Primer Label,Bases,Comment', 'Mapped Primer,GTAAAACGACGGCCAGT,manual mapping'].join('\n')
      ),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toBeVisible();
    const table = page.locator('[data-testid="lims-import-table"]');
    await expect(table).toContainText('Primer Label');
    await expect(table).toContainText('Bases');
    await expect(table).toContainText('Comment');
    await expect(table).toContainText('Mapped Primer');
    await expect(table).toContainText('GTAAAACGACGGCCAGT');
    await expect(table).toContainText('manual mapping');

    await expect(page.locator('[data-testid="lims-import-next"]')).toBeDisabled();
    expect(failures).toEqual([]);
  });

  test('the import wizard offers exactly 3 doors — no standalone Genome/Plasmid/Chromosome tiles', async ({
    page,
  }) => {
    await openLimsRegistry(page);
    await openImportWizardAuto(page);
    await expect(page.locator('[data-testid="lims-import-type-step"]')).toBeVisible();

    await expect(page.locator('[data-testid="lims-import-type-oligo"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-type-strain"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-type-sequences"]')).toBeVisible();

    await expect(page.locator('[data-testid="lims-import-type-genome"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-type-plasmid"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-type-chromosome"]')).toHaveCount(0);

    const more = page.locator('[data-testid="lims-import-type-more"]');
    if (await more.isVisible().catch(() => false)) {
      await more.click();
      await expect(page.locator('[data-testid="lims-import-type-more-grid"]')).toBeVisible();
      await expect(page.locator('[data-testid="lims-import-type-genome"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="lims-import-type-plasmid"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="lims-import-type-chromosome"]')).toHaveCount(0);
    }
  });
});

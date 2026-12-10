// @electron-lane linux
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { createHash } from 'node:crypto';
import {
  ENTITY_ARTIFACT_CURRENT_SCHEMA,
  parseEntityArtifact,
} from '../../apps/desktop/src/shared/entity-artifact';
import { MANAGED_SEQUENCE_CONTENT_FIELD } from '../../apps/desktop/src/shared/managed-sequence-document';
import { WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE } from '../../apps/desktop/src/shared/workspace-sync-errors';
import { homedir } from 'os';
import { join } from 'path';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';
import { fixturePath } from './fixtures/git-workspace';
import { deleteLimsEntityProjectionGraph, readLimsAuditEvents } from './helpers/lims-audit-oracle';
import {
  collectLimsRuntimeFailures,
  ensureOriginalProjectForRegistryFixture,
  openLimsRegistry,
  expandLimsRegistry,
  openImportWizard,
  openImportWizardAuto,
  loadDevScenario,
  dropSequenceFile,
  applyImport,
  proceedPastDestination,
  registryRow,
  registryDeclaredFieldCell,
} from './lims-shared';

async function pasteImportData(
  page: Page,
  electronApp: ElectronApplication,
  text: string
): Promise<void> {
  await electronApp.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);
  const box = page.locator('[data-testid="lims-import-paste-input"]');
  await box.click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(box).toHaveValue(text, { timeout: 5000 });
}

async function clickApplicationMenuItem(
  electronApp: ElectronApplication,
  label: string
): Promise<void> {
  await electronApp.evaluate(({ Menu }, itemLabel) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('No application menu set');
    const pending = [...menu.items];
    while (pending.length > 0) {
      const item = pending.shift()!;
      if (item.label === itemLabel) {
        item.click();
        return;
      }
      if (item.submenu) pending.push(...item.submenu.items);
    }
    throw new Error(`Menu item not found: ${itemLabel}`);
  }, label);
}

test.describe('LIMS slice workflows (part 2)', () => {
  test('imports a strain CSV with resolved genome evidence links and persists after reload', async ({
    page,
    electronApp,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);
    await loadDevScenario(page, 'demo');
    await expect(registryRow(page, 'demo-e2e509-strain-argf')).toBeVisible({
      timeout: 20000,
    });

    await page.getByTestId('files-button').click();
    await clickApplicationMenuItem(electronApp, 'Bulk Import Registry Records...');
    await expect(page.locator('[data-testid="lims-import-type-step"]')).toBeVisible();
    await page.locator('[data-testid="lims-import-type-strain"]').click();
    await expect(page.locator('[data-testid="lims-import-step-file"]')).toHaveAttribute(
      'data-active',
      'true'
    );
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-strains.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          [
            'Name',
            'Genotype',
            'Organism',
            'Parent Genome',
            'Supplied Hypothesis Genome',
            'Verified WGS Genome',
            'Plasmid Carried',
          ].join(','),
          [
            'E2E imported E2E-509 strain',
            'argFΔ; g.1414A>T',
            'Escherichia coli K-12 MG1655',
            'MG1655 parent region',
            'Demo supplied genome hypothesis',
            'Demo verified WGS',
            'pUC19',
          ].join(','),
        ].join('\n')
      ),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'E2E imported E2E-509 strain',
      { timeout: 15000 }
    );

    const strainRow = page.locator('[data-testid="lims-import-record-row-2"]');
    await expect(strainRow).toContainText('argFΔ; g.1414A>T');
    await expect(strainRow).toContainText('MG1655 parent region');
    await expect(strainRow).toContainText('pUC19');
    await applyImport(page, 'Add 1 strain');
    await expect(page.getByText('1 entities, 4 links, 0 skipped')).toBeVisible({ timeout: 20000 });

    const strains = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({
        kind: 'strain',
        nameLike: 'E2E imported E2E-509 strain',
      })
    );
    expect(strains).toHaveLength(1);
    const strain = strains[0];
    const artifact = strain.fields.artifact as { relativePath?: unknown };
    const sourceMetadata = strain.fields.sourceMetadata as {
      values?: { workspaceRootPath?: unknown };
    };
    expect(typeof artifact.relativePath).toBe('string');
    expect(typeof sourceMetadata.values?.workspaceRootPath).toBe('string');
    const artifactAbsolutePath = join(
      sourceMetadata.values?.workspaceRootPath as string,
      artifact.relativePath as string
    );
    expect(existsSync(artifactAbsolutePath)).toBe(true);
    const artifactDocument = parseEntityArtifact(readFileSync(artifactAbsolutePath, 'utf8'));
    const importedPreview = await page.evaluate(
      (id) => window.electronAPI.lims.getRegistryPreview({ entityId: id }),
      strain.id
    );
    expect(strain.schemaRevisionId).toEqual(expect.any(String));
    expect(artifactDocument).toMatchObject({
      schema: ENTITY_ARTIFACT_CURRENT_SCHEMA,
      id: strain.id,
      kind: 'strain',
      name: 'E2E imported E2E-509 strain',
      archived: false,
      schemaRevisionId: strain.schemaRevisionId,
      schemaSnapshot: importedPreview.schemaSnapshot,
    });
    expect(artifactDocument.relationships).toHaveLength(4);
    const summaryBeforeReload = await page.evaluate(
      (strainEntityId) => window.electronAPI.lims.getStrainGenomeSummary({ strainEntityId }),
      strain.id
    );
    expect(summaryBeforeReload.parentGenome?.name).toBe('MG1655 parent region');
    expect(summaryBeforeReload.hypothesisGenome?.name).toBe('Demo supplied genome hypothesis');
    expect(summaryBeforeReload.verifiedGenome?.name).toBe('Demo verified WGS');
    expect(summaryBeforeReload.gap.status).toBe('mismatch');
    expect(summaryBeforeReload.gap.mismatchCount).toBe(1);

    const linkedPreviews = await page.evaluate((strainEntityId) => {
      return Promise.all([
        window.electronAPI.lims.getRegistryPreview({ entityId: strainEntityId }),
        window.electronAPI.lims.getRegistryPreview({ entityId: 'demo-e2e509-plasmid-puc19' }),
      ]);
    }, strain.id);
    expect(linkedPreviews[0].incomingLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          link: expect.objectContaining({ type: 'carried_by' }),
          entity: expect.objectContaining({ id: 'demo-e2e509-plasmid-puc19', name: 'pUC19' }),
        }),
      ])
    );
    expect(linkedPreviews[1].outgoingLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          link: expect.objectContaining({ type: 'carried_by' }),
          entity: expect.objectContaining({ id: strain.id, name: 'E2E imported E2E-509 strain' }),
        }),
      ])
    );

    await page.locator('[data-testid="lims-registry-search"]').fill('E2E imported E2E-509');
    await expect(registryRow(page, strain.id)).toContainText('E2E imported E2E-509 strain', {
      timeout: 20000,
    });
    await registryRow(page, strain.id).click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'WGS verified with mismatch',
      { timeout: 20000 }
    );
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'Genome hypothesis disagrees with WGS',
      { timeout: 20000 }
    );

    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
    const summaryAfterReload = await page.evaluate(
      (strainEntityId) => window.electronAPI.lims.getStrainGenomeSummary({ strainEntityId }),
      strain.id
    );
    expect(summaryAfterReload.parentGenome?.name).toBe('MG1655 parent region');
    expect(summaryAfterReload.hypothesisGenome?.name).toBe('Demo supplied genome hypothesis');
    expect(summaryAfterReload.verifiedGenome?.name).toBe('Demo verified WGS');
    expect(summaryAfterReload.gap.status).toBe('mismatch');
    expect(existsSync(artifactAbsolutePath)).toBe(true);

    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.locator('[data-testid="lims-registry-search"]').fill('E2E imported E2E-509');
    await expect(registryRow(page, strain.id)).toBeVisible({ timeout: 20000 });
    await registryRow(page, strain.id).click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toContainText(
      'Genome hypothesis disagrees with WGS',
      { timeout: 20000 }
    );

    expect(await deleteLimsEntityProjectionGraph(electronApp, [strain.id])).toEqual({
      entities: 1,
      links: 4,
    });
    expect(
      await page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), strain.id)
    ).toEqual([]);
    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
    await expect
      .poll(() => page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), strain.id), {
        timeout: 20000,
      })
      .toEqual([
        expect.objectContaining({
          id: strain.id,
          kind: 'strain',
          name: 'E2E imported E2E-509 strain',
          registryId: strain.registryId,
          schemaRevisionId: strain.schemaRevisionId,
        }),
      ]);
    expect(existsSync(artifactAbsolutePath)).toBe(true);
    const rebuiltEvidence = await page.evaluate(
      (strainEntityId) => window.electronAPI.lims.getStrainGenomeSummary({ strainEntityId }),
      strain.id
    );
    expect(rebuiltEvidence.parentGenome?.name).toBe('MG1655 parent region');
    expect(rebuiltEvidence.hypothesisGenome?.name).toBe('Demo supplied genome hypothesis');
    expect(rebuiltEvidence.verifiedGenome?.name).toBe('Demo verified WGS');
    expect(rebuiltEvidence.gap).toMatchObject({ status: 'mismatch', mismatchCount: 1 });
    expect(failures).toEqual([]);
  });

  test('the Paste tab "First row is a header" toggle imports every row as data when unchecked (E2E-1078)', async ({
    page,
    electronApp,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');

    await page.locator('[data-testid="lims-import-data-tab-paste"]').click();
    const headerToggle = page.locator('[data-testid="lims-import-paste-has-header"]');
    await expect(headerToggle).toBeChecked();
    await headerToggle.uncheck();

    await pasteImportData(
      page,
      electronApp,
      ['Paste NH A\tGTAAAACGACGGCCAGT', 'Paste NH B\tCAGGAAACAGCTATGAC'].join('\n')
    );
    await page.locator('[data-testid="lims-import-paste-preview"]').click();

    await expect(page.locator('[data-testid="lims-import-step-review"]')).toHaveAttribute(
      'data-active',
      'true',
      { timeout: 10000 }
    );
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('2 oligos');

    await applyImport(page, 'Add 2 DNA oligos');
    await expect(page.getByText('2 entities, 0 links, 0 skipped')).toBeVisible();
    const rows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'Paste NH' })
    );
    expect(rows.map((row) => row.name).sort()).toEqual(['Paste NH A', 'Paste NH B']);
    expect(failures).toEqual([]);
  });

  test('re-importing an already-registered sequence EXPLAINS the duplicate and is never a dead grayed button', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const content = readFileSync(fixturePath('homingEndoTargets'), 'utf8');

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await page.evaluate(() => window.electronAPI.lims.resetRegistry());

    await openImportWizard(page, 'sequences');
    await dropSequenceFile(page, { name: 'dup-guard.gb', content });
    await applyImport(page);
    await expect
      .poll(
        async () =>
          page.evaluate(() =>
            window.electronAPI.lims
              .queryRegistrySummaries({ search: 'dup-guard', limit: 10 })
              .then((r) => r.totalCount)
          ),
        { timeout: 20000 }
      )
      .toBeGreaterThan(0);

    await openImportWizard(page, 'sequences');
    await dropSequenceFile(page, { name: 'dup-guard.gb', content });

    const reason = page.locator('[data-testid="lims-import-record-sequence-file-1-reason"]');
    await expect(reason).toBeVisible();
    await expect(reason).toContainText(/already|registry/i);

    const done = page.locator('[data-testid="lims-import-done"]');
    await expect(done).toBeVisible();
    await expect(done).toBeEnabled();

    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('0 new');

    await done.click();
    await expect(page.locator('[data-testid="lims-import-wizard"]')).toBeHidden({ timeout: 8000 });

    const total = await page.evaluate(() =>
      window.electronAPI.lims
        .queryRegistrySummaries({ search: 'dup-guard', limit: 50 })
        .then((r) => r.totalCount)
    );
    expect(total).toBe(1);
    expect(failures).toEqual([]);
  });

  test('imports a real file-backed sequence into a MANAGED workspace copy (relPath ≠ original path)', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    const looseDir = mkdtempSync(join(homedir(), '.waypoint-test', 'lims-seq-src-'));
    const loosePath = join(looseDir, 'managed-copy-source.gb');
    const fixtureContent = readFileSync(fixturePath('homingEndoTargets'), 'utf8');
    writeFileSync(loosePath, fixtureContent);

    try {
      await openLimsRegistry(page);
      await expandLimsRegistry(page);

      await openImportWizard(page, 'sequences');
      await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles(loosePath);

      await proceedPastDestination(page);
      await expect(page.locator('[data-testid="lims-import-record-sequence-file-1"]')).toBeVisible({
        timeout: 20000,
      });
      await applyImport(page);

      await expect
        .poll(
          async () =>
            (
              await page.evaluate(() =>
                window.electronAPI.lims.queryRegistrySummaries({
                  search: 'managed-copy-source',
                  representationKind: 'file_sequence',
                  kinds: ['sequence'],
                  limit: 10,
                })
              )
            ).totalCount,
          { timeout: 20000, message: 'file-backed DNA sequence never registered' }
        )
        .toBe(1);

      const registry = await page.evaluate(() =>
        window.electronAPI.lims.queryRegistrySummaries({
          search: 'managed-copy-source',
          representationKind: 'file_sequence',
          kinds: ['sequence'],
          limit: 10,
        })
      );
      const summary = registry.summaries[0];
      const openTarget = summary.representation.openTarget;
      expect(openTarget?.kind).toBe('managed_sequence');
      if (openTarget?.kind !== 'managed_sequence') {
        throw new Error('Imported sequence did not expose managed package authority.');
      }
      const marker = JSON.parse(
        readFileSync(join(openTarget.document.packageRoot, '.forge', 'plasmid.json'), 'utf8')
      ) as { product: { file: string } };
      const managedProductPath = join(openTarget.document.packageRoot, marker.product.file);

      expect(managedProductPath).not.toBe(loosePath);
      expect(managedProductPath.startsWith(looseDir)).toBe(false);
      expect(existsSync(managedProductPath)).toBe(true);

      expect(readFileSync(managedProductPath, 'utf8')).toBe(fixtureContent);

      expect(readFileSync(loosePath, 'utf8')).toBe(fixtureContent);

      expect(summary.registrationStatus).toBe('tracked');

      const expectedFileHash = `sha256:${createHash('sha256').update(fixtureContent).digest('hex')}`;
      await expect(async () => {
        const current = await page.evaluate(
          (entityId) => window.electronAPI.lims.getRegistryPreview({ entityId }),
          summary.id
        );
        expect(current.entity.fields[MANAGED_SEQUENCE_CONTENT_FIELD]).toEqual(
          expect.objectContaining({ fileContentHash: expectedFileHash })
        );
        const identity = current.summary.sequenceSummary;
        expect(identity?.fileContentHash).toBe(expectedFileHash);
        if (identity?.normalizedSequenceHash) {
          expect(identity.normalizedSequenceHash).toMatch(/^sha256:/);
          expect(identity.contentHash).toBe(identity.normalizedSequenceHash);
          expect(identity.fileContentHash).not.toBe(identity.normalizedSequenceHash);
        } else {
          expect(identity?.contentHash).toBeUndefined();
        }
      }).toPass({ timeout: 20_000 });

      const undo = page.locator('[data-testid="lims-undo-last-import"]');
      await expect(undo).toBeVisible();
      await expect(undo).toContainText('Undo registry registration');

      await page.locator('[data-testid="lims-registry-collapse"]').click();
      await page.locator('[data-testid="lims-registry-compact-search"]').fill(summary.name);
      await page.locator(`[data-testid="lims-registry-compact-open-${summary.id}"]`).click();
      await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({
        timeout: 30000,
      });
      await page.waitForSelector('[data-testid="sequence-minimap"]', { timeout: 30000 });
      await assertCanvasHasContentEventually(page, 'sequence-minimap', { minNonBackground: 500 });

      expect(failures).toEqual([]);
    } finally {
      rmSync(looseDir, { recursive: true, force: true });
    }
  });

  test('the Data step Paste tab imports pasted delimited primers, file-authoritatively', async ({
    page,
    electronApp,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');

    await page.locator('[data-testid="lims-import-data-tab-paste"]').click();
    await expect(page.locator('[data-testid="lims-import-paste-input"]')).toBeVisible();
    await pasteImportData(
      page,
      electronApp,
      [
        'Name\tSequence',
        'Paste Primer A\tGTAAAACGACGGCCAGT',
        'Paste Primer B\tCAGGAAACAGCTATGAC',
      ].join('\n')
    );
    await page.locator('[data-testid="lims-import-paste-preview"]').click();

    await expect(page.locator('[data-testid="lims-import-step-review"]')).toHaveAttribute(
      'data-active',
      'true',
      { timeout: 10000 }
    );
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('2 oligos');
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'Paste Primer A'
    );
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'GTAAAACGACGGCCAGT'
    );

    await applyImport(page, 'Add 2 DNA oligos');
    await expect(page.getByText('2 entities, 0 links, 0 skipped')).toBeVisible();

    const rows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'Paste Primer' })
    );
    expect(rows.map((row) => row.name).sort()).toEqual(['Paste Primer A', 'Paste Primer B']);

    for (const row of rows) {
      const artifact = (row.fields as { artifact?: { relativePath?: string } }).artifact;
      expect(artifact?.relativePath).toMatch(/^[^/]+\.primer\.json$/);
    }

    const workspaceRoots = await page.evaluate(() =>
      (
        window as unknown as {
          __workspaceStore: { getState: () => { folders: { path: string }[] } };
        }
      ).__workspaceStore
        .getState()
        .folders.map((f) => f.path)
    );
    for (const row of rows) {
      const artifact = (row.fields as { artifact?: { relativePath?: string } }).artifact;
      expect(
        workspaceRoots.some(
          (root) => artifact?.relativePath && existsSync(join(root, artifact.relativePath))
        )
      ).toBe(true);
    }
    const strayCsv = workspaceRoots.flatMap((root) =>
      existsSync(root) ? readdirSync(root).filter((n) => /^pasted-oligo\./i.test(n)) : []
    );
    expect(strayCsv).toEqual([]);
    expect(failures).toEqual([]);
  });

  test('filters via in-header Name search and Type multi-select picker, then clears', async ({
    page,
    workspace,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await page.evaluate(async (root) => {
      const [project] = await window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path = ?',
        [root]
      );
      if (!project) throw new Error('The filter fixture requires its registered project.');
      await window.electronAPI.lims.registerEntity({
        workspaceId: project.id,
        id: 'filter-alpha',
        kind: 'oligo',
        name: 'AlphaFilterPrimer',
        fields: {
          sequence: { mode: 'inline', bases: 'GTAAAACGACGGCCAGT', topology: 'linear', length: 17 },
          use: 'primer',
        },
      });
      await window.electronAPI.lims.registerEntity({
        workspaceId: project.id,
        id: 'filter-beta',
        kind: 'oligo',
        name: 'BetaFilterPrimer',
        fields: {
          sequence: { mode: 'inline', bases: 'CAGGAAACAGCTATGAC', topology: 'linear', length: 17 },
          use: 'primer',
        },
      });
      await window.electronAPI.lims.registerEntity({
        workspaceId: project.id,
        id: 'filter-plasmid',
        kind: 'plasmid',
        name: 'GammaFilterPlasmid',
        fields: {
          sequence: { mode: 'inline', bases: 'AAAACCCCGGGGTTTT', topology: 'linear', length: 16 },
        },
      });
    }, workspace.dir);

    await page.locator('[data-testid="lims-registry-search"]').fill('Filter');
    await expect(registryRow(page, 'filter-alpha')).toBeVisible({ timeout: 15000 });

    const header = page.locator('[data-testid="lims-registry-table-header"]');
    const headerHeight = async () => (await header.boundingBox())?.height ?? -1;
    const labelStateHeight = await headerHeight();
    expect(labelStateHeight).toBeGreaterThan(0);

    await page.locator('[data-testid="lims-registry-filter-toggle-name"]').click();
    const nameInput = page.locator('[data-testid="lims-registry-filter-input-name"]');
    await expect(nameInput).toBeVisible();
    expect(Math.abs((await headerHeight()) - labelStateHeight)).toBeLessThan(0.5);
    await nameInput.fill('AlphaFilter');
    expect(Math.abs((await headerHeight()) - labelStateHeight)).toBeLessThan(0.5);
    await expect(registryRow(page, 'filter-alpha')).toBeVisible();
    await expect(registryRow(page, 'filter-beta')).toHaveCount(0);
    await expect(registryRow(page, 'filter-plasmid')).toHaveCount(0);

    await nameInput.press('Escape');
    await expect(nameInput).toBeVisible();
    await expect(nameInput).toHaveValue('AlphaFilter');
    expect(Math.abs((await headerHeight()) - labelStateHeight)).toBeLessThan(0.5);

    await page.locator('[data-testid="lims-registry-clear-filters"]').click();
    await expect(nameInput).toBeHidden();
    expect(Math.abs((await headerHeight()) - labelStateHeight)).toBeLessThan(0.5);
    await page.locator('[data-testid="lims-registry-search"]').fill('Filter');
    await expect(registryRow(page, 'filter-plasmid')).toBeVisible({ timeout: 15000 });

    await page.locator('[data-testid="lims-registry-filter-toggle-kind"]').click();
    await page.locator('[data-testid="lims-registry-filter-option-kind-plasmid"]').check();
    await expect(registryRow(page, 'filter-plasmid')).toBeVisible({ timeout: 15000 });
    await expect(registryRow(page, 'filter-alpha')).toHaveCount(0);
    await expect(registryRow(page, 'filter-beta')).toHaveCount(0);

    const kindHeader = page.locator('[data-testid="lims-registry-sort-kind"]');
    await expect(kindHeader).toContainText('Plasmid');

    await page.locator('[data-testid="lims-registry-filter-option-kind-oligo"]').check();
    await expect(registryRow(page, 'filter-alpha')).toBeVisible();
    await expect(registryRow(page, 'filter-beta')).toBeVisible();
    await expect(kindHeader).toContainText('Oligo');

    expect(failures).toEqual([]);
  });

  test('a file-backed sequence import reveals the copied file in the workspace file tree', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    const looseDir = mkdtempSync(join(homedir(), '.waypoint-test', 'lims-seq-tree-src-'));
    const loosePath = join(looseDir, 'import-tree-check.gb');
    const fixtureContent = readFileSync(fixturePath('homingEndoTargets'), 'utf8');
    writeFileSync(loosePath, fixtureContent);

    try {
      await openLimsRegistry(page);
      await expandLimsRegistry(page);

      await openImportWizard(page, 'sequences');
      await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles(loosePath);

      await proceedPastDestination(page);
      await expect(page.locator('[data-testid="lims-import-record-sequence-file-1"]')).toBeVisible({
        timeout: 20000,
      });
      await applyImport(page);

      await expect
        .poll(
          async () =>
            (
              await page.evaluate(() =>
                window.electronAPI.lims.queryRegistrySummaries({
                  search: 'import-tree-check',
                  representationKind: 'file_sequence',
                  kinds: ['sequence'],
                  limit: 10,
                })
              )
            ).totalCount,
          { timeout: 20000, message: 'file-backed DNA sequence never registered' }
        )
        .toBe(1);

      await page.locator('[data-testid="lims-registry-collapse"]').click();
      await page.locator('[data-testid="files-button"]').click();

      await expect(
        page.locator('[data-testid="file-tree-item"]').filter({ hasText: 'import-tree-check' })
      ).toBeVisible({ timeout: 15000 });

      expect(failures).toEqual([]);
    } finally {
      rmSync(looseDir, { recursive: true, force: true });
    }
  });

  test('Escape inside a column-mapping dropdown closes the dropdown, NOT the whole import', async ({
    page,
    electronApp,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-data-tab-paste"]').click();
    await pasteImportData(page, electronApp, 'Name\tSequence\nESC-DD-A\tGTAAAACGACGGCCAGT');
    await page.locator('[data-testid="lims-import-paste-preview"]').click();
    await page
      .locator('[data-testid="lims-import-step-review"]')
      .waitFor({ state: 'attached', timeout: 8000 });

    const trigger = page.locator('[data-testid^="lims-import-colmap-"]').first();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');

    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('[data-testid="lims-import-wizard"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="lims-import-step-review"]')).toHaveAttribute(
      'data-active',
      'true'
    );
    expect(failures).toEqual([]);
  });

  test('Sequences door keeps a circular file as the base DNA sequence type', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);
    const content = readFileSync(fixturePath('smallCircular'), 'utf8');

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await page.evaluate(() => window.electronAPI.lims.resetRegistry());

    await openImportWizardAuto(page);
    await expect(page.locator('[data-testid="lims-import-type-step"]')).toBeVisible();
    await page.locator('[data-testid="lims-import-type-sequences"]').click();
    await expect(page.locator('[data-testid="lims-import-step-file"]')).toHaveAttribute(
      'data-active',
      'true'
    );

    await dropSequenceFile(page, { name: 'inferred-seq.gb', content });

    const kindLabel = page.locator('[data-testid="lims-import-record-sequence-file-1-kind"]');
    await expect(kindLabel).toHaveText('DNA sequence');
    await expect(kindLabel).not.toHaveJSProperty('tagName', 'SELECT');
    await expect(
      page.locator('[data-testid="lims-import-record-sequence-file-1-kind-evidence"]')
    ).toHaveCount(0);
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
        { timeout: 20000, message: 'base DNA sequence never registered' }
      )
      .toBe(1);
    const registry = await page.evaluate(() =>
      window.electronAPI.lims.queryRegistrySummaries({
        representationKind: 'file_sequence',
        kinds: ['sequence'],
        limit: 10,
      })
    );
    expect(registry.summaries[0].registrationStatus).toBe('tracked');
    expect(registry.summaries[0].name).toBe('inferred-seq');
    expect(registry.summaries[0].kind).toBe('sequence');
    expect(failures).toEqual([]);
  });

  test('Sequences door keeps a long linear file as the base DNA sequence type without another pick', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const content = readFileSync(fixturePath('linearReference'), 'utf8');

    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.evaluate(() => window.electronAPI.lims.resetRegistry());
    await openImportWizard(page, 'sequences');
    await dropSequenceFile(page, { name: 'ambiguous-region.gb', content });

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
        { timeout: 20000, message: 'linear DNA sequence never registered' }
      )
      .toBe(1);
    expect(failures).toEqual([]);
  });

  test('imports a sequence dropped via a REAL DragEvent (getPathForFile === "" — content-authoritative)', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    const content = readFileSync(fixturePath('homingEndoTargets'), 'utf8');

    await openLimsRegistry(page);
    await expandLimsRegistry(page);

    await openImportWizard(page, 'sequences');
    await dropSequenceFile(page, { name: 'dragged-plasmid.gb', content });
    await applyImport(page);

    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() =>
              window.electronAPI.lims.queryRegistrySummaries({
                search: 'dragged-plasmid',
                representationKind: 'file_sequence',
                kinds: ['sequence'],
                limit: 10,
              })
            )
          ).totalCount,
        { timeout: 20000, message: 'dropped sequence never registered (content path broken)' }
      )
      .toBe(1);
    const registry = await page.evaluate(() =>
      window.electronAPI.lims.queryRegistrySummaries({
        search: 'dragged-plasmid',
        representationKind: 'file_sequence',
        kinds: ['sequence'],
        limit: 10,
      })
    );
    const openTarget = registry.summaries[0].representation.openTarget;
    expect(openTarget?.kind).toBe('managed_sequence');
    if (openTarget?.kind !== 'managed_sequence') {
      throw new Error('Dropped sequence did not expose managed package authority.');
    }
    const marker = JSON.parse(
      readFileSync(join(openTarget.document.packageRoot, '.forge', 'plasmid.json'), 'utf8')
    ) as { product: { file: string } };
    const managedProductPath = join(openTarget.document.packageRoot, marker.product.file);

    expect(managedProductPath.startsWith('/')).toBe(true);
    expect(existsSync(managedProductPath)).toBe(true);

    expect(readFileSync(managedProductPath, 'utf8')).toBe(content);
    expect(registry.summaries[0].registrationStatus).toBe('tracked');

    expect(registry.summaries[0].name).toBe('dragged-plasmid');
    expect(failures).toEqual([]);
  });

  test('a per-tab column-mapping edit SURVIVES switching tabs — no silent lost edit', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);

    const buffer = readFileSync(
      join(__dirname, '../../test-fixtures/lims-import/primers-and-strains-multitab.xlsx')
    );
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'primers-and-strains-multitab.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    });

    await expect(page.locator('[data-testid="lims-import-tab-strip"]')).toBeVisible();
    await page.locator('[data-testid="lims-import-next"]').click();
    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-active-tab-name"]')).toHaveText('Primers');

    const notesTrigger = page.locator('[data-testid="lims-import-colmap-Notes"]');
    await expect(notesTrigger).toHaveAttribute('data-value', 'fields.notes');
    await notesTrigger.click();
    await expect(page.locator('[data-testid="lims-import-colmenu-Notes"]')).toBeVisible();

    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[data-testid="lims-import-colopt-Notes-note"]')?.click();
      document.querySelector<HTMLElement>('[data-testid="lims-import-tab-Strains"]')?.click();
    });
    await page.locator('[data-testid="lims-import-tab-Primers"]').click();
    await expect(page.locator('[data-testid="lims-import-active-tab-name"]')).toHaveText('Primers');

    await expect(page.locator('[data-testid="lims-import-colmap-Notes"]')).toHaveAttribute(
      'data-value',
      ''
    );
    expect(failures).toEqual([]);
  });

  test('assigns sequential registry IDs to imported oligos and previews them in the wizard', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'e2e-seq-ids.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Name,Sequence',
          'E2E SeqId 1,ACGTACGTACGT',
          'E2E SeqId 2,TTTTGGGGCCCC',
          'E2E SeqId 3,AAAACCCCGGGG',
        ].join('\n')
      ),
    });

    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();

    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText(/o0*\d+/i);
    await applyImport(page);
    await expect(page.getByText('3 entities, 0 links, 0 skipped')).toBeVisible({ timeout: 20000 });

    const oligos = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E SeqId' })
    );
    const nums = oligos
      .map((o) => o.registryId)
      .filter((id): id is string => Boolean(id))
      .map((id) => Number(id.replace(/\D/g, '')))
      .sort((a, b) => a - b);

    expect(nums).toHaveLength(3);
    expect(nums[1]).toBe(nums[0] + 1);
    expect(nums[2]).toBe(nums[1] + 1);
    expect(failures).toEqual([]);
  });

  test('an applied primer import materializes a durable destination-owned .primer.json file + global registry entry', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'e2e-durable.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(['Name,Sequence', 'E2E Durable Global,GTAAAACGACGGCCAGT'].join('\n')),
    });
    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await applyImport(page);
    await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible({ timeout: 20000 });

    const rows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'E2E Durable Global' })
    );
    expect(rows).toHaveLength(1);
    const artifactRelativePath = (rows[0].fields as { artifact?: { relativePath?: string } })
      .artifact?.relativePath;
    expect(artifactRelativePath).toMatch(/^[^/]+\.primer\.json$/);

    const workspaceRoots = await page.evaluate(() =>
      (
        window as unknown as {
          __workspaceStore: { getState: () => { folders: { path: string }[] } };
        }
      ).__workspaceStore
        .getState()
        .folders.map((f) => f.path)
    );
    expect(
      workspaceRoots.some(
        (root) =>
          typeof artifactRelativePath === 'string' &&
          [join(root, artifactRelativePath), join(root, 'primers', artifactRelativePath)].some(
            existsSync
          )
      )
    ).toBe(true);
    expect(failures).toEqual([]);
  });

  test('imports a strain table whose "Plasmid Carried" references absent plasmids (they hang, not block)', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);

    await openImportWizard(page, 'strain');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-strains-carried.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Name,Genotype,Plasmid Carried',
          'E2E Carrier A,MATa ura3,pE2E-absent-1',
          'E2E Carrier B,MATalpha his3,pE2E-absent-2',
        ].join('\n')
      ),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();

    await expect(page.locator('[data-testid="lims-import-next"]')).toBeEnabled();
    await applyImport(page);

    await expect(page.getByText('2 entities, 0 links, 0 skipped')).toBeVisible({ timeout: 20000 });
    const strains = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'strain', nameLike: 'E2E Carrier' })
    );
    expect(strains.map((s) => s.name).sort()).toEqual(['E2E Carrier A', 'E2E Carrier B']);
    expect(failures).toEqual([]);
  });

  test('dropping a file on the registry opens the type-first wizard, then imports it', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);

    await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="lims-panel"]');
      if (!panel) throw new Error('lims-panel not mounted');
      const content = ['Name,Sequence', 'E2E Dropped Primer,GTAAAACGACGGCCAGT'].join('\n');
      const file = new File([content], 'dropped-primers.csv', { type: 'text/csv' });
      const dt = new DataTransfer();
      dt.items.add(file);
      panel.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
      );
    });

    await expect(page.locator('[data-testid="lims-import-type-step"]')).toBeVisible({
      timeout: 10000,
    });

    await page.locator('[data-testid="lims-import-type-oligo"]').click();
    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'E2E Dropped Primer'
    );
    await applyImport(page, 'Add 1 DNA oligo');
    await expect
      .poll(
        async () => {
          try {
            return (
              await page.evaluate(() =>
                window.electronAPI.lims.queryEntities({
                  kind: 'oligo',
                  nameLike: 'E2E Dropped Primer',
                })
              )
            ).length;
          } catch (error) {
            if (String(error).includes(WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE)) return null;
            throw error;
          }
        },
        { timeout: 20000, message: 'dropped primer never registered' }
      )
      .toBe(1);
    expect(failures).toEqual([]);
  });

  test('applies the raw headerless primer TSV scenario through the importer path', async ({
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
      await scenarios.applyDevScenarioPreset('lims-headerless-primer-tsv-import');
    });

    const headerlessRows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({
        kind: 'oligo',
        nameLike: 'M13uni',
        limit: 10,
      })
    );
    expect(
      headerlessRows
        .map((row) => ({
          name: row.name,
          bases:
            row.fields.sequence &&
            typeof row.fields.sequence === 'object' &&
            'bases' in row.fields.sequence
              ? row.fields.sequence.bases
              : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    ).toEqual([
      {
        name: 'M13uni_F',
        bases: 'GTAAAACGACGGCCAGTACGTTGTAAAACG',
      },
      {
        name: 'M13uni_R',
        bases: 'CAGGAAACAGCTATGACCATGATTACGCC',
      },
    ]);

    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.locator('[data-testid="lims-registry-search"]').fill('M13uni_F');
    await expect(
      registryRow(page, headerlessRows.find((row) => row.name === 'M13uni_F')!.id)
    ).toContainText('M13uni_F', { timeout: 15000 });
    await registryRow(page, headerlessRows.find((row) => row.name === 'M13uni_F')!.id).click();
    const importedOligo = headerlessRows.find((row) => row.name === 'M13uni_F')!;
    const preview = await page.evaluate(
      (id) => window.electronAPI.lims.getRegistryPreview({ entityId: id }),
      importedOligo.id
    );
    const sequenceField = preview.schemaSnapshot.fields.find((field) => field.key === 'sequence');
    expect(sequenceField).toMatchObject({ type: 'dna_sequence', required: true });
    const sequenceRow = page
      .getByTestId('lims-registry-record-fields')
      .locator('dt')
      .filter({ hasText: sequenceField!.label })
      .locator('..');
    await expect(sequenceRow).toContainText('GTAAAACGACGGCCAGTACGTTGTAAAACG', {
      timeout: 15000,
    });
    await expect(sequenceRow.locator('input, textarea, button')).toHaveCount(0);
    expect(failures).toEqual([]);
  });

  test('a malformed field value BLOCKS that row in the real wizard (M3 — malformed ≠ missing)', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await expandLimsRegistry(page);
    await page.evaluate(() => window.electronAPI.lims.resetRegistry());

    await openImportWizard(page, 'oligo');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'malformed-oligo.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(['Name,Sequence', 'Bad Oligo,ZZZ123-not-dna'].join('\n')),
    });
    await proceedPastDestination(page);
    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible();

    const reason = page.locator('[data-testid="lims-import-record-row-2-reason"]');
    await expect(reason).toBeVisible();
    await expect(reason).toContainText(/invalid|malformed|DNA/i);
    await expect(page.locator('[data-testid="lims-import-next"]')).toBeDisabled();

    const total = await page.evaluate(() =>
      window.electronAPI.lims.queryRegistrySummaries({ limit: 10 }).then((r) => r.totalCount)
    );
    expect(total).toBe(0);
    expect(failures).toEqual([]);
  });

  test('opens the visible primer CSV scenario into review before applying', async ({ page }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);
    await loadDevScenario(page, 'primer-csv');

    await expect(page.locator('[data-testid="lims-import-plan-overlay"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="lims-import-plan-source"]')).toContainText(
      'primers-alt-headers.csv'
    );
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('8 oligos');
    await expect(page.locator('[data-testid="lims-import-status-line"]')).toContainText('8 new');
    await expect(page.locator('[data-testid="lims-import-source-table"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText('OL001');
    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'ATGCGATCGATCGATCG'
    );

    await applyImport(page);
    await expect(page.getByText('8 entities, 0 links, 0 skipped')).toBeVisible({
      timeout: 20000,
    });
    const imported = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'oligo', nameLike: 'OL001', limit: 5 })
    );
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      kind: 'oligo',
      name: 'OL001',
      fields: expect.objectContaining({
        use: 'primer',
        sequence: expect.objectContaining({
          mode: 'inline',
          bases: 'ATGCGATCGATCGATCG',
        }),
      }),
    });
    await page.locator('[data-testid="lims-registry-search"]').fill('OL001');
    await expect(registryRow(page, imported[0].id)).toContainText('OL001', { timeout: 15000 });
    await expandLimsRegistry(page);
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await page.getByTestId('lims-registry-filter-option-kind-oligo').check();
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await expect(await registryDeclaredFieldCell(page, imported[0].id, 'Sequence')).toHaveText(
      'ATGCGATCGATCGATCG',
      {
        timeout: 15000,
      }
    );
    expect(failures).toEqual([]);
  });

  test('blocks unresolved strain evidence links in the visible import overlay', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await openLimsRegistry(page);

    await openImportWizard(page, 'strain');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'lims-e2e-unresolved-strains.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          [
            'Name',
            'Genotype',
            'Parent Genome',
            'Supplied Hypothesis Genome',
            'Verified WGS Genome',
          ].join(','),
          [
            'E2E unresolved evidence strain',
            'argFΔ',
            'Missing parent',
            'Missing hypothesis',
            'Missing WGS',
          ].join(','),
        ].join('\n')
      ),
    });
    await proceedPastDestination(page);

    await expect(page.locator('[data-testid="lims-import-record-row-2"]')).toContainText(
      'E2E unresolved evidence strain',
      { timeout: 15000 }
    );

    await expect(page.locator('[data-testid="lims-import-next"]')).toBeDisabled();

    const strains = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({
        kind: 'strain',
        nameLike: 'E2E unresolved evidence strain',
      })
    );
    expect(strains).toHaveLength(0);
    expect(failures).toEqual([]);
  });

  test('a multi-record FASTA fails closed in the LIMS wizard — nothing is registered', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
    await openLimsRegistry(page);
    await openImportWizard(page, 'sequences');
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: 'e2e-multi.fasta',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        ['>E2E_MultiFasta_A', 'ACGTACGTACGTACGT', '>E2E_MultiFasta_B', 'TTTTGGGGCCCCAAAA'].join(
          '\n'
        )
      ),
    });

    await proceedPastDestination(page);
    const record = page.locator('[data-testid="lims-import-record-sequence-file-1"]');
    await expect(record).toBeVisible({ timeout: 20000 });

    await expect(record).toHaveAttribute('title', /contains 2 sequences/i);
    await expect(page.locator('[data-testid="lims-import-next"]')).toBeDisabled();

    const rows = await page.evaluate(() =>
      window.electronAPI.lims.queryEntities({ kind: 'sequence', nameLike: 'E2E_MultiFasta' })
    );
    expect(rows).toHaveLength(0);
    expect(failures).toEqual([]);
  });

  test('materializes the git-readable LIMS export through real Electron IPC', async ({
    electronApp,
    page,
    workspace,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

    await expect
      .poll(
        async () => {
          const rows = await page.evaluate((workspacePath) => {
            return window.electronAPI.db.select<Array<{ id: number }>>(
              `SELECT id FROM workspaces WHERE path = ? LIMIT 1`,
              [workspacePath]
            );
          }, workspace.dir);
          return rows[0]?.id ?? null;
        },
        { timeout: 15000, message: 'workspace row should exist before LIMS registration' }
      )
      .not.toBeNull();
    const workspaceRows = await page.evaluate((workspacePath) => {
      return window.electronAPI.db.select<Array<{ id: number }>>(
        `SELECT id FROM workspaces WHERE path = ? LIMIT 1`,
        [workspacePath]
      );
    }, workspace.dir);
    const workspaceId = workspaceRows[0].id;

    const registered = await page.evaluate((id) => {
      return window.electronAPI.lims.registerEntity({
        id: 'e2e-export-primer',
        kind: 'oligo',
        name: 'E2E Export Primer',
        workspaceId: id,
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
    }, workspaceId);
    expect(registered).toMatchObject({ id: 'e2e-export-primer', workspaceId });

    const logDir = join(workspace.dir, '.waypoint', 'lims', 'log');
    await expect
      .poll(
        () =>
          existsSync(logDir)
            ? readdirSync(logDir).filter((name) => name.endsWith('.jsonl')).length
            : 0,
        { timeout: 15000, message: 'LIMS export JSONL log should be materialized' }
      )
      .toBeGreaterThan(0);
    const logText = readdirSync(logDir)
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
      .map((name) => readFileSync(join(logDir, name), 'utf8'))
      .join('\n');
    expect(logText).toContain('"schema":"waypoint.lims.event.v1"');
    expect(logText).toContain('"eventType":"entity_registered"');
    expect(logText).toContain('E2E Export Primer');

    const csvPath = join(workspace.dir, '.waypoint', 'lims', 'sheets', 'oligos.csv');
    await expect
      .poll(() => (existsSync(csvPath) ? readFileSync(csvPath, 'utf8') : ''), {
        timeout: 15000,
        message: 'LIMS oligo sheet should be materialized',
      })
      .toContain('E2E Export Primer');
    const auditRows = await readLimsAuditEvents(electronApp, {
      subjectId: 'e2e-export-primer',
    });
    expect(auditRows).toEqual([
      expect.objectContaining({
        eventType: 'entity_registered',
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    expect(failures).toEqual([]);
  });
});

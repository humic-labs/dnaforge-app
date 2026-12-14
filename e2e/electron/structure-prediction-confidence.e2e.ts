// @electron-lane linux
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { copyFileSync, readFileSync, readdirSync } from 'node:fs';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';
import { openStructureSettings, closeStructureSettings } from './helpers/structure-viewer-controls';
import { MOLECULAR_DOCUMENT_SUFFIX } from '../../apps/desktop/src/shared/molecular-document';
import { workspaceFileTreeReadinessEntry } from './helpers/workspace-file-tree-readiness';

const sequence = 'MKRISTTITTTITITTGNGAG';
const cif = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/alphafold/AF-P0AD86-F1-model_v6.cif'),
  'utf8'
);
const sha = (text: string, kind: 'md5' | 'sha256' = 'sha256') =>
  createHash(kind).update(text).digest('hex');
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'prediction-confidence',
      fixture: 'smallCircular',
    });
    copyFileSync(
      join(
        __dirname,
        '../../test-fixtures/structure-complexes/alphafold/AF-P0AD86-F1-model_v6.cif'
      ),
      join(workspace.dir, 'prediction.cif')
    );
    workspace.git('add .');
    workspace.git('commit -m "Add sequence and unchanged prediction coordinates"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

for (const entry of ['sequence context menu', 'standalone coordinate file'] as const) {
  test(`${entry} retains prediction confidence through AI conversion and native reopen`, async ({
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    const requests: unknown[] = [];
    const watch = (surface: typeof page) => {
      surface.on('pageerror', (error) => errors.push(error.message));
      surface.on('console', (message) => {
        if (
          message.type() === 'error' &&
          /Molstar|WebGL|render transaction|structure.*failed/i.test(message.text())
        )
          errors.push(message.text());
      });
      surface.on('response', (response) => {
        if (response.url().includes('/external/') && response.status() >= 400)
          errors.push(`${response.status()} ${response.url()}`);
      });
    };
    watch(page);
    await page.route('**/external/fetch', (route) => {
      const body = route.request().postDataJSON();
      if (body.provider !== 'uniprot' || body.external_id !== 'P0AD86') return route.continue();
      return route.fulfill({
        json: {
          external_resource_id: 'prediction-confidence-uniprot-P0AD86',
          provider: 'uniprot',
          external_id: 'P0AD86',
          cache_hit: true,
          license: null,
          attribution: null,
          metadata: {},
          xref_count: 0,
          binding_id: null,
        },
      });
    });
    await page.route('**/external/resource/by-external-id**', (route) => {
      const url = new URL(route.request().url());
      if (
        url.searchParams.get('provider') !== 'uniprot' ||
        url.searchParams.get('external_id') !== 'P0AD86'
      )
        return route.continue();
      return route.fulfill({
        json: {
          id: 'prediction-confidence-uniprot-P0AD86',
          provider: 'uniprot',
          external_id: 'P0AD86',
          external_url: 'https://www.uniprot.org/uniprotkb/P0AD86/entry',
          data_file_id: null,
          version_identifier: 'fixture',
          etag: 'fixture',
          license: null,
          attribution: null,
          metadata: {},
          fetched_at: '2026-11-03T00:00:00Z',
          last_checked: '2026-11-03T00:00:00Z',
        },
      });
    });
    await page.route('**/external/uniprot/by-sequence', async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({
        json: {
          md5: sha(sequence, 'md5'),
          query_identity: {
            kind: 'protein_sequence',
            normalized_length: sequence.length,
            checksum_md5: sha(sequence, 'md5'),
            checksum_sha256: sha(sequence),
            canonical_form: 'waypoint-protein-v2',
            canonical_lookup_sequence: sequence,
            canonical_form_applied: true,
            ineligible: false,
            evidence: [],
          },
          hits: [
            {
              accession: 'P0AD86',
              reviewed: true,
              pdb_ids: [],
              pdb_xrefs: [],
              match_evidence: {
                kind: 'exact_sequence_checksum',
                checksum_md5: sha(sequence, 'md5'),
                sequence_identity: 1,
                rank: 0,
                rank_reasons: ['checksum_match', 'reviewed'],
              },
            },
          ],
        },
      });
    });
    await page.route('**/external/alphafold/validate', (route) =>
      route.fulfill({
        json: {
          accession: 'P0AD86',
          exists: true,
          mean_plddt: 84.5,
          latest_version: 6,
          cif_url: 'https://alphafold.ebi.ac.uk/files/AF-P0AD86-F1-model_v6.cif',
        },
      })
    );
    await page.route('**/external/structure/bytes', (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      expect(body.provider).toBe('alphafold');
      return route.fulfill({
        status: 200,
        contentType: 'text/plain',
        headers: { 'X-Structure-Format': 'mmcif' },
        body: cif,
      });
    });
    const arrivalDocument = () => {
      try {
        const name = workspaceFileTreeReadinessEntry(
          workspace.dir,
          join(workspace.dir, 'prediction.cif'),
          sha(cif)
        );
        return name.endsWith(MOLECULAR_DOCUMENT_SUFFIX) ? name : null;
      } catch {
        return null;
      }
    };
    await expect.poll(arrivalDocument).not.toBeNull();
    const arrival = arrivalDocument()!;
    if (entry === 'sequence context menu') {
      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'Proteins' }).click();
      await page
        .getByRole('menu', { name: 'Proteins actions' })
        .getByRole('menuitem', { name: 'Create', exact: true })
        .click();
      const creation = page.getByTestId('protein-creation-tab');
      await creation.getByTestId('protein-draft-name').fill('thrL prediction regression');
      await creation.getByTestId('protein-draft-sequence').fill(sequence);
      await creation.getByTestId('protein-draft-save').click();
      await expect(page.getByTestId('protein-sequence-tab')).toBeVisible();
      await page.getByTestId('protein-residue-1').click({ button: 'right' });
      await page.getByTestId('protein-menu-view-structure').click();
      const row = page.getByTestId('structure-candidate-row').filter({ hasText: 'P0AD86' });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await row.click();
    } else {
      await page
        .locator(
          `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(join(workspace.dir, arrival))}]`
        )
        .dblclick();
    }
    const panel = page.getByTestId('structure-3d-panel').filter({ visible: true });
    const expectConfidence = async (surface: typeof page) => {
      const viewer = surface.getByTestId('structure-3d-panel').filter({ visible: true });
      await expect(viewer).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
      await expectScientificMolstarDraw(surface);
      await expect(surface.getByTestId('structure-color-key')).toContainText('pLDDT');
      await expect(surface.getByTestId('structure-color-key')).not.toContainText('B-factor');
      const settings = await openStructureSettings(surface, viewer);
      const labels = await settings
        .getByTestId('color-mode-select')
        .locator('option')
        .allTextContents();
      expect(labels).toContain('pLDDT');
      expect(labels).not.toContain('B-factor');
      await closeStructureSettings(surface);
    };
    await expectConfidence(page);
    await test
      .info()
      .attach('prediction-before-ai', { body: await page.screenshot(), contentType: 'image/png' });
    await panel.getByTestId('structure-ask-agent').click();
    await expect(page.getByTestId('ask-ai-picker')).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('Escape');
    await expectConfidence(page);
    const savedPaths = () =>
      readdirSync(workspace.dir, { recursive: true, encoding: 'utf8' }).filter((path) =>
        path.endsWith(MOLECULAR_DOCUMENT_SUFFIX)
      );
    const created = () => savedPaths().filter((path) => path !== arrival);
    await expect.poll(() => created().length).toBe(entry === 'sequence context menu' ? 1 : 0);
    const documentPath = join(
      workspace.dir,
      entry === 'sequence context menu' ? created()[0] : arrival
    );
    const savedBytes = readFileSync(documentPath, 'utf8');
    const saved = JSON.parse(savedBytes);
    const snapshot = saved.history.find(
      (item: { referenceId: string }) => item.referenceId === saved.currentReferenceId
    ).snapshot;
    expect(snapshot.coordinates.sha256).toBe(sha(cif));
    if (entry === 'sequence context menu') expect(snapshot.source.source).toBe('alphafold');
    await test
      .info()
      .attach('prediction-after-ai', { body: await page.screenshot(), contentType: 'image/png' });
    const restarted = await relaunchElectron();
    watch(restarted);
    await fileTreeItemByName(restarted, basename(documentPath)).dblclick();
    await expectConfidence(restarted);
    expect(readFileSync(documentPath, 'utf8')).toBe(savedBytes);
    expect(errors).toEqual([]);
    await test.info().attach('prediction-reopened', {
      body: await restarted.screenshot(),
      contentType: 'image/png',
    });
    await test.info().attach('prediction-state', {
      body: JSON.stringify({
        entry,
        source: snapshot.source,
        coordinateSha256: snapshot.coordinates.sha256,
        requests,
        errors,
      }),
      contentType: 'application/json',
    });
  });
}

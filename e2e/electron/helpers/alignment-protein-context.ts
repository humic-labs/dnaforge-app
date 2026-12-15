import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { expect, test, type Page } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

interface DiagnosticPanel {
  tabs: Array<{
    entityId: string;
    structureInspection?: {
      request: { entityId: string; residueMolecule: unknown };
      selections: unknown;
      candidateId: unknown;
      focusSelectionId: unknown;
    };
  }>;
}

interface DiagnosticLink {
  structureId: string;
  bindingId: string;
  structureViewId: string;
  ownerId: string;
  sequenceDocumentId: string;
  residueMolecule: unknown;
  residueTargets?: Array<{ residues?: Array<{ position: number }> }>;
}

const genbank = readFileSync(
  resolve(__dirname, '../../../test-fixtures/sequences/linear/structure-s288c-vps8-ape-label.gb'),
  'utf8'
);
const sequence = parseGenBankFull(genbank);
const cif = readFileSync(
  resolve(
    __dirname,
    '../../../test-fixtures/structure-complexes/alphafold/AF-P39702-F1-model_v6.cif'
  ),
  'utf8'
);

export async function verifyAlignmentProteinContext(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
  );
  await page.evaluate(
    async ({ sequence, genbank, cif, checksum }) => {
      const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
      const scenario = scenarios.staleAlignmentSession({ isStale: false });
      const id = scenario.alignment.documentId;
      scenario.sequences[id] = sequence;
      scenario.canvas.tabs[0].label = 'E2E-3191 VPS8 reference';
      scenario.sequenceSources[id].name = 'E2E-3191 VPS8 reference';
      scenario.files[scenario.alignment.sourcePath] = genbank;
      scenario.alignment.storedChecksum = checksum;
      scenario.alignment.sessions[0].name = 'VPS8 clone verification';
      const track = scenario.alignment.sessions[0].tracks[0];
      track.label = 'E2E-3191 Clone 7';
      const reference = sequence.sequence.toUpperCase();
      track.mutations = [257, 326].map((position) => ({
        id: `e2e3191-sub-${position}`,
        position,
        type: 'substitution',
        length: 1,
        referenceBase: reference[position - 1],
        alternateBase: reference[position - 1] === 'A' ? 'G' : 'A',
      }));
      const query = [...reference];
      for (const change of track.mutations) query[change.position - 1] = change.alternateBase;
      track.alignment = {
        ...track.alignment,
        alignedReference: reference,
        alignedQuery: query.join(''),
        coverageStart: 1,
        coverageEnd: reference.length,
      };
      const secondMutation = { ...track.mutations[1], id: 'e2e3191-clone8-sub-326' };
      const clone8Sequence = [...reference];
      clone8Sequence[secondMutation.position - 1] = secondMutation.alternateBase;
      scenario.alignment.sessions[0].tracks.push({
        ...track,
        id: 'e2e3191-clone8',
        label: 'E2E-3191 Clone 8',
        queryPath: '/mock/test/workspace/e2e3191-clone8.fasta',
        mutations: [secondMutation],
        alignment: { ...track.alignment, alignedQuery: clone8Sequence.join('') },
      });
      scenario.files['/mock/test/workspace/e2e3191-clone8.fasta'] =
        `>Clone 8\n${clone8Sequence.join('')}\n`;
      await scenarios.applyScenarioDev(scenario);
      window.__test!.setStructureDrawerResolverResultForTest({
        source: 'uniprot_xref',
        identity: 1,
        accession: 'P39702',
        structure: { kind: 'data', format: 'cif', data: cif },
      });
    },
    {
      sequence,
      genbank,
      cif,
      checksum: `sha256:${createHash('sha256').update(genbank).digest('hex')}`,
    }
  );
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const documentId = await page.getByTestId('sequence-loaded').getAttribute('data-document-id');
  if (!documentId) throw new Error('The visible source sequence has no document identity.');
  await page.getByTestId('toolbar-alignments').click();
  const mutations = page.getByRole('listbox', { name: 'Mutations', exact: true });
  await expect(mutations.getByRole('option')).toHaveCount(2);
  await mutations.getByRole('option').first().click();
  await page.getByRole('button', { name: 'View protein context', exact: true }).click();
  await expect(mutations).toBeVisible();
  const drawer = page.getByTestId('structure-inspection-pane');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('structure-variant-context')).toContainText('E2E-3191 Clone 7');
  await expect(drawer.getByTestId('structure-variant-context')).toContainText('residue 86');
  const panel = drawer.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 30_000 });
  await expect(page.locator('[role="tab"][data-tab-type="structure"]')).toHaveCount(1);
  const sourceBounds = await mutations.boundingBox();
  const proteinBounds = await drawer.boundingBox();
  expect(sourceBounds).not.toBeNull();
  expect(proteinBounds).not.toBeNull();
  expect(sourceBounds!.x + sourceBounds!.width).toBeLessThanOrEqual(proteinBounds!.x);
  const viewerCanvas = await panel.locator('canvas').last().elementHandle();
  const structureId = await panel.getAttribute('data-structure-id');
  if (!structureId) throw new Error('The linked structure did not mount');
  const selectedAtoms = () =>
    page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.getActiveMolstarSelectedResiduesForTest(id),
      structureId
    );
  try {
    await expect.poll(selectedAtoms).toMatchObject({
      ok: true,
      residues: [{ position: 86, compId: 'GLY', selectedAtomCount: 4, totalResidueAtomCount: 4 }],
    });
  } catch (error) {
    try {
      const readback = await page.evaluate(
        async ({ documentId, structureId }) => {
          const api = (window as unknown as DesktopTestWindow).__test;
          const attrs = await api.getStructureAttrsForTest(structureId);
          const pane = Array.from(document.querySelectorAll('[data-structure-id]')).find(
            (element) => element.getAttribute('data-structure-id') === structureId
          );
          const physicalKey = pane
            ?.querySelector('[data-structure-key]')
            ?.getAttribute('data-structure-key');
          const registrationId = pane
            ?.closest('[data-structure-agent-host]')
            ?.getAttribute('data-structure-agent-host');
          const canvas = api.getCanvasStore();
          const links = await api.getStructureLinksForTest();
          return {
            documentId,
            structureId,
            physicalKey,
            registrationId,
            sequenceSelections: await api.getSequenceResidueSelections(documentId),
            interaction: await api.getStructureInteractionState(structureId),
            registeredInteraction: registrationId
              ? await api.getStructureInteractionState(registrationId)
              : null,
            nativeSelection: await api.getActiveMolstarSelectedResiduesForTest(
              physicalKey ?? structureId
            ),
            selectedDom: api.getStructureDrawerSelectedResidueDomForTest(structureId),
            attrs: attrs && {
              source: attrs.source,
              sourceId:
                attrs.sourceId?.length > 200
                  ? { length: attrs.sourceId.length, prefix: attrs.sourceId.slice(0, 50) }
                  : attrs.sourceId,
              providerIdentityKey: attrs.providerIdentityKey,
              coordinateSha256: attrs.coordinateSha256,
              inlineCoordinateLength: attrs.structureData?.length,
              structureBinding: attrs.structureBinding,
              structureViewIdentity: attrs.structureViewIdentity,
              molecularDocumentDraftId: attrs.molecularDocumentDraftId,
              labelAsymIds: attrs.labelAsymIds,
              authAsymIds: attrs.authAsymIds,
              pdbEntityId: attrs.pdbEntityId,
              hasSavedScene: Boolean(attrs.molViewSpec),
              view: attrs.view,
            },
            inspections: (Object.values(canvas.panels) as DiagnosticPanel[]).flatMap((panel) =>
              panel.tabs.flatMap((tab) => {
                const inspection = tab.structureInspection;
                return inspection
                  ? [
                      {
                        entityId: tab.entityId,
                        requestEntityId: inspection.request.entityId,
                        molecule: inspection.request.residueMolecule,
                        selections: inspection.selections,
                        candidateId: inspection.candidateId,
                        focusSelectionId: inspection.focusSelectionId,
                      },
                    ]
                  : [];
              })
            ),
            links: Object.entries(links as Record<string, DiagnosticLink>).map(([key, link]) => ({
              key,
              structureId: link.structureId,
              bindingId: link.bindingId,
              structureViewId: link.structureViewId,
              ownerId: link.ownerId,
              sequenceDocumentId: link.sequenceDocumentId,
              residueMolecule: link.residueMolecule,
              residueTargets: link.residueTargets?.map((target) => ({
                ...target,
                residues: target.residues && {
                  count: target.residues.length,
                  inspected: target.residues.filter((residue) =>
                    [86, 109].includes(residue.position)
                  ),
                },
              })),
            })),
            highlight: (window as unknown as DesktopTestWindow)
              .__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__,
            plugin: await api.getStructurePluginSummary(physicalKey ?? structureId),
          };
        },
        { documentId, structureId }
      );
      const body = JSON.stringify(readback, null, 2);
      await test.info().attach('alignment-protein-selection', {
        body,
        contentType: 'application/json',
      });
      console.error('[alignment-protein-selection]', body);
    } catch (diagnosticError) {
      console.error('Selection diagnostic collection failed:', String(diagnosticError));
    }
    throw error;
  }
  await expect(drawer.getByTestId('structure-variant-mapping-status')).toHaveText(
    'All selected residues have mapped structure coordinates.'
  );

  await mutations.getByRole('option').nth(1).click();
  await expect(drawer.getByTestId('structure-variant-context')).toContainText('residue 109');
  await expect.poll(selectedAtoms).toMatchObject({
    ok: true,
    residues: [{ position: 109, compId: 'PHE', selectedAtomCount: 11, totalResidueAtomCount: 11 }],
  });
  await expect
    .poll(() =>
      page.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.getSequenceResidueSelections(id),
        documentId
      )
    )
    .toMatchObject([{ target: { intervals: [{ start: 108, end: 108 }] } }]);
  await mutations.getByRole('option').nth(1).press('Home');
  await expect
    .poll(selectedAtoms)
    .toMatchObject({ ok: true, residues: [{ position: 86, compId: 'GLY' }] });
  await mutations.getByRole('option').first().press('End');
  await expect
    .poll(selectedAtoms)
    .toMatchObject({ ok: true, residues: [{ position: 109, compId: 'PHE' }] });
  expect(await viewerCanvas!.evaluate((canvas) => canvas.isConnected)).toBe(true);
  await expect(page.locator('[role="tab"][data-tab-type="structure"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Alignment and clone controls', expanded: false }).click();
  await page
    .locator('[data-testid="alignment-clone-row"][data-track-label="E2E-3191 Clone 8"]')
    .click();
  await expect(drawer).toContainText('Select a mutation from E2E-3191 Clone 8.');
  await expect(drawer.getByTestId('structure-variant-context')).toHaveCount(0);
  await expect.poll(selectedAtoms).toMatchObject({ ok: true, residues: [] });
  await mutations.getByRole('option').first().click();
  await expect(drawer.getByTestId('structure-variant-context')).toContainText('E2E-3191 Clone 8');
  await expect.poll(selectedAtoms).toMatchObject({
    ok: true,
    residues: [{ position: 109, compId: 'PHE', selectedAtomCount: 11, totalResidueAtomCount: 11 }],
  });
  await expect(mutations).toBeVisible();

  await drawer.getByRole('button', { name: 'Close protein pane', exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(mutations).toBeVisible();
  await page.getByRole('button', { name: 'View protein context', exact: true }).click();
  await expect(drawer.getByTestId('structure-variant-context')).toContainText('E2E-3191 Clone 8');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded');
  await expect(page.locator('[role="tab"][data-tab-type="structure"]')).toHaveCount(1);
  expect(errors).toEqual([]);
}

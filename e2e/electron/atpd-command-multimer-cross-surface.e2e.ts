// @electron-lane macos-gpu
import {
  ATPD_6OQR_MULTIMER_STRUCTURE_ID,
  ATPD_6OQR_MULTIMER_STRUCTURE_KEY,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpDMultimerCandidateResult,
  atpDReverseCodonForResidueIndex,
  createTestWorkspace,
  expect,
  expectTopDrawerResidueSelected,
  liveStructureResiduesForResidueIndex,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  resetSelectedCodonOutlineDiagnostics,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  waitForResidueSelectionStore,
  waitForSelectedCodonOutlineDraw,
  clickVisibleCodonTarget,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
  scrollTopDrawerResidueIntoView,
} from './cross-surface-residue';
import { mountWorkspaceSequence } from './helpers/openable-workspace-sequence';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'real MG1655 atpD command-click preserves 6OQR beta-chain register across D/E/F protomers',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);
      // Passes in about 59 s on the standard macOS runner, too close to the 60 s default.
      test.setTimeout(120_000);

      const atpDWorkspace = createTestWorkspace({
        name: 'e2e-atpd-6oqr-register-mismatch',
        fixture: 'mg1655AtpD',
      });
      try {
        await mockAtpGStructureByteFetches(page);
        await page.evaluate(() => {
          (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
        });
        const documentId = await openSequenceDocument(
          page,
          await mountWorkspaceSequence(page, atpDWorkspace.dir, atpDWorkspace.gbFile)
        );
        const translatedMoleculeId = `translated-cds:${documentId}:b3732:1-1383:-1`;
        const residueIndices = [2, 3, 4, 5];
        const targetCodons = residueIndices.map(atpDReverseCodonForResidueIndex);
        const expectedSequenceSelections = residueIndices.map((residueIndex, index) => ({
          selectionId: `translation-track:${documentId}:b3732:${residueIndex}`,
          source: {
            kind: 'translation-track',
            id: documentId,
            surface: 'sequence-cds',
            label: 'b3732',
          },
          target: {
            moleculeId: translatedMoleculeId,
            moleculeKind: 'translated-cds',
            coordinateSystem: 'residue',
            intervals: [{ start: residueIndex, end: residueIndex }],
            label: 'b3732',
          },
          mappings: [
            {
              kind: 'coding-dna',
              referenceId: documentId,
              featureId: 'b3732',
              strand: -1,
              intervals: [{ start: targetCodons[index].start, end: targetCodons[index].end }],
            },
          ],
        }));
        const expectedChains = [
          { chain: 'J', labelAsymId: 'J', authAsymId: 'D', entityId: '6' },
          { chain: 'I', labelAsymId: 'I', authAsymId: 'E', entityId: '6' },
          { chain: 'H', labelAsymId: 'H', authAsymId: 'F', entityId: '6' },
        ];
        const expectedSelectedResidues = expectedChains.flatMap((chain) =>
          residueIndices.map((position) => ({ ...chain, position }))
        );
        await page.evaluate(
          (path) => (window.__test as any).setSequenceViewMode?.(path, '2d'),
          documentId
        );
        await waitForResidueSelectionStore(page, documentId);
        await expect
          .poll(
            async () =>
              page.evaluate(() => {
                const diagnostics = (window as unknown as DesktopTestWindow)
                  .__sequenceViewerDiagnostics;
                return (
                  typeof diagnostics?.hitTargetAt === 'function' &&
                  typeof diagnostics?.scrollToBiologicalPosition === 'function'
                );
              }),
            { timeout: 30_000, intervals: [100, 250, 500] }
          )
          .toBe(true);

        await page.evaluate(
          (resolverResult) =>
            window.__test!.setStructureDrawerResolverResultForTest(resolverResult),
          atpDMultimerCandidateResult()
        );
        const openedDrawer = await page.evaluate(
          ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
          { path: documentId, label: 'atpD' }
        );
        expect(openedDrawer).toMatchObject({ ok: true });
        await page.locator('[data-testid="structure-candidate-row"]').first().click();
        await expect
          .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
            timeout: 30_000,
            intervals: [100, 250, 500],
          })
          .toBe('ready');
        await expect(page.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
          'data-render-state',
          'loaded',
          { timeout: 30_000 }
        );

        await expect
          .poll(
            async () => {
              const targets = await Promise.all(
                [0, 1, 2].map((residueIndex) =>
                  liveStructureResiduesForResidueIndex(
                    page,
                    ATPD_6OQR_MULTIMER_STRUCTURE_ID,
                    residueIndex,
                    ['D', 'E', 'F']
                  )
                )
              );
              return targets.map((entries) =>
                entries
                  .map((entry) => ({
                    authAsymId: entry.authAsymId,
                    labelAsymId: entry.labelAsymId,
                    position: entry.position,
                  }))
                  .sort((left, right) => left.authAsymId.localeCompare(right.authAsymId))
              );
            },
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([
            [
              { authAsymId: 'D', labelAsymId: 'J', position: 0 },
              { authAsymId: 'E', labelAsymId: 'I', position: 0 },
            ],
            [
              { authAsymId: 'D', labelAsymId: 'J', position: 1 },
              { authAsymId: 'E', labelAsymId: 'I', position: 1 },
            ],
            [
              { authAsymId: 'D', labelAsymId: 'J', position: 2 },
              { authAsymId: 'E', labelAsymId: 'I', position: 2 },
              { authAsymId: 'F', labelAsymId: 'H', position: 2 },
            ],
          ]);

        await page.evaluate(
          (path) => window.__test!.setSequenceResidueSelections(path, []),
          documentId
        );
        await page.evaluate(() => {
          delete (window as unknown as DesktopTestWindow)
            .__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__;
        });
        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([]);
        await expect
          .poll(
            async () => {
              const state = await page.evaluate(
                (structureId) => window.__test!.getStructureInteractionState(structureId),
                ATPD_6OQR_MULTIMER_STRUCTURE_ID
              );
              return state
                ? { selectedCount: state.selectedCount, selected: state.selected }
                : { selectedCount: 0, selected: [] };
            },
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual({ selectedCount: 0, selected: [] });
        await expect
          .poll(
            async () =>
              page.evaluate(
                (structureId) =>
                  window.__test!.getStructureDrawerSelectedResidueDomForTest(structureId),
                ATPD_6OQR_MULTIMER_STRUCTURE_ID
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([]);
        await expect
          .poll(
            async () => {
              const readback = await page.evaluate(
                (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
                ATPD_6OQR_MULTIMER_STRUCTURE_KEY
              );
              if (!readback.ok) return readback;
              return readback.residues;
            },
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([]);
        await resetSelectedCodonOutlineDiagnostics(page);

        for (const codon of targetCodons) {
          await withPlatformCommandKey(page, async () => {
            await clickVisibleCodonTarget(page, codon);
          });
        }

        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual(targetCodons);
        await expect
          .poll(
            async () => {
              const selections = await page.evaluate(
                (path) => window.__test!.getSequenceResidueSelections(path),
                documentId
              );
              return selections
                .map((selection) => ({
                  selectionId: selection.selectionId,
                  source: {
                    kind: selection.source?.kind,
                    id: selection.source?.id,
                    surface: selection.source?.surface,
                    label: selection.source?.label,
                  },
                  target: {
                    moleculeId: selection.target.moleculeId,
                    moleculeKind: selection.target.moleculeKind,
                    coordinateSystem: selection.target.coordinateSystem,
                    intervals: selection.target.intervals,
                    label: selection.target.label,
                  },
                  mappings:
                    selection.mappings?.map((mapping) =>
                      mapping.kind === 'coding-dna'
                        ? {
                            kind: mapping.kind,
                            referenceId: mapping.referenceId,
                            featureId: mapping.featureId,
                            strand: mapping.strand,
                            intervals: mapping.intervals,
                          }
                        : { kind: mapping.kind }
                    ) ?? [],
                }))
                .sort(
                  (left, right) => left.target.intervals[0].start - right.target.intervals[0].start
                );
            },
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual(expectedSequenceSelections);
        for (const codon of targetCodons) {
          await waitForSelectedCodonOutlineDraw(page, codon, '2d');
        }
        await expect
          .poll(
            async () => {
              const state = await page.evaluate(
                (structureId) => window.__test!.getStructureInteractionState(structureId),
                ATPD_6OQR_MULTIMER_STRUCTURE_ID
              );
              return (
                state?.selected
                  .map((residue) => ({
                    chain: residue.chain,
                    authAsymId: residue.authAsymId,
                    labelAsymId: residue.labelAsymId,
                    entityId: residue.entityId,
                    position: residue.position,
                  }))
                  .sort(
                    (left, right) =>
                      String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
                      left.position - right.position
                  ) ?? null
              );
            },
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual(
            expectedSelectedResidues
              .map((residue) => ({
                chain: residue.chain,
                authAsymId: residue.authAsymId,
                labelAsymId: residue.labelAsymId,
                entityId: residue.entityId,
                position: residue.position,
              }))
              .sort(
                (left, right) =>
                  String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
                  left.position - right.position
              )
          );

        for (const chain of expectedChains) {
          await scrollTopDrawerResidueIntoView(page, {
            chain: chain.chain,
            position: residueIndices[0],
          });
        }
        for (const target of expectedSelectedResidues) {
          await expectTopDrawerResidueSelected(page, {
            ...target,
            expectedSelectedVisibleResidueCount: expectedSelectedResidues.length,
          });
        }
        const selectedDrawerResidues = await page.evaluate((structureId) => {
          const rows = window.__test!.getStructureDrawerSelectedResidueDomForTest(structureId);
          return rows
            .map((residue) => ({
              chain: residue.chain,
              authAsymId: residue.authAsymId,
              labelAsymId: residue.labelAsymId,
              entityId: residue.entityId,
              position: residue.position,
            }))
            .sort(
              (left, right) =>
                String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
                left.position - right.position
            );
        }, ATPD_6OQR_MULTIMER_STRUCTURE_ID);
        expect(selectedDrawerResidues).toEqual(
          expectedSelectedResidues
            .map((residue) => ({
              chain: residue.chain,
              authAsymId: residue.authAsymId,
              labelAsymId: residue.labelAsymId,
              entityId: residue.entityId,
              position: residue.position,
            }))
            .sort(
              (left, right) =>
                String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
                left.position - right.position
            )
        );

        await expect
          .poll(
            async () =>
              page.evaluate(
                () =>
                  (window as unknown as DesktopTestWindow)
                    .__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__?.last
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({
            selectedCount: expectedSelectedResidues.length,
            savedGroupCount: 0,
            applied: { saved: false, selected: true },
            selectedResidues: expect.arrayContaining(
              expectedSelectedResidues.map((target) =>
                expect.objectContaining({
                  chain: target.chain,
                  authAsymId: target.authAsymId,
                  labelAsymId: target.labelAsymId,
                  entityId: target.entityId,
                  position: target.position,
                })
              )
            ),
          });

        const molstarReadback = await expect
          .poll(
            async () =>
              page.evaluate(
                (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
                ATPD_6OQR_MULTIMER_STRUCTURE_KEY
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({ ok: true })
          .then(() =>
            page.evaluate(
              (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
              ATPD_6OQR_MULTIMER_STRUCTURE_KEY
            )
          );
        expect(molstarReadback).toMatchObject({ ok: true });
        if (!molstarReadback.ok) throw new Error(molstarReadback.message);
        for (const residue of molstarReadback.residues) {
          expect(
            residue.selectedAtomCount,
            `partial atom selection for ${JSON.stringify(residue)}`
          ).toBe(residue.totalResidueAtomCount);
          expect(residue.totalResidueAtomCount).toBeGreaterThan(0);
        }
        expect(molstarReadback.elementCount).toBe(
          molstarReadback.residues.reduce((sum, residue) => sum + residue.selectedAtomCount, 0)
        );
        const selectedMolstarResidues = molstarReadback.residues
          .map((residue) => ({
            authAsymId: residue.authAsymId,
            labelAsymId: residue.labelAsymId,
            position: residue.position,
            compId: residue.compId,
          }))
          .sort(
            (left, right) =>
              String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
              left.position - right.position
          );
        expect(selectedMolstarResidues).toEqual([
          { authAsymId: 'D', labelAsymId: 'J', position: 2, compId: 'THR' },
          { authAsymId: 'D', labelAsymId: 'J', position: 3, compId: 'GLY' },
          { authAsymId: 'D', labelAsymId: 'J', position: 4, compId: 'LYS' },
          { authAsymId: 'D', labelAsymId: 'J', position: 5, compId: 'ILE' },
          { authAsymId: 'E', labelAsymId: 'I', position: 2, compId: 'THR' },
          { authAsymId: 'E', labelAsymId: 'I', position: 3, compId: 'GLY' },
          { authAsymId: 'E', labelAsymId: 'I', position: 4, compId: 'LYS' },
          { authAsymId: 'E', labelAsymId: 'I', position: 5, compId: 'ILE' },
          { authAsymId: 'F', labelAsymId: 'H', position: 2, compId: 'THR' },
          { authAsymId: 'F', labelAsymId: 'H', position: 3, compId: 'GLY' },
          { authAsymId: 'F', labelAsymId: 'H', position: 4, compId: 'LYS' },
          { authAsymId: 'F', labelAsymId: 'H', position: 5, compId: 'ILE' },
        ]);
      } finally {
        atpDWorkspace.cleanup();
      }
    }
  );
});

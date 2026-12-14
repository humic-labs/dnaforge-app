// @electron-lane macos-gpu
import {
  ATPG_1FS0_STRUCTURE_ID,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpGReverseCodonForResidueIndex,
  atpGSingleCandidateResult,
  createTestWorkspace,
  expect,
  expectTopDrawerResidueSelected,
  findLiveMolstarCanvasResidueTarget,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  resetSelectedCodonOutlineDiagnostics,
  residueIndexForLiveStructureResidue,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  scrollTopDrawerResidueIntoView,
  waitForResidueSelectionStore,
  waitForSelectedCodonOutlineDraw,
  waitForVisibleCodonTarget,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import { showMolecularSequence } from './helpers/molecular-journey-fixture';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'real MG1655 atpG MolStar canvas Cmd-click selects the source sequence codon',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

      const atpWorkspace = createTestWorkspace({
        name: 'e2e-atpg-molstar-canvas-to-sequence',
        fixture: 'mg1655AtpG',
      });

      try {
        await mockAtpGStructureByteFetches(page);
        await page.evaluate(() => {
          (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
        });
        const documentId = await openSequenceDocument(page, atpWorkspace.gbFile);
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
            { timeout: 15_000, intervals: [100, 250, 500] }
          )
          .toBe(true);

        await page.evaluate(
          (resolverResult) =>
            window.__test!.setStructureDrawerResolverResultForTest(resolverResult),
          atpGSingleCandidateResult()
        );
        const openedDrawer = await page.evaluate(
          ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
          { path: documentId, label: 'atpG' }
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

        await showMolecularSequence(page.getByTestId('structure-3d-panel'));
        const target = await findLiveMolstarCanvasResidueTarget(page);
        const targetResidueIndex = await residueIndexForLiveStructureResidue(
          page,
          ATPG_1FS0_STRUCTURE_ID,
          target.residue
        );
        const targetCodon = atpGReverseCodonForResidueIndex(targetResidueIndex);
        await waitForVisibleCodonTarget(page, targetCodon);
        await resetSelectedCodonOutlineDiagnostics(page);
        await page.evaluate(
          (path) => window.__test!.setSequenceResidueSelections(path, []),
          documentId
        );

        const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
        await page.keyboard.down(modifier);
        await page.mouse.click(target.x, target.y);
        await page.keyboard.up(modifier);

        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([targetCodon]);
        await expect
          .poll(
            async () =>
              page.evaluate(
                (path) => window.__test!.getSequenceResidueSelections(path),
                documentId
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject([
            {
              source: { kind: 'structure', id: ATPG_1FS0_STRUCTURE_ID, surface: 'molstar' },
              target: {
                moleculeKind: 'translated-cds',
                coordinateSystem: 'residue',
                intervals: [{ start: targetResidueIndex, end: targetResidueIndex }],
              },
              mappings: [
                {
                  kind: 'coding-dna',
                  referenceId: documentId,
                  strand: -1,
                  intervals: [{ start: targetCodon.start, end: targetCodon.end }],
                },
                {
                  kind: 'structure',
                  structureId: ATPG_1FS0_STRUCTURE_ID,
                  chain: target.residue.chain,
                  position: target.residue.position,
                },
              ],
            },
          ]);
        await scrollTopDrawerResidueIntoView(page, {
          chain: target.residue.chain,
          position: target.residue.position,
        });
        await expectTopDrawerResidueSelected(page, {
          chain: target.residue.chain,
          position: target.residue.position,
          authAsymId: 'G',
          expectedSelectedVisibleResidueCount: 1,
        });
        await waitForSelectedCodonOutlineDraw(page, targetCodon, '2d');
      } finally {
        atpWorkspace.cleanup();
      }
    }
  );
});

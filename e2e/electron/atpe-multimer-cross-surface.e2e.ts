// @electron-lane macos-gpu
import {
  ATPE_6OQR_MULTIMER_STRUCTURE_ID,
  ATPE_6OQR_MULTIMER_STRUCTURE_KEY,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpEMultimerCandidateResult,
  createTestWorkspace,
  clickVisibleCodonTarget,
  expect,
  expectTopDrawerResidueSelected,
  expectTopDrawerResidueVisible,
  getLiveStructureLink,
  liveStructureResiduesForResidueIndex,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  pixelDiffStats,
  pixelStats,
  residueIndexForCodingDnaCodon,
  screenshotAroundPoint,
  shouldSkipMolstarLiveWebglOnThisRunner,
  stableCanvasFrames,
  structurePanelCanvasLocator,
  test,
  thrLTest,
  waitForResidueSelectionStore,
  waitForVisibleCodonTarget,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import { mountWorkspaceSequence } from './helpers/openable-workspace-sequence';
import type { CodingDnaSelectionSnapshot } from './cross-surface-residue';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'real MG1655 atpE sequence residue selection selects every linked 6OQR c-ring protomer',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);
      // Passes in about 53 s on the standard macOS runner, too close to the 60 s default.
      test.setTimeout(120_000);

      const atpEWorkspace = createTestWorkspace({
        name: 'e2e-atpe-sequence-selection-to-6oqr-multimer',
        fixture: 'mg1655AtpE',
      });
      const targetCodon: CodingDnaSelectionSnapshot = { start: 147, end: 149, strand: -1 };
      const expectedAuthAsymIds = ['I', 'J', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S'];

      try {
        await mockAtpGStructureByteFetches(page);
        await page.evaluate(() => {
          (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
        });
        const documentId = await openSequenceDocument(
          page,
          await mountWorkspaceSequence(page, atpEWorkspace.dir, atpEWorkspace.gbFile)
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
            { timeout: 15_000, intervals: [100, 250, 500] }
          )
          .toBe(true);

        await page.evaluate(
          (resolverResult) =>
            window.__test!.setStructureDrawerResolverResultForTest(resolverResult),
          atpEMultimerCandidateResult()
        );
        const openedDrawer = await page.evaluate(
          ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
          { path: documentId, label: 'atpE' }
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
        const atpELink = await getLiveStructureLink(page, ATPE_6OQR_MULTIMER_STRUCTURE_ID);
        const targetResidueIndex = residueIndexForCodingDnaCodon(atpELink, targetCodon);
        const protomerTargets = (
          await liveStructureResiduesForResidueIndex(
            page,
            ATPE_6OQR_MULTIMER_STRUCTURE_ID,
            targetResidueIndex,
            expectedAuthAsymIds
          )
        ).sort((left, right) => left.authAsymId.localeCompare(right.authAsymId));
        expect(
          protomerTargets.map((target) => target.authAsymId),
          `6OQR query residue rows do not match expected atpE c-ring auth chains: ${JSON.stringify(protomerTargets)}`
        ).toEqual(expectedAuthAsymIds);
        for (const target of protomerTargets) {
          await expectTopDrawerResidueVisible(page, target);
        }

        const target = await waitForVisibleCodonTarget(page, targetCodon);
        const molstarCanvas = structurePanelCanvasLocator(page);
        await expect(molstarCanvas).toBeVisible({ timeout: 30_000 });
        await page.evaluate(
          (path) => window.__test!.setSequenceResidueSelections(path, []),
          documentId
        );
        const sequenceBefore = await screenshotAroundPoint(page, target, { width: 96, height: 72 });
        const [molstarBefore0, molstarBefore1] = await stableCanvasFrames(() =>
          molstarCanvas.screenshot()
        );

        await withPlatformCommandKey(page, async () => {
          await clickVisibleCodonTarget(page, targetCodon);
        });

        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 5_000, intervals: [100, 250, 500] }
          )
          .toEqual([targetCodon]);
        await expect
          .poll(
            async () =>
              page.evaluate(
                (structureId) => window.__test!.getStructureInteractionState(structureId),
                ATPE_6OQR_MULTIMER_STRUCTURE_ID
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({
            selectedCount: protomerTargets.length,
            selected: expect.arrayContaining(
              protomerTargets.map((target) =>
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

        const atpEMolstarReadback = await expect
          .poll(
            async () =>
              page.evaluate(
                (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
                ATPE_6OQR_MULTIMER_STRUCTURE_KEY
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({ ok: true })
          .then(() =>
            page.evaluate(
              (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
              ATPE_6OQR_MULTIMER_STRUCTURE_KEY
            )
          );
        expect(atpEMolstarReadback).toMatchObject({ ok: true });
        if (!atpEMolstarReadback.ok) throw new Error(JSON.stringify(atpEMolstarReadback));
        for (const residue of atpEMolstarReadback.residues) {
          expect(
            residue.selectedAtomCount,
            `partial atom selection for ${JSON.stringify(residue)}`
          ).toBe(residue.totalResidueAtomCount);
          expect(residue.totalResidueAtomCount).toBeGreaterThan(0);
        }
        expect(atpEMolstarReadback.elementCount).toBe(
          atpEMolstarReadback.residues.reduce((sum, residue) => sum + residue.selectedAtomCount, 0)
        );
        expect(
          atpEMolstarReadback.residues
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
        ).toEqual(
          protomerTargets
            .map((target) => ({
              chain: target.chain,
              authAsymId: target.authAsymId,
              labelAsymId: target.labelAsymId,
              entityId: target.entityId,
              position: target.position,
            }))
            .sort(
              (left, right) =>
                String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
                left.position - right.position
            )
        );

        for (const target of protomerTargets) {
          await expectTopDrawerResidueSelected(page, target);
          const rowResidue = await expectTopDrawerResidueVisible(page, target);
          const stats = await pixelStats(await rowResidue.screenshot());
          expect(
            stats.greenTint,
            `selected 6OQR row lacks green pixels: ${JSON.stringify(stats)}`
          ).toBeGreaterThan(20);
        }
        await expect
          .poll(
            async () =>
              page.evaluate(
                (structureId) => window.__test!.getStructureInteractionState(structureId),
                ATPE_6OQR_MULTIMER_STRUCTURE_ID
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({
            selected: expect.not.arrayContaining(
              [
                { chain: 'I', authAsymId: 'E', labelAsymId: 'I', entityId: '6', position: 31 },
                { chain: 'S', authAsymId: 'Y', labelAsymId: 'S', entityId: '3', position: 31 },
              ].map((target) =>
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
        const sequenceSelected = await screenshotAroundPoint(page, target, {
          width: 96,
          height: 72,
        });
        await page.waitForTimeout(1_000); // E2E-2207-visual: sample the completed selection repaint.
        const molstarSelected = await molstarCanvas.screenshot();
        const sequenceBeforeStats = await pixelStats(sequenceBefore);
        const sequenceSelectedStats = await pixelStats(sequenceSelected);
        const molstarIdleDiff = await pixelDiffStats(molstarBefore0, molstarBefore1);
        const molstarSelectionDiff = await pixelDiffStats(molstarBefore1, molstarSelected);
        expect(
          sequenceSelectedStats.saturatedGreen - sequenceBeforeStats.saturatedGreen,
          `sequence chevron did not gain selected green pixels for 6OQR atpE: before=${JSON.stringify(sequenceBeforeStats)} after=${JSON.stringify(sequenceSelectedStats)}`
        ).toBeGreaterThan(100);
        expect(
          molstarSelectionDiff.changed,
          `6OQR MolStar selection repaint was not above idle drift: idle=${JSON.stringify(molstarIdleDiff)} selected=${JSON.stringify(molstarSelectionDiff)}`
        ).toBeGreaterThan(Math.max(500, molstarIdleDiff.changed * 8 + 100));
      } finally {
        atpEWorkspace.cleanup();
      }
    }
  );
});

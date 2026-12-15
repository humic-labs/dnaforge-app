// @electron-lane macos-gpu
import {
  ATPG_1FS0_STRUCTURE_ID,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpGReverseCodonForResidueIndex,
  atpGSingleCandidateResult,
  createTestWorkspace,
  expect,
  expectTopDrawerResidueSelected,
  expectTopDrawerResidueVisible,
  liveStructureResiduesForResidueIndex,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  resetSelectedCodonOutlineDiagnostics,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  waitForResidueSelectionStore,
  waitForSelectedCodonOutlineDraw,
  waitForVisibleCodonTarget,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'real MG1655 atpG structure AA row click selects through visible saved highlights',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

      const atpWorkspace = createTestWorkspace({
        name: 'e2e-atpg-structure-row-to-sequence-outline',
        fixture: 'mg1655AtpG',
      });
      const targetResidueIndex = 30;
      const targetCodon = atpGReverseCodonForResidueIndex(targetResidueIndex);
      const savedHighlightGroup = {
        id: 'visible-saved-atpg-highlight',
        label: 'Visible saved atpG highlight',
        color: '#f44336',
        visible: true,
        selections: [{ chain: 'G', authAsymId: 'G', ranges: [[20, 20]] }],
      };

      try {
        await mockAtpGStructureByteFetches(page);
        await page.evaluate(() => {
          (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
        });
        await mountRendererWorkspace(page, atpWorkspace.dir);
        await page.evaluate(
          (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
          atpWorkspace.dir
        );
        const publishedFile = () =>
          resolveMigratedFixtureSequence(atpWorkspace.dir, atpWorkspace.gbFile);
        await expect.poll(publishedFile).not.toBe(atpWorkspace.gbFile);
        const documentId = await openSequenceDocument(page, publishedFile());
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
        const targetResidue = (
          await liveStructureResiduesForResidueIndex(
            page,
            ATPG_1FS0_STRUCTURE_ID,
            targetResidueIndex,
            ['G']
          )
        )[0];
        if (!targetResidue) {
          throw new Error(`Could not map atpG residue index ${targetResidueIndex} into 1FS0`);
        }
        const rowResidueG31 = await expectTopDrawerResidueVisible(page, targetResidue);
        const seededSavedHighlight = await page.evaluate(
          async ({ structureId, group }) => {
            const attrs = await window.__test!.getStructureAttrsForTest(structureId);
            if (!attrs) return { ok: false, reason: `missing attrs for ${structureId}` };
            return window.__test!.updateStructureAttrsForTest(structureId, {
              ...attrs,
              highlightGroups: [group],
            });
          },
          { structureId: ATPG_1FS0_STRUCTURE_ID, group: savedHighlightGroup }
        );
        expect(seededSavedHighlight).toMatchObject({ ok: true });

        await waitForVisibleCodonTarget(page, targetCodon);
        await resetSelectedCodonOutlineDiagnostics(page);
        await page.evaluate(
          (path) => window.__test!.setSequenceResidueSelections(path, []),
          documentId
        );

        await rowResidueG31.click();

        await expectTopDrawerResidueSelected(page, {
          ...targetResidue,
          expectedSelectedVisibleResidueCount: 1,
        });
        await expect
          .poll(
            async () =>
              page.evaluate(
                (structureId) => window.__test!.getStructureInteractionState(structureId),
                ATPG_1FS0_STRUCTURE_ID
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({
            selectedCount: 1,
            selected: [
              expect.objectContaining({
                chain: targetResidue.chain,
                authAsymId: targetResidue.authAsymId,
                labelAsymId: targetResidue.labelAsymId,
                position: targetResidue.position,
              }),
            ],
          });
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
                  chain: targetResidue.chain,
                  position: targetResidue.position,
                  residueStart: targetResidue.position,
                  residueEnd: targetResidue.position,
                },
              ],
            },
          ]);
        const attrsAfterClick = await page.evaluate(
          (structureId) => window.__test!.getStructureAttrsForTest(structureId),
          ATPG_1FS0_STRUCTURE_ID
        );
        expect(attrsAfterClick?.highlightGroups).toEqual([savedHighlightGroup]);
        await waitForSelectedCodonOutlineDraw(page, targetCodon, '2d');
      } finally {
        atpWorkspace.cleanup();
      }
    }
  );
});

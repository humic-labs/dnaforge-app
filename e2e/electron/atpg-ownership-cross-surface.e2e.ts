// @electron-lane macos-gpu
import {
  ATPG_1FS0_STRUCTURE_ID,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpGSingleCandidateResult,
  createTestWorkspace,
  expect,
  expectTopDrawerResidueSelected,
  expectTopDrawerResidueVisible,
  liveStructureResiduesForResidueIndex,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  waitForResidueSelectionStore,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import { mountWorkspaceSequence } from './helpers/openable-workspace-sequence';
import type { ResidueSelectionSnapshot } from './cross-surface-residue';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'real MG1655 atpG drawer preserves sequence-origin selections when structure selections change',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

      const atpWorkspace = createTestWorkspace({
        name: 'e2e-atpg-residue-selection-ownership',
        fixture: 'mg1655AtpG',
      });
      const firstVisible1fs0AtpGResidueIndex = 18;

      try {
        await mockAtpGStructureByteFetches(page, { oneFs0Format: 'mmcif' });
        const documentId = await openSequenceDocument(
          page,
          await mountWorkspaceSequence(page, atpWorkspace.dir, atpWorkspace.gbFile)
        );
        const translatedMoleculeId = `translated-cds:${documentId}:b3733:1-864:-1`;
        const sequenceOriginSelection: ResidueSelectionSnapshot = {
          selectionId: `translation-track:${documentId}:b3733:30`,
          source: {
            kind: 'translation-track',
            id: documentId,
            surface: 'sequence-cds',
          },
          target: {
            moleculeId: translatedMoleculeId,
            moleculeKind: 'translated-cds',
            coordinateSystem: 'residue',
            intervals: [{ start: 30, end: 30 }],
          },
          mappings: [
            {
              kind: 'coding-dna',
              referenceId: documentId,
              featureId: 'b3733',
              strand: -1,
              intervals: [{ start: 771, end: 773 }],
            },
          ],
        };
        await page.evaluate(
          (path) => (window.__test as any).setSequenceViewMode?.(path, '2d'),
          documentId
        );
        await waitForResidueSelectionStore(page, documentId);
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
        const sequenceOriginResidue = (
          await liveStructureResiduesForResidueIndex(page, ATPG_1FS0_STRUCTURE_ID, 30, ['G'])
        )[0];
        if (!sequenceOriginResidue) {
          throw new Error('Could not map atpG residue index 30 into the live 1FS0 link');
        }
        const rowResidueB19 = await expectTopDrawerResidueVisible(page, {
          chain: 'B',
          position: 19,
          authAsymId: 'G',
          labelAsymId: 'B',
        });

        await rowResidueB19.click();
        await expect
          .poll(
            async () =>
              page.evaluate(
                (path) => window.__test!.getSequenceResidueSelections(path),
                documentId
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([
            expect.objectContaining({
              source: expect.objectContaining({ kind: 'structure' }),
              target: expect.objectContaining({
                moleculeKind: 'translated-cds',
                intervals: [
                  {
                    start: firstVisible1fs0AtpGResidueIndex,
                    end: firstVisible1fs0AtpGResidueIndex,
                  },
                ],
              }),
            }),
          ]);

        await page.evaluate(
          async ({ path, selection }) => {
            const current = await window.__test!.getSequenceResidueSelections(path);
            await window.__test!.setSequenceResidueSelections(path, [...current, selection]);
          },
          { path: documentId, selection: sequenceOriginSelection }
        );
        await expect
          .poll(
            async () =>
              page.evaluate(
                (path) =>
                  window
                    .__test!.getSequenceResidueSelections(path)
                    .then((selections) => selections.map((selection) => selection.selectionId)),
                documentId
              ),
            { timeout: 5_000, intervals: [100, 250, 500] }
          )
          .toContain(sequenceOriginSelection.selectionId);
        await expectTopDrawerResidueSelected(page, {
          chain: sequenceOriginResidue.chain,
          position: sequenceOriginResidue.position,
          authAsymId: sequenceOriginResidue.authAsymId,
          labelAsymId: sequenceOriginResidue.labelAsymId,
          expectedSelectedVisibleResidueCount: 2,
        });

        await withPlatformCommandKey(page, async () => {
          await rowResidueB19.click();
        });
        await expect
          .poll(
            async () =>
              page.evaluate(
                (path) => window.__test!.getSequenceResidueSelections(path),
                documentId
              ),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([
            expect.objectContaining({
              selectionId: sequenceOriginSelection.selectionId,
              source: expect.objectContaining({ kind: 'translation-track' }),
            }),
          ]);
        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 5_000, intervals: [100, 250, 500] }
          )
          .toEqual([{ start: 771, end: 773, strand: -1 }]);
        await expectTopDrawerResidueSelected(page, {
          chain: sequenceOriginResidue.chain,
          position: sequenceOriginResidue.position,
          authAsymId: sequenceOriginResidue.authAsymId,
          labelAsymId: sequenceOriginResidue.labelAsymId,
          expectedSelectedVisibleResidueCount: 1,
        });
      } finally {
        atpWorkspace.cleanup();
      }
    }
  );
});

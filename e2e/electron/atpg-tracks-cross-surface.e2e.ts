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
  clickVisibleCodonTarget,
  withKeyDown,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  for (const sequenceViewMode of ['2d'] as const) {
    thrLTest(
      `real MG1655 atpG ${sequenceViewMode} command-click selects structure and top amino-acid DOM state`,
      async ({ page }) => {
        test.skip(
          shouldSkipMolstarLiveWebglOnThisRunner(),
          MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON
        );

        const atpWorkspace = createTestWorkspace({
          name: `e2e-atpg-${sequenceViewMode}-residue-selection-to-structure`,
          fixture: 'mg1655AtpG',
        });
        const targetResidueIndex = 30;
        const targetCodon = atpGReverseCodonForResidueIndex(targetResidueIndex);

        try {
          await mockAtpGStructureByteFetches(page, { oneFs0Format: 'mmcif' });
          await page.evaluate(() => {
            (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
          });
          const documentId = await openSequenceDocument(page, atpWorkspace.gbFile);
          await page.evaluate(
            ({ path, mode }) => (window.__test as any).setSequenceViewMode?.(path, mode),
            { path: documentId, mode: sequenceViewMode }
          );
          await waitForResidueSelectionStore(page, documentId);
          await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
            'data-sequence-view-mode',
            '2d'
          );
          await expect(page.locator('[data-testid="sequence-canvas-interactive"]')).toBeVisible({
            timeout: 15_000,
          });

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
            .poll(
              async () => page.evaluate(() => window.__test!.getStructureDrawerState().status),
              { timeout: 30_000, intervals: [100, 250, 500] }
            )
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
          const rowResidue = await expectTopDrawerResidueVisible(page, targetResidue);
          await expect(rowResidue).not.toHaveAttribute('data-state', 'selected');

          await page.evaluate(
            (path) => window.__test!.setSequenceResidueSelections(path, []),
            documentId
          );
          await resetSelectedCodonOutlineDiagnostics(page);
          await page.evaluate(() => {
            if ((window as unknown as DesktopTestWindow).__test) {
              delete (window as unknown as DesktopTestWindow).__test.residueSelectionPointerDebug;
            }
            delete (window as unknown as DesktopTestWindow)
              .__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__;
          });

          await withPlatformCommandKey(page, async () => {
            await clickVisibleCodonTarget(page, targetCodon);
          });

          await expect
            .poll(
              async () =>
                page.evaluate(
                  () =>
                    (window as unknown as DesktopTestWindow).__test?.residueSelectionPointerDebug ??
                    null
                ),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toMatchObject({
              stage: 'toggle',
              result: true,
              referenceId: documentId,
              coordinateMode: null,
              hasStore: true,
              codon: {
                start: targetCodon.start,
                end: targetCodon.end,
                strand: targetCodon.strand,
              },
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
                  (path) => window.__test!.getSequenceResidueSelections(path),
                  documentId
                ),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toMatchObject([
              {
                source: { kind: 'translation-track', id: documentId },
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
                ],
              },
            ]);
          await waitForSelectedCodonOutlineDraw(page, targetCodon, '2d');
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
                page.evaluate(
                  () =>
                    (window as unknown as DesktopTestWindow)
                      .__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__?.last
                ),
              { timeout: 10_000, intervals: [100, 250, 500] }
            )
            .toMatchObject({
              selectedCount: 1,
              savedGroupCount: 0,
              applied: { saved: false, selected: true },
              selectedResidues: [
                expect.objectContaining({
                  chain: targetResidue.chain,
                  authAsymId: targetResidue.authAsymId,
                  labelAsymId: targetResidue.labelAsymId,
                  position: targetResidue.position,
                }),
              ],
            });
          await expectTopDrawerResidueSelected(page, {
            ...targetResidue,
            expectedSelectedVisibleResidueCount: 1,
          });

          const rangeResidueIndices = [
            targetResidueIndex,
            targetResidueIndex + 1,
            targetResidueIndex + 2,
            targetResidueIndex + 3,
          ];
          const rangeCodons = rangeResidueIndices.map(atpGReverseCodonForResidueIndex);
          const rangeTargetCodon = rangeCodons[rangeCodons.length - 1];
          const rangeStructureResidues = (
            await Promise.all(
              rangeResidueIndices.map((residueIndex) =>
                liveStructureResiduesForResidueIndex(page, ATPG_1FS0_STRUCTURE_ID, residueIndex, [
                  'G',
                ])
              )
            )
          ).flat();
          expect(rangeStructureResidues).toHaveLength(rangeResidueIndices.length);

          await withPlatformCommandKey(page, async () => {
            await withKeyDown(page, 'Shift', async () => {
              await clickVisibleCodonTarget(page, rangeTargetCodon);
            });
          });

          await expect
            .poll(
              async () =>
                page.evaluate(
                  () =>
                    (window as unknown as DesktopTestWindow).__test?.residueSelectionPointerDebug ??
                    null
                ),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toMatchObject({
              stage: 'range',
              result: true,
              referenceId: documentId,
              coordinateMode: null,
              hasStore: true,
              codon: {
                start: rangeTargetCodon.start,
                end: rangeTargetCodon.end,
                strand: rangeTargetCodon.strand,
              },
            });
          await expect
            .poll(
              async () =>
                page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toEqual(rangeCodons);
          await expect
            .poll(
              async () =>
                page.evaluate(
                  (path) => window.__test!.getSequenceResidueSelections(path),
                  documentId
                ),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toMatchObject([
              {
                source: { kind: 'translation-track', id: documentId },
                target: {
                  moleculeKind: 'translated-cds',
                  coordinateSystem: 'residue',
                  intervals: [
                    {
                      start: rangeResidueIndices[0],
                      end: rangeResidueIndices[rangeResidueIndices.length - 1],
                    },
                  ],
                },
                mappings: [
                  {
                    kind: 'coding-dna',
                    referenceId: documentId,
                    strand: -1,
                    intervals: rangeCodons.map(({ start, end }) => ({ start, end })),
                  },
                ],
              },
            ]);
          await waitForSelectedCodonOutlineDraw(page, rangeTargetCodon, '2d');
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
              selectedCount: rangeStructureResidues.length,
              selected: expect.arrayContaining(
                rangeStructureResidues.map((residue) =>
                  expect.objectContaining({
                    chain: residue.chain,
                    authAsymId: residue.authAsymId,
                    labelAsymId: residue.labelAsymId,
                    position: residue.position,
                  })
                )
              ),
            });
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
              selectedCount: rangeStructureResidues.length,
              savedGroupCount: 0,
              applied: { saved: false, selected: true },
              selectedResidues: expect.arrayContaining(
                rangeStructureResidues.map((residue) =>
                  expect.objectContaining({
                    chain: residue.chain,
                    authAsymId: residue.authAsymId,
                    labelAsymId: residue.labelAsymId,
                    position: residue.position,
                  })
                )
              ),
            });
          await expectTopDrawerResidueSelected(page, {
            ...rangeStructureResidues[rangeStructureResidues.length - 1],
            expectedSelectedVisibleResidueCount: rangeStructureResidues.length,
          });

          const reverseRangeResidueIndices = [
            targetResidueIndex - 2,
            targetResidueIndex - 1,
            ...rangeResidueIndices,
          ];
          const reverseRangeCodons = reverseRangeResidueIndices.map(
            atpGReverseCodonForResidueIndex
          );
          const reverseRangeTargetCodon = reverseRangeCodons[0];
          const reverseRangeStructureResidues = (
            await Promise.all(
              reverseRangeResidueIndices.map((residueIndex) =>
                liveStructureResiduesForResidueIndex(page, ATPG_1FS0_STRUCTURE_ID, residueIndex, [
                  'G',
                ])
              )
            )
          ).flat();
          expect(reverseRangeStructureResidues).toHaveLength(reverseRangeResidueIndices.length);

          await withPlatformCommandKey(page, async () => {
            await withKeyDown(page, 'Shift', async () => {
              await clickVisibleCodonTarget(page, reverseRangeTargetCodon);
            });
          });
          await expect
            .poll(
              async () =>
                page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toEqual(reverseRangeCodons);
          await expect
            .poll(
              async () =>
                page.evaluate(
                  (path) => window.__test!.getSequenceResidueSelections(path),
                  documentId
                ),
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toMatchObject([
              {
                source: { kind: 'translation-track', id: documentId },
                target: {
                  moleculeKind: 'translated-cds',
                  coordinateSystem: 'residue',
                  intervals: [
                    {
                      start: reverseRangeResidueIndices[0],
                      end: reverseRangeResidueIndices[reverseRangeResidueIndices.length - 1],
                    },
                  ],
                },
                mappings: [
                  {
                    kind: 'coding-dna',
                    referenceId: documentId,
                    strand: -1,
                    intervals: reverseRangeCodons.map(({ start, end }) => ({ start, end })),
                  },
                ],
              },
            ]);
          await waitForSelectedCodonOutlineDraw(page, reverseRangeTargetCodon, '2d');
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
              selectedCount: reverseRangeStructureResidues.length,
              selected: expect.arrayContaining(
                reverseRangeStructureResidues.map((residue) =>
                  expect.objectContaining({
                    chain: residue.chain,
                    authAsymId: residue.authAsymId,
                    labelAsymId: residue.labelAsymId,
                    position: residue.position,
                  })
                )
              ),
            });
          await expectTopDrawerResidueSelected(page, {
            ...reverseRangeStructureResidues[0],
            expectedSelectedVisibleResidueCount: reverseRangeStructureResidues.length,
          });
        } finally {
          atpWorkspace.cleanup();
        }
      }
    );
  }
});

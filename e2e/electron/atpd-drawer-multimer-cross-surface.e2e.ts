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
  expectTopDrawerResidueVisible,
  liveStructureResiduesForResidueIndex,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  scrollTopDrawerResidueIntoView,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  waitForResidueSelectionStore,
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
    'real MG1655 atpD structure AA row replaces sequence selection across D/E/F protomers',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

      const atpDWorkspace = createTestWorkspace({
        name: 'e2e-atpd-6oqr-register-mismatch',
        fixture: 'mg1655AtpD',
      });
      const expectedChains = [
        { chain: 'J', labelAsymId: 'J', authAsymId: 'D', entityId: '6' },
        { chain: 'I', labelAsymId: 'I', authAsymId: 'E', entityId: '6' },
        { chain: 'H', labelAsymId: 'H', authAsymId: 'F', entityId: '6' },
      ];

      try {
        await mockAtpGStructureByteFetches(page);
        await page.evaluate(() => {
          (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
        });
        await mountRendererWorkspace(page, atpDWorkspace.dir);
        await page.evaluate(
          (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
          atpDWorkspace.dir
        );
        const publishedFile = () =>
          resolveMigratedFixtureSequence(atpDWorkspace.dir, atpDWorkspace.gbFile);
        await expect.poll(publishedFile).not.toBe(atpDWorkspace.gbFile);
        const documentId = await openSequenceDocument(page, publishedFile());
        const translatedMoleculeId = `translated-cds:${documentId}:b3732:1-1383:-1`;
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
        const reverseResidueIndex = 2;
        const reverseCodon = atpDReverseCodonForResidueIndex(reverseResidueIndex);
        const reverseClickedResidue = {
          chain: 'H',
          labelAsymId: 'H',
          authAsymId: 'F',
          entityId: '6',
          position: 2,
        };
        const reverseExpectedResidues = expectedChains.map((chain) => ({
          ...chain,
          position: reverseResidueIndex,
        }));
        await scrollTopDrawerResidueIntoView(page, reverseClickedResidue);
        const reverseResidueElement = await expectTopDrawerResidueVisible(
          page,
          reverseClickedResidue
        );
        await reverseResidueElement.click();

        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([reverseCodon]);
        await expect
          .poll(
            async () => {
              const selections = await page.evaluate(
                (path) => window.__test!.getSequenceResidueSelections(path),
                documentId
              );
              return selections.map((selection) => ({
                source: {
                  kind: selection.source?.kind,
                  id: selection.source?.id,
                  surface: selection.source?.surface,
                },
                target: {
                  moleculeId: selection.target.moleculeId,
                  moleculeKind: selection.target.moleculeKind,
                  coordinateSystem: selection.target.coordinateSystem,
                  intervals: selection.target.intervals,
                },
                mappings:
                  selection.mappings?.map((mapping) => {
                    if (mapping.kind === 'coding-dna') {
                      return {
                        kind: mapping.kind,
                        referenceId: mapping.referenceId,
                        featureId: mapping.featureId,
                        strand: mapping.strand,
                        intervals: mapping.intervals,
                      };
                    }
                    if (mapping.kind === 'structure') {
                      return {
                        kind: mapping.kind,
                        structureId: mapping.structureId,
                        chain: mapping.chain,
                        position: mapping.position,
                        residueStart: mapping.residueStart,
                        residueEnd: mapping.residueEnd,
                        labelAsymId: mapping.labelAsymId,
                        authAsymId: mapping.authAsymId,
                        entityId: mapping.entityId,
                      };
                    }
                    return { kind: mapping.kind };
                  }) ?? [],
              }));
            },
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toEqual([
            {
              source: {
                kind: 'structure',
                id: ATPD_6OQR_MULTIMER_STRUCTURE_ID,
                surface: 'molstar',
              },
              target: {
                moleculeId: translatedMoleculeId,
                moleculeKind: 'translated-cds',
                coordinateSystem: 'residue',
                intervals: [{ start: reverseResidueIndex, end: reverseResidueIndex }],
              },
              mappings: [
                {
                  kind: 'coding-dna',
                  referenceId: documentId,
                  featureId: 'b3732',
                  strand: -1,
                  intervals: [{ start: reverseCodon.start, end: reverseCodon.end }],
                },
                {
                  kind: 'structure',
                  structureId: ATPD_6OQR_MULTIMER_STRUCTURE_ID,
                  chain: 'H',
                  position: 2,
                  residueStart: 2,
                  residueEnd: 2,
                  labelAsymId: 'H',
                  authAsymId: 'F',
                  entityId: '6',
                },
              ],
            },
          ]);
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
            reverseExpectedResidues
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
        for (const target of reverseExpectedResidues) {
          await expectTopDrawerResidueSelected(page, {
            ...target,
            expectedSelectedVisibleResidueCount: reverseExpectedResidues.length,
          });
        }
        const reverseMolstarReadback = await expect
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
        expect(reverseMolstarReadback).toMatchObject({ ok: true });
        if (!reverseMolstarReadback.ok) throw new Error(reverseMolstarReadback.message);
        expect(
          reverseMolstarReadback.residues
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
            )
        ).toEqual([
          { authAsymId: 'D', labelAsymId: 'J', position: 2, compId: 'THR' },
          { authAsymId: 'E', labelAsymId: 'I', position: 2, compId: 'THR' },
          { authAsymId: 'F', labelAsymId: 'H', position: 2, compId: 'THR' },
        ]);
      } finally {
        atpDWorkspace.cleanup();
      }
    }
  );
});

// @electron-lane macos-gpu
import {
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  VPS8_8QX8_STRUCTURE_ID,
  VPS8_8QX8_STRUCTURE_KEY,
  createTestWorkspace,
  expect,
  expectTopDrawerResidueSelected,
  getLiveStructureLink,
  mockVps8Rcsb8qx8StructureByteFetches,
  openSequenceDocument,
  resetSelectedCodonOutlineDiagnostics,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  vps8ForwardCodonForResidueIndex,
  vps8Rcsb8qx8CandidateResult,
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

  test('natural S288C VPS8 default RCSB 8QX8 command-click maps partial chain F into drawer DOM and MolStar', async ({
    page,
  }) => {
    test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

    const vps8Workspace = createTestWorkspace({
      name: 'e2e-vps8-rcsb-8qx8-selection',
      fixture: 'structureS288cVps8',
    });
    const residueIndex = 100;
    const targetCodon = vps8ForwardCodonForResidueIndex(residueIndex);
    const expectedStructurePosition = residueIndex + 1;

    try {
      await mockVps8Rcsb8qx8StructureByteFetches(page);
      await page.evaluate(() => {
        (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
      });
      await mountRendererWorkspace(page, vps8Workspace.dir);
      await page.evaluate(
        (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
        vps8Workspace.dir
      );
      const publishedFile = () =>
        resolveMigratedFixtureSequence(vps8Workspace.dir, vps8Workspace.gbFile);
      await expect.poll(publishedFile).not.toBe(vps8Workspace.gbFile);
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
          { timeout: 30_000, intervals: [100, 250, 500] }
        )
        .toBe(true);

      await page.evaluate(
        (resolverResult) => window.__test!.setStructureDrawerResolverResultForTest(resolverResult),
        vps8Rcsb8qx8CandidateResult()
      );
      const openedDrawer = await page.evaluate(
        ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
        {
          path: documentId,
          label: 'VPS8 CDS (CORVET complex membrane-binding subunit VPS8)',
        }
      );
      expect(openedDrawer).toMatchObject({ ok: true });
      await expect(page.locator('[data-testid="structure-candidate-row"]')).toHaveCount(2);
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
            const link = await getLiveStructureLink(page, VPS8_8QX8_STRUCTURE_ID);
            const target = link.residueTargets?.[0];
            return {
              targetCount: link.residueTargets?.length ?? 0,
              chain: target?.chain,
              authAsymId: target?.authAsymId,
              labelAsymId: target?.labelAsymId,
              entityId: target?.entityId,
              residueCount: target?.residues?.length ?? 0,
              first: target?.residues?.[0],
              selected: target?.residues?.find((entry: any) => entry.residueIndex === residueIndex),
              last: target?.residues?.at(-1),
            };
          },
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toEqual({
          targetCount: 1,
          chain: 'A',
          authAsymId: 'F',
          labelAsymId: 'A',
          entityId: '1',
          residueCount: 1117,
          first: { residueIndex: 66, position: 67, labelSeqId: 67 },
          selected: {
            residueIndex,
            position: expectedStructurePosition,
            labelSeqId: expectedStructurePosition,
          },
          last: {
            residueIndex: 1263,
            position: 1264,
            labelSeqId: 1264,
          },
        });

      await page.evaluate(
        (path) => window.__test!.setSequenceResidueSelections(path, []),
        documentId
      );
      await resetSelectedCodonOutlineDiagnostics(page);
      const target = await waitForVisibleCodonTarget(page, targetCodon);
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.down(modifier);
      await page.mouse.click(target.clientX, target.clientY);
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
            page.evaluate((path) => window.__test!.getSequenceResidueSelections(path), documentId),
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toMatchObject([
          {
            source: {
              kind: 'translation-track',
              id: documentId,
              surface: 'sequence-cds',
            },
            target: {
              moleculeKind: 'translated-cds',
              coordinateSystem: 'residue',
              intervals: [{ start: residueIndex, end: residueIndex }],
            },
            mappings: [
              {
                kind: 'coding-dna',
                referenceId: documentId,
                strand: 1,
                intervals: [{ start: targetCodon.start, end: targetCodon.end }],
              },
            ],
          },
        ]);
      await waitForSelectedCodonOutlineDraw(page, targetCodon, '2d');
      await expect
        .poll(
          async () => {
            const state = await page.evaluate(
              (structureId) => window.__test!.getStructureInteractionState(structureId),
              VPS8_8QX8_STRUCTURE_ID
            );
            return state
              ? {
                  selectedCount: state.selectedCount,
                  selected: state.selected.map((residue) => ({
                    chain: residue.chain,
                    authAsymId: residue.authAsymId,
                    labelAsymId: residue.labelAsymId,
                    entityId: residue.entityId,
                    position: residue.position,
                  })),
                }
              : null;
          },
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toEqual({
          selectedCount: 1,
          selected: [
            {
              chain: 'A',
              authAsymId: 'F',
              labelAsymId: 'A',
              entityId: '1',
              position: expectedStructurePosition,
            },
          ],
        });

      await expectTopDrawerResidueSelected(page, {
        chain: 'A',
        position: expectedStructurePosition,
        authAsymId: 'F',
        labelAsymId: 'A',
        expectedSelectedVisibleResidueCount: 1,
      });

      const molstarReadback = await expect
        .poll(
          async () =>
            page.evaluate(
              (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
              VPS8_8QX8_STRUCTURE_KEY
            ),
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toMatchObject({ ok: true })
        .then(() =>
          page.evaluate(
            (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
            VPS8_8QX8_STRUCTURE_KEY
          )
        );
      expect(molstarReadback).toMatchObject({ ok: true });
      if (!molstarReadback.ok) throw new Error(molstarReadback.message);
      expect(molstarReadback.residues).toHaveLength(1);
      expect(molstarReadback.residues[0]).toMatchObject({
        chain: 'A',
        authAsymId: 'F',
        labelAsymId: 'A',
        entityId: '1',
        position: expectedStructurePosition,
        labelSeqId: expectedStructurePosition,
        compId: 'THR',
      });
      expect(molstarReadback.residues[0].selectedAtomCount).toBe(
        molstarReadback.residues[0].totalResidueAtomCount
      );
      expect(molstarReadback.residues[0].totalResidueAtomCount).toBeGreaterThan(0);
      expect(molstarReadback.elementCount).toBe(molstarReadback.residues[0].selectedAtomCount);
    } finally {
      vps8Workspace.cleanup();
    }
  });
});

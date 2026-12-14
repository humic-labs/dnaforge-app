// @electron-lane macos-gpu
import {
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  S288C_VPS8_TRANSLATED_AA_COUNT,
  VPS8_P39702_STRUCTURE_ID,
  VPS8_P39702_STRUCTURE_KEY,
  VPS8_ALIAS_DISPLAY_LABEL,
  VPS8_ALIAS_STABLE_FEATURE_LABEL,
  createTestWorkspace,
  createVps8ProductLocusAliasFixture,
  expect,
  expectNativeMolstarGreenSelectionMarking,
  expectTopDrawerResidueSelected,
  findVisibleCdsAnnotationTarget,
  getLiveStructureLink,
  liveStructureResiduesForResidueIndex,
  mockVps8AlphaFoldStructureByteFetches,
  resetSelectedCodonOutlineDiagnostics,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  thrLTest,
  vps8AlphaFoldCandidateResult,
  vps8ForwardCodonForResidueIndex,
  waitForResidueSelectionStore,
  waitForSelectedCodonOutlineDraw,
  clickVisibleCodonTarget,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import { openSequenceDocument } from './electron-fixtures';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import { showStructureSequence, showStructureSequences } from './helpers/structure-viewer-controls';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  test('natural S288C VPS8 command-click selects provider-only AlphaFold residue in drawer DOM and MolStar', async ({
    page,
  }) => {
    test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

    const vps8Workspace = createTestWorkspace({
      name: 'e2e-vps8-alphafold-provider-selection',
      fixture: 'structureS288cVps8',
    });
    const residueIndex = 100;
    const targetCodon = vps8ForwardCodonForResidueIndex(residueIndex);
    const expectedStructurePosition = residueIndex + 1;

    try {
      await mockVps8AlphaFoldStructureByteFetches(page);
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
      const { documentId } = await openSequenceDocument(page, publishedFile());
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
        vps8AlphaFoldCandidateResult()
      );
      const openedDrawer = await page.evaluate(
        ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
        {
          path: documentId,
          label: 'VPS8 CDS (CORVET complex membrane-binding subunit VPS8)',
        }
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

      await showStructureSequence(page.getByTestId('structure-3d-panel'));
      await expect
        .poll(
          async () => {
            const link = await getLiveStructureLink(page, VPS8_P39702_STRUCTURE_ID);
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
          authAsymId: 'A',
          labelAsymId: 'A',
          entityId: '1',
          residueCount: S288C_VPS8_TRANSLATED_AA_COUNT,
          first: { residueIndex: 0, position: 1, labelSeqId: 1 },
          selected: {
            residueIndex,
            position: expectedStructurePosition,
            labelSeqId: expectedStructurePosition,
          },
          last: {
            residueIndex: S288C_VPS8_TRANSLATED_AA_COUNT - 1,
            position: S288C_VPS8_TRANSLATED_AA_COUNT,
            labelSeqId: S288C_VPS8_TRANSLATED_AA_COUNT,
          },
        });

      const structureResidue = (
        await liveStructureResiduesForResidueIndex(page, VPS8_P39702_STRUCTURE_ID, residueIndex, [
          'A',
        ])
      )[0];
      expect(structureResidue).toEqual({
        chain: 'A',
        position: expectedStructurePosition,
        authAsymId: 'A',
        labelAsymId: 'A',
        entityId: '1',
      });

      await page.evaluate(
        (path) => window.__test!.setSequenceResidueSelections(path, []),
        documentId
      );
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
              VPS8_P39702_STRUCTURE_ID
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
          async () => {
            const readback = await page.evaluate(
              (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
              VPS8_P39702_STRUCTURE_KEY
            );
            if (!readback.ok) return readback;
            return readback.residues;
          },
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toEqual([]);
      await resetSelectedCodonOutlineDiagnostics(page);

      await withPlatformCommandKey(page, async () => {
        await clickVisibleCodonTarget(page, targetCodon);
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
              VPS8_P39702_STRUCTURE_ID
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
              authAsymId: 'A',
              labelAsymId: 'A',
              entityId: '1',
              position: expectedStructurePosition,
            },
          ],
        });

      await expectTopDrawerResidueSelected(page, {
        chain: 'A',
        position: expectedStructurePosition,
        authAsymId: 'A',
        labelAsymId: 'A',
        expectedSelectedVisibleResidueCount: 1,
      });

      const molstarReadback = await expect
        .poll(
          async () =>
            page.evaluate(
              (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
              VPS8_P39702_STRUCTURE_KEY
            ),
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toMatchObject({ ok: true })
        .then(() =>
          page.evaluate(
            (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
            VPS8_P39702_STRUCTURE_KEY
          )
        );
      expect(molstarReadback).toMatchObject({ ok: true });
      if (!molstarReadback.ok) throw new Error(molstarReadback.message);
      expect(molstarReadback.residues).toHaveLength(1);
      expect(molstarReadback.residues[0]).toMatchObject({
        chain: 'A',
        authAsymId: 'A',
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

  test('natural S288C VPS8 product/locus alias selections made before View Structure hydrate the AlphaFold drawer and MolStar', async ({
    page,
  }) => {
    test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

    const workspace = createTestWorkspace({
      name: 'e2e-vps8-product-locus-alias-selection',
      fixture: 'structureS288cVps8',
    });
    const sequencePath = createVps8ProductLocusAliasFixture(workspace.gbFile);
    const residueIndices = [100, 109];
    const codons = residueIndices.map(vps8ForwardCodonForResidueIndex);
    const expectedPositions = residueIndices.map((index) => index + 1);

    try {
      await mockVps8AlphaFoldStructureByteFetches(page);
      await page.evaluate(() => {
        (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
      });
      await mountRendererWorkspace(page, workspace.dir);
      await page.evaluate(
        (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
        workspace.dir
      );
      const publishedFile = () => resolveMigratedFixtureSequence(workspace.dir, sequencePath);
      await expect.poll(publishedFile).not.toBe(sequencePath);
      const { documentId } = await openSequenceDocument(page, publishedFile());
      await page.evaluate(
        (path) => (window.__test as any).setSequenceViewMode?.(path, '2d'),
        documentId
      );
      await waitForResidueSelectionStore(page, documentId);
      await page.evaluate(
        (result) => window.__test!.setStructureDrawerResolverResultForTest(result),
        vps8AlphaFoldCandidateResult()
      );

      for (const codon of codons) {
        await withPlatformCommandKey(page, async () => {
          await clickVisibleCodonTarget(page, codon);
        });
      }

      const beforeOpen = await page.evaluate(async (path) => {
        const state = await window.__test!.getSequenceResidueSelectionState(path);
        return {
          revision: state.revision,
          selections: state.selections.map((selection) => ({
            moleculeId: selection.target.moleculeId,
            targetLabel: selection.target.label,
            intervals: selection.target.intervals,
          })),
        };
      }, documentId);
      expect(beforeOpen.revision).toBeGreaterThan(0);
      expect(beforeOpen.selections).toEqual(
        residueIndices.map((residueIndex) => ({
          moleculeId: `translated-cds:${documentId}:${VPS8_ALIAS_DISPLAY_LABEL}:1-3825:1`,
          targetLabel: VPS8_ALIAS_DISPLAY_LABEL,
          intervals: [{ start: residueIndex, end: residueIndex }],
        }))
      );
      await expect(page.locator('[data-testid="structure-3d-panel"]')).toHaveCount(0);

      const proteinTarget = await findVisibleCdsAnnotationTarget(
        page,
        VPS8_ALIAS_STABLE_FEATURE_LABEL
      );
      await page.mouse.click(proteinTarget.clientX, proteinTarget.clientY, { button: 'right' });
      const viewStructure = page.getByRole('menuitem', {
        name: `View Structure (${VPS8_ALIAS_STABLE_FEATURE_LABEL})`,
      });
      await expect(viewStructure).toBeVisible();
      await viewStructure.click();
      await expect(page.locator('[data-testid="structure-candidate-row"]')).toHaveCount(1);
      await page.locator('[data-testid="structure-candidate-row"]').click();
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
      await showStructureSequences(page.locator('[data-testid="structure-drawer-content"]'));

      await showStructureSequence(page.getByTestId('structure-3d-panel'));
      await expect
        .poll(
          async () => {
            const canonical = await page.evaluate(
              (path) => window.__test!.getSequenceResidueSelectionState(path),
              documentId
            );
            const links = await page.evaluate(() => window.__test!.getStructureLinksForTest());
            const link = Object.values(links).find(
              (candidate: any) =>
                candidate?.structureId === VPS8_P39702_STRUCTURE_ID &&
                candidate?.sequenceDocumentId === documentId
            ) as any;
            const interaction = await page.evaluate(
              (structureId) => window.__test!.getStructureInteractionState(structureId),
              VPS8_P39702_STRUCTURE_ID
            );
            const drawer = await page.evaluate(
              (structureId) =>
                window.__test!.getStructureDrawerSelectedResidueDomForTest(structureId),
              VPS8_P39702_STRUCTURE_ID
            );
            const molstar = await page.evaluate(
              (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
              VPS8_P39702_STRUCTURE_KEY
            );
            return {
              canonicalRevision: canonical.revision,
              linkMoleculeId: link?.residueMolecule?.moleculeId ?? null,
              linkFeatureId: link?.cdsFeatureId ?? null,
              interactionPositions:
                interaction?.selected.map((residue) => residue.position).sort((a, b) => a - b) ??
                [],
              drawerPositions: drawer.map((residue) => residue.position).sort((a, b) => a - b),
              molstarOk: molstar.ok,
              molstarPositions: molstar.ok
                ? molstar.residues.map((residue) => residue.position).sort((a, b) => a - b)
                : [],
            };
          },
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toEqual({
          canonicalRevision: beforeOpen.revision,
          linkMoleculeId: beforeOpen.selections[0].moleculeId,
          linkFeatureId: VPS8_ALIAS_DISPLAY_LABEL,
          interactionPositions: expectedPositions,
          drawerPositions: expectedPositions,
          molstarOk: true,
          molstarPositions: expectedPositions,
        });

      await expectNativeMolstarGreenSelectionMarking(page, VPS8_P39702_STRUCTURE_KEY);

      const liveResidues = await page.evaluate(
        (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
        VPS8_P39702_STRUCTURE_KEY
      );
      expect(liveResidues).toMatchObject({ ok: true });
      if (!liveResidues.ok) throw new Error(liveResidues.message);

      const chainHeader = page.getByTestId('chain-header').first();
      await chainHeader.click({ button: 'right' });
      const contextMenu = page.getByTestId('structure-context-menu');
      await expect(contextMenu).toBeVisible();
      await contextMenu
        .getByRole('menuitem', {
          name: `Ask AI about ${expectedPositions.length} selected residues`,
        })
        .click();
      const picker = page.getByTestId('ask-ai-picker');
      await expect(picker).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(picker).toBeHidden();

      const chip = page
        .getByTestId('ask-ai-inline-chat')
        .locator('[data-testid^="ref-chip-"]')
        .first();
      await expect(chip).toBeVisible();
      const referenceId = ((await chip.getAttribute('data-testid')) ?? '').replace(
        /^ref-chip-/,
        ''
      );
      const reference = await page.evaluate(
        (id) => window.__test!.getEntityReferenceForTest(id),
        referenceId
      );
      const descriptor = JSON.parse((reference as { data: string }).data) as {
        measured: {
          residueIdentityKnownCount: number;
          residueIdentityUnknownCount: number;
          residues: Array<{
            authSeqId: number;
            labelCompId: string | null;
            identityStatus: 'known' | 'unknown';
          }>;
        };
      };
      expect(descriptor.measured).toMatchObject({
        residueIdentityKnownCount: expectedPositions.length,
        residueIdentityUnknownCount: 0,
      });
      expect(
        descriptor.measured.residues.map(({ authSeqId, labelCompId, identityStatus }) => ({
          authSeqId,
          labelCompId,
          identityStatus,
        }))
      ).toEqual(
        liveResidues.residues
          .map(({ position, compId }) => ({
            authSeqId: position,
            labelCompId: compId,
            identityStatus: 'known' as const,
          }))
          .sort((left, right) => left.authSeqId - right.authSeqId)
      );
    } finally {
      workspace.cleanup();
    }
  });
});

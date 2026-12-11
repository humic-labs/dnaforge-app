// @electron-lane macos-gpu
import {
  ATPD_6OQR_MULTIMER_STRUCTURE_ID,
  ATPD_6OQR_MULTIMER_STRUCTURE_KEY,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpDMultimerCandidateResult,
  atpDReverseCodonForResidueIndex,
  expect,
  expectTopDrawerResidueSelected,
  expectTopDrawerResidueVisible,
  expectAtpDInteractionSelection,
  resetAtpDMultimerSelection,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  scrollTopDrawerResidueIntoView,
  shouldSkipMolstarLiveWebglOnThisRunner,
  test,
  resetCrossSurfaceTestPage,
  openFixtureStructureDrawer,
  openInteractiveSequenceCanvas,
  selectFirstStructureCandidate,
} from './cross-surface-residue';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import { testWithWorkspace } from './electron-fixtures';

const projectTest = testWithWorkspace({
  name: 'e2e-atpd-6oqr-register-mismatch',
  fixture: 'mg1655AtpD',
});

projectTest.use({ startupMode: 'empty-e2e' });

projectTest.describe('Cross-surface residue hover SSOT — L3', () => {
  projectTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  projectTest(
    'real MG1655 atpD structure AA row replaces sequence selection across D/E/F protomers',
    async ({ page, workspace }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

      const expectedChains = [
        { chain: 'J', labelAsymId: 'J', authAsymId: 'D', entityId: '6' },
        { chain: 'I', labelAsymId: 'I', authAsymId: 'E', entityId: '6' },
        { chain: 'H', labelAsymId: 'H', authAsymId: 'F', entityId: '6' },
      ];

      await mockAtpGStructureByteFetches(page);
      await page.evaluate(() => {
        (window as unknown as DesktopTestWindow).__forceMainThreadCanvas = true;
      });
      const [sourcePath] = workspace.files;
      const publishedFile = () =>
        resolveMigratedFixtureSequence(workspace.dir, sourcePath);
      await expect.poll(publishedFile).not.toBe(sourcePath);
      const documentId = await openSequenceDocument(page, publishedFile());
      const translatedMoleculeId = `translated-cds:${documentId}:b3732:1-1383:-1`;
      await openInteractiveSequenceCanvas(page, documentId, 30_000);

      await openFixtureStructureDrawer(page, documentId, 'atpD', atpDMultimerCandidateResult());
      await selectFirstStructureCandidate(page);

      await resetAtpDMultimerSelection(page, documentId);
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
      await expectAtpDInteractionSelection(page, reverseExpectedResidues);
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
    }
  );
});

// @electron-lane macos-gpu
import {
  ATPG_1FS0_STRUCTURE_ID,
  ATPG_1FS0_STRUCTURE_KEY,
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  atpGReverseCodonForResidueIndex,
  atpGSingleCandidateResult,
  cameraDelta,
  createTestWorkspace,
  clickVisibleCodonTarget,
  expect,
  expectTopDrawerResidueSelected,
  expectTopDrawerResidueVisible,
  findLiveMolstarEmptyCanvasPoint,
  liveStructureResiduesForResidueIndex,
  mockAtpGStructureByteFetches,
  openSequenceDocument,
  pixelDiffStats,
  pixelStats,
  readActiveStructureCameraSnapshot,
  screenshotAroundPoint,
  shouldSkipMolstarLiveWebglOnThisRunner,
  stableCanvasFrames,
  structurePanelCanvasLocator,
  test,
  thrLTest,
  waitForCameraDeltaGreaterThan,
  waitForResidueSelectionStore,
  waitForStableStructureCamera,
  waitForVisibleCodonTarget,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => resetCrossSurfaceTestPage(page));

  thrLTest(
    'real MG1655 atpG blank MolStar canvas click and explicit clear clear every synced surface',
    async ({ page }) => {
      test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

      const atpWorkspace = createTestWorkspace({
        name: 'e2e-atpg-sequence-selection-to-molstar',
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

        const projectFiles = page.getByRole('tree', { name: 'Project files' });
        if (await projectFiles.isVisible()) {
          await page.getByTestId('files-button').click();
        }
        await expect(projectFiles).toBeHidden();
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
        const rowResidue = await expectTopDrawerResidueVisible(page, targetResidue);

        const molstarCanvas = structurePanelCanvasLocator(page);
        const readMolstarViewport = () =>
          molstarCanvas.evaluate((canvas) => {
            const allocation = canvas.closest('.molstar-viewer-shell')?.parentElement;
            if (!allocation) throw new Error('The live MolStar viewport allocation is absent');
            const allocatedHeight = allocation.getBoundingClientRect().height;
            const canvasHeight = canvas.getBoundingClientRect().height;
            const panel = allocation.closest('[data-testid="structure-3d-panel"]');
            return {
              allocatedHeight,
              canvasHeight,
              allocatedWidth: allocation.getBoundingClientRect().width,
              panelHeight: panel?.getBoundingClientRect().height,
              controlsHeight: panel
                ?.querySelector('[data-testid="structure-controls"]')
                ?.getBoundingClientRect().height,
              windowWidth: window.innerWidth,
              windowHeight: window.innerHeight,
              ready: allocatedHeight >= 240 && Math.abs(canvasHeight - allocatedHeight) < 1,
            };
          });
        const waitForMolstarViewport = async () => {
          try {
            await expect.poll(readMolstarViewport).toMatchObject({ ready: true });
          } catch (error) {
            await test.info().attach('molstar-viewport-allocation.json', {
              body: Buffer.from(
                JSON.stringify(
                  await readMolstarViewport().catch((diagnosticError) => ({
                    diagnosticError: String(diagnosticError),
                  }))
                )
              ),
              contentType: 'application/json',
            });
            throw error;
          }
        };
        const chainTableResize = page.getByTestId('structure-chain-table-resize-handle');

        await chainTableResize.focus();
        await chainTableResize.press('Home');
        await expect(chainTableResize).toHaveAttribute(
          'aria-valuenow',
          (await chainTableResize.getAttribute('aria-valuemin')) ?? ''
        );
        await waitForMolstarViewport();
        await test.info().attach('molstar-viewport-ready.json', {
          body: Buffer.from(JSON.stringify(await readMolstarViewport())),
          contentType: 'application/json',
        });
        const screenshotMolstarCanvas = async () => {
          await waitForMolstarViewport();
          return molstarCanvas.screenshot();
        };

        await waitForVisibleCodonTarget(page, targetCodon);
        const screenshotCurrentCodon = async (phase: string) => {
          const currentTarget = await waitForVisibleCodonTarget(page, targetCodon);
          const screenshot = await screenshotAroundPoint(page, currentTarget, {
            width: 96,
            height: 72,
          });
          await test.info().attach(`atpG-sequence-${phase}-codon.png`, {
            body: screenshot,
            contentType: 'image/png',
          });
          await test.info().attach(`atpG-sequence-${phase}-target.json`, {
            body: Buffer.from(JSON.stringify(currentTarget)),
            contentType: 'application/json',
          });
          return screenshot;
        };
        const clearPointerHover = async () => {
          await page.getByTestId('files-button').hover();
          await expect
            .poll(
              async () => {
                const state = await page.evaluate(
                  (id) => window.__test!.getStructureInteractionState(id),
                  ATPG_1FS0_STRUCTURE_ID
                );
                const codon = await page.evaluate(
                  () => (window as unknown as DesktopTestWindow).__hoveredCodon?.() ?? null
                );
                return { hovered: state?.hovered ?? null, codonSource: codon?.source ?? null };
              },
              { timeout: 5_000, intervals: [100, 250, 500] }
            )
            .toMatchObject({ hovered: null, codonSource: null });
          await expect(page.getByTestId('structure-hover-tooltip')).toBeHidden();
        };
        await expect(molstarCanvas).toBeVisible({ timeout: 30_000 });

        await page.evaluate(
          (path) => window.__test!.setSequenceResidueSelections(path, []),
          documentId
        );
        const sequenceBefore = await screenshotCurrentCodon('before');
        const topBefore = await rowResidue.screenshot();

        await clearPointerHover();
        const [molstarBefore0, molstarBefore1] = await stableCanvasFrames(screenshotMolstarCanvas);
        await test.info().attach('atpG-molstar-before-canvas.png', {
          body: molstarBefore1,
          contentType: 'image/png',
        });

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
        await expect
          .poll(
            async () =>
              page.evaluate(
                (structureId) => window.__test!.getStructureInteractionState(structureId),
                ATPG_1FS0_STRUCTURE_ID
              ),
            { timeout: 5_000, intervals: [100, 250, 500] }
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
        await expectTopDrawerResidueSelected(page, {
          ...targetResidue,
          expectedSelectedVisibleResidueCount: 1,
        });

        const sequenceSelected = await screenshotCurrentCodon('selected');
        const topSelected = await rowResidue.screenshot();
        await clearPointerHover();
        await page.waitForTimeout(1_000);
        const molstarSelected = await screenshotMolstarCanvas();
        await test.info().attach('atpG-molstar-selected-canvas.png', {
          body: molstarSelected,
          contentType: 'image/png',
        });
        const sequenceBeforeStats = await pixelStats(sequenceBefore);
        const sequenceSelectedStats = await pixelStats(sequenceSelected);
        const topBeforeStats = await pixelStats(topBefore);
        const topSelectedStats = await pixelStats(topSelected);
        const molstarBeforeStats = await pixelStats(molstarBefore1);
        const molstarSelectedStats = await pixelStats(molstarSelected);
        const markingState = await page.evaluate(
          async ({ id, key }) => ({
            interaction: await window.__test!.getStructureInteractionState(id),
            diagnostics: await window.__test!.getStructureSpinDiagnostics(key),
          }),
          { id: ATPG_1FS0_STRUCTURE_ID, key: ATPG_1FS0_STRUCTURE_KEY }
        );
        await test.info().attach('atpG-selection-marking-state.json', {
          body: Buffer.from(JSON.stringify(markingState)),
          contentType: 'application/json',
        });
        const molstarIdleDiff = await pixelDiffStats(molstarBefore0, molstarBefore1);
        const molstarSelectionDiff = await pixelDiffStats(molstarBefore1, molstarSelected);

        expect(
          sequenceSelectedStats.saturatedGreen - sequenceBeforeStats.saturatedGreen,
          `sequence chevron did not gain selected green pixels: before=${JSON.stringify(sequenceBeforeStats)} after=${JSON.stringify(sequenceSelectedStats)}`
        ).toBeGreaterThan(100);
        const topSelectionDiff = await pixelDiffStats(topBefore, topSelected);
        expect(
          topSelectionDiff.changed,
          `top amino-acid row did not visibly change when selected: before=${JSON.stringify(topBeforeStats)} after=${JSON.stringify(topSelectedStats)} diff=${JSON.stringify(topSelectionDiff)}`
        ).toBeGreaterThan(20);
        expect(
          molstarSelectionDiff.changed,
          `MolStar selection repaint was not above idle drift: idle=${JSON.stringify(molstarIdleDiff)} selected=${JSON.stringify(molstarSelectionDiff)}`
        ).toBeGreaterThan(Math.max(500, molstarIdleDiff.changed * 8 + 100));
        expect(
          molstarSelectionDiff.big,
          `MolStar high-amplitude repaint was not above idle drift: idle=${JSON.stringify(molstarIdleDiff)} selected=${JSON.stringify(molstarSelectionDiff)}`
        ).toBeGreaterThan(Math.max(100, molstarIdleDiff.big * 8 + 50));
        expect(
          molstarSelectedStats.greenTint - molstarBeforeStats.greenTint,
          `MolStar selection did not add green edge pixels before centering: before=${JSON.stringify(molstarBeforeStats)} selected=${JSON.stringify(molstarSelectedStats)}`
        ).toBeGreaterThan(20);

        const selectedMarkingDiagnostics = await expect
          .poll(
            () =>
              page.evaluate(async (structureKey) => {
                const diagnostics = await window.__test!.getStructureSpinDiagnostics();
                return diagnostics.find(
                  (diagnostic) =>
                    diagnostic.isConnected &&
                    diagnostic.structureCount > 0 &&
                    diagnostic.key.startsWith(structureKey)
                );
              }, ATPG_1FS0_STRUCTURE_KEY),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({
            canvasTransparency: 'wboit',
            canvasPostprocessing: {
              antialiasing: { name: 'smaa' },
            },
            canvasMarking: {
              enabled: true,
              selectEdgeColor: 0x00ca00,
              selectEdgeStrength: 1,
            },
          })
          .then(() =>
            page.evaluate(async (structureKey) => {
              const diagnostics = await window.__test!.getStructureSpinDiagnostics();
              return diagnostics.find(
                (diagnostic) =>
                  diagnostic.isConnected &&
                  diagnostic.structureCount > 0 &&
                  diagnostic.key.startsWith(structureKey)
              );
            }, ATPG_1FS0_STRUCTURE_KEY)
          );
        expect(
          Math.max(...(selectedMarkingDiagnostics?.renderObjectMarkerAverages ?? [0])),
          `Mol* selection state did not reach the marking render objects: ${JSON.stringify(selectedMarkingDiagnostics)}`
        ).toBeGreaterThan(0);

        const associationNotice = page.getByTestId('toast-info').filter({
          hasText: 'Make DNAForge the default app for GenBank files?',
        });
        if (await associationNotice.isVisible()) {
          await associationNotice.getByRole('button', { name: 'Not now', exact: true }).click();
        }
        const cameraBeforeCenter = await waitForStableStructureCamera(
          page,
          ATPG_1FS0_STRUCTURE_KEY
        );
        await page
          .getByTestId('structure-selection-controls')
          .getByRole('button', { name: 'Target selection', exact: true })
          .click();
        await waitForCameraDeltaGreaterThan(
          page,
          ATPG_1FS0_STRUCTURE_KEY,
          cameraBeforeCenter,
          0.01
        );
        const cameraAfterCenter = await waitForStableStructureCamera(page, ATPG_1FS0_STRUCTURE_KEY);
        const centeredDeltaFromBaseline = cameraDelta(cameraBeforeCenter, cameraAfterCenter);
        expect(
          centeredDeltaFromBaseline,
          `Center button did not move the real MolStar camera: before=${JSON.stringify(
            cameraBeforeCenter
          )} after=${JSON.stringify(cameraAfterCenter)}`
        ).toBeGreaterThan(0.01);
        await page.getByTestId('files-button').hover();
        const molstarCenteredSelection = await screenshotMolstarCanvas();
        await test.info().attach('atpG-molstar-centered-selection-canvas.png', {
          body: molstarCenteredSelection,
          contentType: 'image/png',
        });

        const emptyMolstarCanvasPoint = await findLiveMolstarEmptyCanvasPoint(
          page,
          ATPG_1FS0_STRUCTURE_ID
        );
        await page.evaluate(() => {
          delete (window as unknown as DesktopTestWindow).__WAYPOINT_MOLSTAR_EMPTY_CLICK__;
          delete (window as unknown as DesktopTestWindow).__WAYPOINT_MOLSTAR_INTERACTION_CLICK__;
        });
        await page.mouse.click(emptyMolstarCanvasPoint.x, emptyMolstarCanvasPoint.y);
        await waitForCameraDeltaGreaterThan(page, ATPG_1FS0_STRUCTURE_KEY, cameraAfterCenter, 0.01);
        const cameraAfterBlankClick = await waitForStableStructureCamera(
          page,
          ATPG_1FS0_STRUCTURE_KEY
        );
        const blankDeltaFromBaseline = cameraDelta(cameraBeforeCenter, cameraAfterBlankClick);
        expect(
          blankDeltaFromBaseline,
          `blank MolStar canvas click did not reset/recenter the camera toward baseline: baseline=${JSON.stringify(
            cameraBeforeCenter
          )} centered=${JSON.stringify(cameraAfterCenter)} afterBlank=${JSON.stringify(
            cameraAfterBlankClick
          )}`
        ).toBeLessThan(centeredDeltaFromBaseline * 0.75);
        const readSelectionSnapshot = () =>
          page.evaluate(
            async ({ path, structureId, point, targetCodon }) => {
              const element = document.elementFromPoint(point.x, point.y);
              const selectedCodons = await window.__test!.getSequenceSelectedCodons(path);
              const selectedResidues = await window.__test!.getSequenceResidueSelections(path);
              const structure = await window.__test!.getStructureInteractionState(structureId);
              return {
                selectedCodons,
                selectedResidueCount: selectedResidues.length,
                structureSelectedCount: structure?.selectedCount ?? null,
                hasTargetCodon: selectedCodons.some(
                  (codon) =>
                    codon.start === targetCodon.start &&
                    codon.end === targetCodon.end &&
                    codon.strand === targetCodon.strand
                ),
                elementAtEmptyPoint: {
                  tag: element?.tagName ?? null,
                  testId:
                    element instanceof HTMLElement ? element.getAttribute('data-testid') : null,
                },
                emptyClick:
                  (window as unknown as DesktopTestWindow).__WAYPOINT_MOLSTAR_EMPTY_CLICK__ ?? null,
              };
            },
            {
              path: documentId,
              structureId: ATPG_1FS0_STRUCTURE_ID,
              point: emptyMolstarCanvasPoint,
              targetCodon,
            }
          );
        let blankClearSnapshot = await readSelectionSnapshot();
        await expect
          .poll(
            async () => {
              blankClearSnapshot = await readSelectionSnapshot();
              return (
                blankClearSnapshot.selectedCodons.length === 0 &&
                blankClearSnapshot.selectedResidueCount === 0 &&
                blankClearSnapshot.structureSelectedCount === 0 &&
                blankClearSnapshot.emptyClick?.last?.stage ===
                  'primary-canvas-click-preserve-selection' &&
                blankClearSnapshot.emptyClick?.last?.primaryCanvasClassification === 'empty' &&
                blankClearSnapshot.emptyClick?.last?.calledBlankPrimaryCanvasClick === true
              );
            },
            { timeout: 3_000, intervals: [50, 100, 150] }
          )
          .toBe(true)
          .catch(() => undefined);
        expect(
          blankClearSnapshot,
          `empty MolStar canvas click must clear every synced selection surface: ${JSON.stringify(
            blankClearSnapshot,
            null,
            2
          )}`
        ).toMatchObject({
          selectedCodons: [],
          selectedResidueCount: 0,
          structureSelectedCount: 0,
          hasTargetCodon: false,
          emptyClick: {
            last: {
              stage: 'primary-canvas-click-preserve-selection',
              primaryCanvasClassification: 'empty',
              calledBlankPrimaryCanvasClick: true,
            },
          },
        });
        await expect(rowResidue).not.toHaveAttribute('data-state', 'selected', {
          timeout: 5_000,
        });

        await withPlatformCommandKey(page, () => clickVisibleCodonTarget(page, targetCodon));
        await expectTopDrawerResidueSelected(page, {
          ...targetResidue,
          expectedSelectedVisibleResidueCount: 1,
        });
        await clearPointerHover();
        await expect
          .poll(async () => {
            const diagnostics = await page.evaluate(() => {
              if (!window.__test) throw new Error('Electron test bridge is unavailable');
              return window.__test.getStructureSpinDiagnostics();
            });
            const active = diagnostics.find(
              (diagnostic) =>
                diagnostic.isConnected && diagnostic.key.startsWith(ATPG_1FS0_STRUCTURE_KEY)
            );
            return Math.max(...(active?.renderObjectMarkerAverages ?? [0]));
          })
          .toBeGreaterThan(0);

        const cameraBeforeExplicitClear = await waitForStableStructureCamera(
          page,
          ATPG_1FS0_STRUCTURE_KEY
        );
        const molstarBeforeExplicitClear = await screenshotMolstarCanvas();
        const molstarBeforeExplicitClearStats = await pixelStats(molstarBeforeExplicitClear);
        await page.locator('[data-testid="structure-clear-selection-button"]').click();
        let clearSnapshot = await readSelectionSnapshot();
        await expect
          .poll(
            async () => {
              clearSnapshot = await readSelectionSnapshot();
              return (
                clearSnapshot.selectedCodons.length === 0 &&
                clearSnapshot.selectedResidueCount === 0 &&
                clearSnapshot.structureSelectedCount === 0
              );
            },
            { timeout: 5_000, intervals: [50, 100, 150] }
          )
          .toBe(true)
          .catch(() => undefined);
        expect(
          clearSnapshot,
          `explicit MolStar overlay clear did not clear every synced selection surface: ${JSON.stringify(
            clearSnapshot,
            null,
            2
          )}`
        ).toMatchObject({
          selectedCodons: [],
          selectedResidueCount: 0,
          structureSelectedCount: 0,
        });
        await expect
          .poll(
            () =>
              page.evaluate(async (structureKey) => {
                const diagnostics = await window.__test!.getStructureSpinDiagnostics();
                const active = diagnostics.find(
                  (diagnostic) =>
                    diagnostic.isConnected &&
                    diagnostic.structureCount > 0 &&
                    diagnostic.key.startsWith(structureKey)
                );
                return Math.max(...(active?.renderObjectMarkerAverages ?? [0]));
              }, ATPG_1FS0_STRUCTURE_KEY),
            { timeout: 5_000, intervals: [100, 250, 500] }
          )
          .toBe(0);
        await page.waitForTimeout(500); // E2E-2207-window: observe camera state after delayed selection clearing.
        const cameraAfterExplicitClear = await readActiveStructureCameraSnapshot(
          page,
          ATPG_1FS0_STRUCTURE_KEY
        );
        expect(
          cameraDelta(cameraBeforeExplicitClear, cameraAfterExplicitClear),
          `explicit Clear must not reset/recenter the camera: before=${JSON.stringify(
            cameraBeforeExplicitClear
          )} after=${JSON.stringify(cameraAfterExplicitClear)}`
        ).toBeLessThan(0.001);
        await expect(rowResidue).not.toHaveAttribute('data-state', 'selected', {
          timeout: 5_000,
        });

        const sequenceCleared = await screenshotCurrentCodon('cleared');
        const topCleared = await rowResidue.screenshot();
        await page.waitForTimeout(1_000);
        const molstarCleared = await screenshotMolstarCanvas();
        await test.info().attach('atpG-molstar-cleared-canvas.png', {
          body: molstarCleared,
          contentType: 'image/png',
        });
        const sequenceClearedStats = await pixelStats(sequenceCleared);
        const topClearedStats = await pixelStats(topCleared);
        const molstarClearedStats = await pixelStats(molstarCleared);
        const molstarClearDiff = await pixelDiffStats(molstarBeforeExplicitClear, molstarCleared);
        expect(
          sequenceSelectedStats.saturatedGreen - sequenceClearedStats.saturatedGreen,
          `sequence chevron selected green pixels did not clear: selected=${JSON.stringify(sequenceSelectedStats)} cleared=${JSON.stringify(sequenceClearedStats)}`
        ).toBeGreaterThan(100);
        const topClearDiff = await pixelDiffStats(topSelected, topCleared);
        expect(
          topClearDiff.changed,
          `top amino-acid row did not visibly clear its selection: selected=${JSON.stringify(topSelectedStats)} cleared=${JSON.stringify(topClearedStats)} diff=${JSON.stringify(topClearDiff)}`
        ).toBeGreaterThan(20);
        expect(
          molstarClearDiff.changed,
          `MolStar clear repaint was not above idle drift: idle=${JSON.stringify(molstarIdleDiff)} selectedToCleared=${JSON.stringify(molstarClearDiff)}`
        ).toBeGreaterThan(Math.max(500, molstarIdleDiff.changed * 8 + 100));
        expect(
          molstarClearDiff.big,
          `MolStar clear high-amplitude repaint was not above idle drift: idle=${JSON.stringify(molstarIdleDiff)} selectedToCleared=${JSON.stringify(molstarClearDiff)}`
        ).toBeGreaterThan(Math.max(100, molstarIdleDiff.big * 8 + 50));
        expect(
          molstarBeforeExplicitClearStats.canonicalMolstarSelectionGreen,
          `selected MolStar canvas lacks native selection edges: ${JSON.stringify(molstarBeforeExplicitClearStats)}`
        ).toBeGreaterThan(0);
        expect(
          molstarClearedStats.canonicalMolstarSelectionGreen,
          `MolStar clear retained native selection edges at the same camera: ${JSON.stringify(molstarClearedStats)}`
        ).toBe(0);
      } finally {
        atpWorkspace.cleanup();
      }
    }
  );
});

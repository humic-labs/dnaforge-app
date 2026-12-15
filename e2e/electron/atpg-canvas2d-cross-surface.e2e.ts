// @electron-lane macos-gpu
import {
  MG1655_ATPG_CDS_START,
  basename,
  createTestWorkspace,
  expect,
  thrLTest,
  waitForResidueSelectionStore,
  withPlatformCommandKey,
  resetCrossSurfaceTestPage,
} from './cross-surface-residue';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  fixtureSequenceProjectPath,
  mountFixtureSequenceProject,
} from './helpers/fixture-sequence-project';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'Cmd-click on the real MG1655 atpG CDS-slice 2D label strip selects that residue while the structure drawer is open',
    async ({ page }) => {
      const atpWorkspace = createTestWorkspace({
        name: 'e2e-atpg-residue-selection',
        fixture: 'mg1655AtpG',
      });
      try {
        await mountFixtureSequenceProject(page, atpWorkspace.dir);
        const opened = await page.evaluate(
          async (path) => window.__test!.openFileAndGetDocument(path),
          fixtureSequenceProjectPath(atpWorkspace.dir, atpWorkspace.gbFile)
        );
        expect(
          opened,
          `openFileAndGetDocument should resolve ${basename(atpWorkspace.gbFile)}`
        ).not.toBeNull();
        const documentId = opened!.documentId;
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

        await page.evaluate(() => window.__test!.setStructureDrawerResolverResultForTest(null));
        const openedDrawer = await page.evaluate(
          ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
          { path: documentId, label: 'atpG' }
        );
        expect(openedDrawer).toMatchObject({ ok: true });
        await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
          timeout: 5_000,
        });
        await expect
          .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
            timeout: 5_000,
            intervals: [100, 250, 500],
          })
          .not.toBe('closed');

        await page.evaluate((position) => {
          (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(position);
        }, MG1655_ATPG_CDS_START);

        await expect
          .poll(
            async () =>
              page.evaluate((position) => {
                const anchor = (
                  window as unknown as DesktopTestWindow
                ).__sequenceViewerDiagnostics?.viewportAnchor?.();
                if (!anchor || typeof anchor.centerBp !== 'number') return false;
                return Math.abs(anchor.centerBp - (position - 1)) < 2_500;
              }, MG1655_ATPG_CDS_START),
            { timeout: 10_000, intervals: [100, 250, 500] }
          )
          .toBe(true);

        const target = await page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>(
            'canvas[data-testid="sequence-canvas-interactive"]'
          );
          const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
          if (!canvas || !diagnostics?.hitTargetAt) return null;
          const rect = canvas.getBoundingClientRect();
          for (let localY = 8; localY < Math.min(rect.height - 24, 760); localY += 2) {
            for (let localX = 16; localX < Math.min(rect.width - 16, 880); localX += 4) {
              const clientX = rect.left + localX;
              const clientY = rect.top + localY;
              const labelHit = diagnostics.hitTargetAt(clientX, clientY);
              const label = String(labelHit?.annotation?.name ?? labelHit?.annotation?.label ?? '');
              if (
                labelHit?.type !== 'annotation' ||
                labelHit.annotation?.type !== 'CDS' ||
                !/\batpG\b/i.test(label)
              ) {
                continue;
              }
              for (let dy = 6; dy <= 34; dy += 2) {
                const codonHit = diagnostics.hitTargetAt(clientX, clientY + dy);
                if (codonHit?.type === 'codon' && codonHit.isOverlayClick === false) {
                  return {
                    clientX,
                    clientY: clientY + dy,
                    label,
                    codon: {
                      start: codonHit.start,
                      end: codonHit.end,
                      strand: codonHit.strand,
                    },
                  };
                }
              }
            }
          }
          return null;
        });
        expect(
          target,
          'expected to find the visible real MG1655 atpG CDS label-strip target with a codon below'
        ).not.toBeNull();

        await page.evaluate(
          (path) => window.__test!.setSequenceResidueSelections(path, []),
          documentId
        );
        await page.evaluate(() => {
          if ((window as unknown as DesktopTestWindow).__test) {
            delete (window as unknown as DesktopTestWindow).__test.residueSelectionPointerDebug;
          }
        });
        await expect
          .poll(
            async () =>
              page.evaluate((point) => {
                const diagnostics = (window as unknown as DesktopTestWindow)
                  .__sequenceViewerDiagnostics;
                const hit = diagnostics?.hitTargetAt?.(point.clientX, point.clientY);
                if (hit?.type !== 'codon') return { type: hit?.type ?? null };
                return {
                  type: hit.type,
                  isOverlayClick: hit.isOverlayClick,
                  start: hit.start,
                  end: hit.end,
                  strand: hit.strand,
                };
              }, target!),
            { timeout: 5_000, intervals: [100, 250, 500] }
          )
          .toMatchObject({
            type: 'codon',
            isOverlayClick: false,
            start: target!.codon.start,
            end: target!.codon.end,
            strand: target!.codon.strand,
          });
        await withPlatformCommandKey(page, async () => {
          await page.mouse.click(target!.clientX, target!.clientY);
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
              start: target!.codon.start,
              end: target!.codon.end,
              strand: target!.codon.strand,
            },
          });
        await expect
          .poll(
            async () =>
              page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
            { timeout: 5_000, intervals: [100, 250, 500] }
          )
          .toEqual([target!.codon]);

        const selections = await page.evaluate(
          (path) => window.__test!.getSequenceResidueSelections(path),
          documentId
        );
        expect(selections).toHaveLength(1);
        expect(selections[0]).toMatchObject({
          source: { kind: 'translation-track', surface: 'sequence-cds', label: 'b3733' },
          target: {
            moleculeKind: 'translated-cds',
            coordinateSystem: 'residue',
            label: 'b3733',
          },
          mappings: [
            {
              kind: 'coding-dna',
              referenceId: documentId,
              featureId: 'b3733',
              intervals: [{ start: target!.codon.start, end: target!.codon.end }],
              strand: target!.codon.strand,
            },
          ],
        });
      } finally {
        atpWorkspace.cleanup();
      }
    }
  );
});

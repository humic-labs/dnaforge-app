import { expect, type Page } from '@playwright/test';
import { openStructureSettings, showStructureSequence } from '../helpers/structure-viewer-controls';

export type RestorableStructureView = {
  structureId: string;
  fileName: string;
  selectedResidue: string;
  selectedPosition: number;
};

export const PANE_RENDERER_STRUCTURE_CASES = [
  { fileName: '1FS0.pdb', format: 'pdb', selectedResidue: 'LYS', selectedPosition: 19 },
  { fileName: '1FS0.cif', format: 'mmcif', selectedResidue: 'ILE', selectedPosition: 20 },
  { fileName: '1FS0.bcif', format: 'binary-cif', selectedResidue: 'THR', selectedPosition: 21 },
] as const;

export async function preparePaneRendererRestoration(
  page: Page,
  structureId: string,
  selectedPosition: number
): Promise<number[]> {
  const readCameraPosition = () =>
    page.evaluate(async (activeStructureId) => {
      const bridge = window.__test;
      if (!bridge) throw new Error('Electron structure test bridge is unavailable');
      const result = await bridge.getActiveStructureCameraSnapshotForTest(activeStructureId);
      if (!result.ok) return null;
      return (result.snapshot as { position?: number[] } | null)?.position ?? null;
    }, structureId);
  const cameraBefore = await readCameraPosition();
  expect(cameraBefore).toBeTruthy();

  const canvas = page.locator('.molstar-viewer-container canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Pane renderer canvas has no drag bounds');
  const start = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.55 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(start.x + 90, start.y + 45, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await expect.poll(readCameraPosition).not.toEqual(cameraBefore);

  const settings = await openStructureSettings(page, page.getByTestId('structure-3d-panel'));
  await settings.getByTestId('structure-view-recipe-trigger').click();
  await page.getByTestId('structure-view-recipe-option-spacefill').click();
  await expect(settings.getByTestId('structure-view-recipe-trigger')).toContainText('Spacefill');
  await settings.getByRole('button', { name: 'Close advanced settings', exact: true }).click();
  const residue = page.locator(
    `[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="${selectedPosition}"]`
  );
  await expect(residue).toBeVisible();
  await expect(residue).not.toHaveAttribute('data-state', 'selected');
  await residue.click();
  await expect(residue).toHaveAttribute('data-state', 'selected');
  let persistedCameraPosition: number[] = [];
  await expect(async () => {
    const position = await readCameraPosition();
    expect(position).not.toBeNull();
    expect(position).not.toEqual(cameraBefore);
    const savedPosition = await page.evaluate(async (activeStructureId) => {
      const attrs = await window.__test!.getStructureAttrsForTest(activeStructureId);
      return attrs?.cameraSnapshot
        ? (JSON.parse(attrs.cameraSnapshot) as { position?: number[] }).position
        : null;
    }, structureId);
    expect(savedPosition).toEqual(position);
    persistedCameraPosition = position ?? [];
  }).toPass({ timeout: 15_000 });
  return persistedCameraPosition;
}

export async function assertPaneRendererRestoration(
  page: Page,
  views: RestorableStructureView[],
  firstViewCameraPosition: number[]
): Promise<void> {
  const firstView = views[0];
  if (!firstView) throw new Error('Pane restoration requires at least one structure view');

  for (const view of views) {
    await page
      .locator(`[role="tab"][data-tab-type="structure"][data-tab-label="${view.fileName}"]`)
      .click();
    await expect(page.locator('.molstar-viewer-container')).toHaveAttribute(
      'data-structure-key',
      view.structureId,
      { timeout: 60_000 }
    );
    await showStructureSequence(page.getByTestId('structure-3d-panel'));
    await expect(
      page.locator(
        `[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="${view.selectedPosition}"][data-state="selected"]`
      )
    ).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() =>
        page.evaluate(
          ({ structureId, position, residue }) => {
            const bridge = window.__test;
            if (!bridge) throw new Error('Electron structure test bridge is unavailable');
            return bridge.getActiveMolstarSelectedResiduesForTest(structureId).then((result) => ({
              ok: result.ok,
              exact: result.residues?.some(
                (item) =>
                  item.authAsymId === 'G' && item.position === position && item.compId === residue
              ),
            }));
          },
          {
            structureId: view.structureId,
            position: view.selectedPosition,
            residue: view.selectedResidue,
          }
        )
      )
      .toEqual({ ok: true, exact: true });

    if (view.structureId !== firstView.structureId) continue;
    await expect
      .poll(async () => {
        return page.evaluate(async (structureId) => {
          const bridge = window.__test;
          if (!bridge) throw new Error('Electron structure test bridge is unavailable');
          const result = await bridge.getActiveStructureCameraSnapshotForTest(structureId);
          if (!result.ok) return null;
          return (result.snapshot as { position?: number[] } | null)?.position ?? null;
        }, view.structureId);
      })
      .toEqual(firstViewCameraPosition);
    const settings = await openStructureSettings(page, page.getByTestId('structure-3d-panel'));
    await expect(settings.getByTestId('structure-view-recipe-trigger')).toContainText('Spacefill');
    await settings.getByRole('button', { name: 'Close advanced settings', exact: true }).click();
  }
}

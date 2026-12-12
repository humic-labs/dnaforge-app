import { expect, type Locator, type Page } from '@playwright/test';

export async function showStructureSequence(panel: Locator): Promise<void> {
  await expect(panel.getByTestId('structure-sequence-viewer')).toBeVisible();
}

export async function showMolecularDataControls(page: Page, panel: Locator): Promise<Locator> {
  const controls = page.getByTestId('molecular-data-controls').filter({ visible: true });
  if (!(await controls.isVisible()))
    await panel.getByRole('button', { name: 'Advanced settings', exact: true }).click();
  await expect(controls).toBeVisible();
  return controls;
}

interface ScientificDrawDiagnostic {
  loadedStructureKey: string | null;
  requestedStructureKey: string | null;
  isConnected: boolean;
  drewFrame: boolean;
  scientificContentReady: boolean;
  reason: string;
  structureCount: number;
  representationCount: number;
  canvasRepresentationCount: number;
}

export async function expectScientificMolstarDraw(
  page: Page,
  structureKey?: string
): Promise<ScientificDrawDiagnostic> {
  let observed: ScientificDrawDiagnostic[] = [];
  await expect
    .poll(
      async () => {
        observed = await page.evaluate(async (key) => {
          const bridge = (
            window as unknown as {
              __test?: {
                requestStructureDrawDiagnostics: (
                  key?: string
                ) => Promise<ScientificDrawDiagnostic[]>;
              };
            }
          ).__test;
          if (!bridge) throw new Error('The real Electron structure draw probe is unavailable.');
          return (await bridge.requestStructureDrawDiagnostics(key)).filter(
            (item) =>
              item.isConnected &&
              (key === undefined ||
                (item.loadedStructureKey === key && item.requestedStructureKey === key))
          );
        }, structureKey);
        return observed;
      },
      {
        timeout: 20_000,
        message: `Mol* must draw exactly one connected scientific scene${structureKey ? ` for ${structureKey}` : ''}`,
      }
    )
    .toEqual([
      expect.objectContaining({
        drewFrame: true,
        scientificContentReady: true,
        reason: 'molstar_did_draw_scientific_scene',
      }),
    ]);
  return observed[0];
}

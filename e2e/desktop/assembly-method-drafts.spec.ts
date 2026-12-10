import { test, expect } from './scenario-fixtures';
import { createWorkbenchScenario } from './junction-workbench/fixtures';

test.describe('assembly method drafts', () => {
  test('keeps the selector enabled and restores the Gibson draft after method comparison', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));

    const methodSelector = desktopPage.getByTestId('assembly-method-select').first();
    await expect(methodSelector).toBeEnabled();
    await expect(methodSelector).toHaveAttribute('data-value', 'gibson');
    const beforeGibson = await readActiveAssemblyDraft(desktopPage);
    expect(beforeGibson.method).toBe('gibson');
    expect(beforeGibson.assemblyState).toBe('ready');
    expect(beforeGibson.homologyRegions.length).toBeGreaterThan(0);
    expect(beforeGibson.primerSequences.length).toBeGreaterThan(0);

    await methodSelector.click();
    await desktopPage.getByTestId('assembly-method-option-goldengate').click();
    await expect(methodSelector).toHaveAttribute('data-value', 'goldengate');
    const goldenGate = await readActiveAssemblyDraft(desktopPage);
    expect(goldenGate.method).toBe('goldengate');

    await methodSelector.click();
    await desktopPage.getByTestId('assembly-method-option-gibson').click();
    await expect(methodSelector).toHaveAttribute('data-value', 'gibson');
    const restoredGibson = await readActiveAssemblyDraft(desktopPage);
    expect(restoredGibson).toEqual(beforeGibson);
  });
});

async function readActiveAssemblyDraft(desktopPage: {
  evaluate: <T>(pageFunction: () => T | Promise<T>) => Promise<T>;
}) {
  return desktopPage.evaluate(() => {
    const bridge = (
      window as unknown as {
        __test?: {
          getDesignStore?: () => {
            activeDesignId: string | null;
            designs: Record<
              string,
              {
                assemblyMethod?: string;
                assemblyState?: string;
                homologyRegions?: Array<{
                  junctionIndex: number;
                  start: number;
                  end: number;
                  encoding: { onLeft: number; onRight: number };
                }>;
                designPrimers?: Array<{
                  fragmentIndex: number;
                  forward: { sequence: string };
                  reverse: { sequence: string };
                }>;
              }
            >;
          };
        };
      }
    ).__test;
    const store = bridge?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    if (!design) throw new Error('Missing active design.');

    return {
      method: design.assemblyMethod ?? null,
      assemblyState: design.assemblyState ?? null,
      homologyRegions: (design.homologyRegions ?? []).map((region) => ({
        junctionIndex: region.junctionIndex,
        start: region.start,
        end: region.end,
        encoding: region.encoding,
      })),
      primerSequences: (design.designPrimers ?? []).flatMap((pair) => [
        pair.forward.sequence,
        pair.reverse.sequence,
      ]),
    };
  });
}

import { test, expect } from './scenario-fixtures';
import type { Page } from './base-fixtures';
import { ensureAssemblyDrawerOpen } from './helpers/assembly-drawer';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type ExpectedRealAssembly = {
  factory: string;
  label: string;
  method: 'gibson' | 'nebuilder' | 'goldengate';
  regionCount: number;
  sourceTypes: Array<'pcr' | 'rd'>;
  spacerCount: number;
  primerPairIndices: number[];
  nonEmptyPrimerPairIndices: number[];
  homologyCount: number;
  goldenGateCount: number;
  valid: boolean;
};

const REAL_ASSEMBLY_BROWSER_CASES: ExpectedRealAssembly[] = [
  {
    factory: 'realAssemblyGibsonPcrPcr',
    label: 'Real Gibson PCR/PCR',
    method: 'gibson',
    regionCount: 2,
    sourceTypes: ['pcr', 'pcr'],
    spacerCount: 0,
    primerPairIndices: [0, 1],
    nonEmptyPrimerPairIndices: [0, 1],
    homologyCount: 2,
    goldenGateCount: 0,
    valid: true,
  },
  {
    factory: 'realAssemblyGibsonPcrPcrSpacer',
    label: 'Real Gibson PCR/PCR + spacer',
    method: 'gibson',
    regionCount: 2,
    sourceTypes: ['pcr', 'pcr'],
    spacerCount: 1,
    primerPairIndices: [0, 1],
    nonEmptyPrimerPairIndices: [0, 1],
    homologyCount: 2,
    goldenGateCount: 0,
    valid: true,
  },
  {
    factory: 'realAssemblyGibsonPcrRdPcr',
    label: 'Real Gibson PCR/RD/PCR',
    method: 'gibson',
    regionCount: 3,
    sourceTypes: ['pcr', 'rd', 'pcr'],
    spacerCount: 0,
    primerPairIndices: [0, 2],
    nonEmptyPrimerPairIndices: [0, 2],
    homologyCount: 3,
    goldenGateCount: 0,
    valid: true,
  },
  {
    factory: 'realAssemblyGibsonPcrRdPcrTwoSpacers',
    label: 'Real Gibson PCR/RD/PCR + two spacers',
    method: 'gibson',
    regionCount: 3,
    sourceTypes: ['pcr', 'rd', 'pcr'],
    spacerCount: 2,
    primerPairIndices: [0, 2],
    nonEmptyPrimerPairIndices: [0, 2],
    homologyCount: 3,
    goldenGateCount: 0,
    valid: true,
  },
  {
    factory: 'realAssemblyNebuilderRdSpacer',
    label: 'Real NEBuilder RD + spacer',
    method: 'nebuilder',
    regionCount: 2,
    sourceTypes: ['rd', 'pcr'],
    spacerCount: 1,
    primerPairIndices: [1],
    nonEmptyPrimerPairIndices: [1],
    homologyCount: 2,
    goldenGateCount: 0,
    valid: true,
  },
  {
    factory: 'realAssemblyGoldenGatePcrPcr',
    label: 'Real Golden Gate PCR/PCR',
    method: 'goldengate',
    regionCount: 2,
    sourceTypes: ['pcr', 'pcr'],
    spacerCount: 0,
    primerPairIndices: [0, 1],
    nonEmptyPrimerPairIndices: [0, 1],
    homologyCount: 0,
    goldenGateCount: 2,
    valid: true,
  },
  {
    factory: 'realAssemblyGoldenGatePcrPcrSpacer',
    label: 'Real Golden Gate PCR/PCR + spacer',
    method: 'goldengate',
    regionCount: 2,
    sourceTypes: ['pcr', 'pcr'],
    spacerCount: 1,
    primerPairIndices: [0, 1],
    nonEmptyPrimerPairIndices: [0, 1],
    homologyCount: 0,
    goldenGateCount: 2,
    valid: true,
  },
  {
    factory: 'realAssemblyGoldenGatePcrRdPcr',
    label: 'Real Golden Gate PCR/RD/PCR fixed-overhang warning',
    method: 'goldengate',
    regionCount: 3,
    sourceTypes: ['pcr', 'rd', 'pcr'],
    spacerCount: 0,
    primerPairIndices: [],
    nonEmptyPrimerPairIndices: [],
    homologyCount: 0,
    goldenGateCount: 0,
    valid: false,
  },
  {
    factory: 'realAssemblyGoldenGateInternalSite',
    label: 'Real Golden Gate internal-site warning',
    method: 'goldengate',
    regionCount: 1,
    sourceTypes: ['pcr'],
    spacerCount: 0,
    primerPairIndices: [],
    nonEmptyPrimerPairIndices: [],
    homologyCount: 0,
    goldenGateCount: 0,
    valid: false,
  },
];

test.describe('real assembly pipeline dev scenarios', () => {
  for (const expected of REAL_ASSEMBLY_BROWSER_CASES) {
    test(`${expected.factory} hydrates real assembly state and drawer rows`, async ({
      desktopPage,
    }) => {
      await applyRealAssemblyScenario(desktopPage, expected.factory);
      await ensureAssemblyDrawerOpen(desktopPage);

      const snapshot = await readActiveAssemblySnapshot(desktopPage);
      expect(snapshot.name).toBe(expected.label);
      expect(snapshot.method).toBe(expected.method);
      expect(snapshot.sourceTypes).toEqual(expected.sourceTypes);
      expect(snapshot.spacerCount).toBe(expected.spacerCount);
      expect(snapshot.primerPairIndices).toEqual(expected.primerPairIndices);
      expect(snapshot.nonEmptyPrimerPairIndices).toEqual(expected.nonEmptyPrimerPairIndices);
      expect(snapshot.homologyCount).toBe(expected.homologyCount);
      expect(snapshot.goldenGateCount).toBe(expected.goldenGateCount);
      expect(snapshot.assemblyState).toBe(expected.valid ? 'ready' : 'drafting');
      expect(snapshot.status).toBe(expected.valid ? 'computed' : 'draft');

      const drawer = desktopPage.getByTestId('design-drawer');
      await expect(drawer.getByTestId('assembly-part-card')).toHaveCount(expected.regionCount);
      await expect(drawer.locator('[data-testid^="assembly-spacer-segment-"]')).toHaveCount(
        expected.spacerCount
      );
    });
  }

  test('@evidence integrates the CIDAR schema into the assembly drawer', async ({
    desktopPage,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyDevScenarioPreset === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios?.applyDevScenarioPreset?.('cidar-moclo-red-fluorescent-tu');
    });

    await ensureAssemblyDrawerOpen(desktopPage);
    const drawer = desktopPage.getByTestId('design-drawer');
    await expect(desktopPage.getByTestId('moclo-assembly-workspace')).toHaveCount(0);
    await expect(drawer.getByRole('combobox', { name: 'Assembly schema' })).toBeVisible();
    await expect(
      desktopPage.getByTestId('sequence-minimap').locator('canvas').first()
    ).toBeVisible();
    const parts = drawer.getByTestId('assembly-part-card');
    await expect(parts).toHaveCount(5);
    expect(
      await drawer
        .getByTestId('moclo-drawer-schema-junction')
        .evaluateAll((junctions) => junctions.map((junction) => junction.children[0]?.textContent))
    ).toEqual(['TACT', 'AATG', 'AGGT', 'GCTT', 'GGAG']);
    await expect(drawer.locator('[data-testid^="assembly-part-drag-handle-"]')).toHaveCount(0);
  });

  test('@evidence selects a YTK schema without creating factory-run state', async ({
    desktopPage,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyDevScenarioPreset === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios?.applyDevScenarioPreset?.('ytk-moclo-factory-expression-cassette');
    });

    await ensureAssemblyDrawerOpen(desktopPage);
    const drawer = desktopPage.getByTestId('design-drawer');
    await expect(desktopPage.getByTestId('moclo-assembly-workspace')).toHaveCount(0);
    const schema = drawer.getByRole('combobox', { name: 'Assembly schema' });
    await expect(schema).toHaveValue('ytk:ytk-multigene-device:expression-cassette');
    await expect(
      schema.getByRole('option', { name: 'Expression cassette — Yeast Toolkit (YTK)' })
    ).toHaveCount(1);
    await expect(drawer.locator('[data-testid^="moclo-drawer-part-picker-"]')).toHaveCount(4);
    await expect(drawer.getByTestId('moclo-drawer-schema-junction')).toHaveCount(4);
    await expect(drawer.locator('[data-testid^="assembly-part-drag-handle-"]')).toHaveCount(0);
    expect(
      await drawer
        .getByTestId('moclo-drawer-schema-junction')
        .evaluateAll((junctions) => junctions.map((junction) => junction.children[0]?.textContent))
    ).toEqual(['TATG', 'ATCC', 'GCTG', 'AACG']);
  });
});

async function applyRealAssemblyScenario(page: Page, factoryName: string): Promise<void> {
  await page.waitForFunction(
    (name) => {
      const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
      return (
        typeof scenarios?.applyScenarioDev === 'function' && typeof scenarios?.[name] === 'function'
      );
    },
    factoryName,
    { timeout: 10000 }
  );
  await page.evaluate((name) => {
    const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
    const scenario = scenarios[name]();
    scenarios.applyScenarioDev(scenario);
  }, factoryName);
  await page.waitForFunction(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    return !!store?.activeDesignId && !!store.designs?.[store.activeDesignId];
  });
}

async function readActiveAssemblySnapshot(page: Page) {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    if (!store?.activeDesignId) throw new Error('Missing active design id.');
    const design = store.designs[store.activeDesignId];
    if (!design) throw new Error(`Missing active design ${store.activeDesignId}`);
    const primerPairs = design.designPrimers ?? [];
    return {
      name: design.name,
      method: design.assemblyMethod,
      sourceTypes: design.regions.map((region: any) => region.sourceType ?? 'pcr'),
      spacerCount: (design.spacers ?? []).filter((spacer: any) => spacer.sequence.length > 0)
        .length,
      primerPairIndices: primerPairs.map((pair: any) => pair.fragmentIndex),
      nonEmptyPrimerPairIndices: primerPairs
        .filter(
          (pair: any) =>
            (pair.forward?.sequence ?? '').length > 0 || (pair.reverse?.sequence ?? '').length > 0
        )
        .map((pair: any) => pair.fragmentIndex),
      homologyCount: (design.homologyRegions ?? []).length,
      goldenGateCount: (design.goldenGateJunctions ?? []).length,
      assemblyState: design.assemblyState,
      status: design.status,
    };
  });
}

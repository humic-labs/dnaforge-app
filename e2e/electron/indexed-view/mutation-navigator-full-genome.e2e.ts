// @electron-lane manual: needs the local HG002 BAM and GIAB VCF under DNAFORGE_E2E_GENOME_ASSETS and WAYPOINT_FULLGENOME_PILEUP_E2E=1
import { expect, test, type Page } from '@playwright/test';
import { statSync } from 'node:fs';

import { closeIndexedApp, launchIndexedApp, waitForViewerAlive, type IndexedApp } from './harness';
import {
  GENOME_ASSETS_ROOT,
  GENOME_ASSETS_SKIP_REASON,
  HG002_80X_BAI,
  HG002_80X_BAM,
  HG002_GRCH38_VCF,
  HG002_GRCH38_VCF_TBI,
  requireFixturesFor,
  requireHg002VariantFixtures,
} from './fixture-preconditions';

const ENABLED = process.env.WAYPOINT_FULLGENOME_PILEUP_E2E === '1';
const PRESET = 'assembly-grch38-local-hg002-80x';
const TRACK = 'pileup-genomewide-grch38';
const CALLED_POSITION_1_BASED = 611_317;
const CALLED_POSITION_0_BASED = CALLED_POSITION_1_BASED - 1;
const EXPECTED_VIEWPORT = [611_256, 611_376] as const;
const CODING_POSITION_1_BASED = 924_533;
const CODING_ROW_LABEL = 'chr1:924,533 A → G';
const CODING_POSITION_0_BASED = CODING_POSITION_1_BASED - 1;
const EXPECTED_CODING_VIEWPORT = [924_472, 924_592] as const;

async function applyFullSourcePreset(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: unknown };
        }
      ).__scenarios?.applyDevScenarioPreset === 'function'
  );
  const result = await page.evaluate(async (preset) => {
    const apply = (
      window as unknown as {
        __scenarios?: { applyDevScenarioPreset?: (id: string) => Promise<void> };
      }
    ).__scenarios?.applyDevScenarioPreset;
    if (!apply) return { ok: false, error: 'scenario bridge unavailable' };
    try {
      await apply(preset);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }, PRESET);
  expect(result, `applyDevScenarioPreset(${PRESET})`).toEqual({ ok: true });
}

async function installVariantDialogResult(indexedApp: IndexedApp): Promise<void> {
  await indexedApp.app.evaluate(({ dialog }, selectedPath) => {
    const scope = globalThis as typeof globalThis & {
      __mutationOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
      __mutationDialogCalls?: Array<{ title: string | null; properties: string[] }>;
    };
    scope.__mutationOriginalShowOpenDialog ??= dialog.showOpenDialog.bind(dialog);
    scope.__mutationDialogCalls = [];
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.OpenDialogOptions;
      scope.__mutationDialogCalls?.push({
        title: options.title ?? null,
        properties: [...(options.properties ?? [])],
      });
      return { canceled: false, filePaths: [selectedPath] };
    }) as typeof dialog.showOpenDialog;
  }, HG002_GRCH38_VCF);
}

async function readMutationState(page: Page): Promise<{
  chromosomeCount: number;
  variantSourcePath: string | null;
  queryPath: string | null;
  indexPath: string | null;
  matchedReferences: string[];
  bamPath: string | null;
  bamIndexPath: string | null;
  highlightRange: [number, number] | null;
  viewportRange: [number, number] | null;
  differenceMarks: number;
  pairedReadColor: number | null;
  forwardReadColor: number | null;
  reverseReadColor: number | null;
  readGlyphContract: string | null;
  readGlyphRasterSize: number | null;
  guidePositions: number[];
}> {
  return page.evaluate((trackId) => {
    const target = window as unknown as {
      __canvasStore?: {
        getState?: () => {
          panels?: Record<
            string,
            {
              tabs?: Array<{
                entityId?: string;
                indexedGenome?: {
                  assembly?: { assemblyId?: string; chromosomes?: unknown[] };
                  variantSource?: {
                    sourcePath?: string;
                    queryPath?: string;
                    indexPath?: string;
                    matchedReferences?: string[];
                  };
                };
              }>;
            }
          >;
        };
      };
      __laneContractStore?: {
        getState?: () => {
          activeDatasets?: Array<{
            trackId?: string;
            source?: { bamPath?: string; indexPath?: string };
          }>;
        };
      };
      __webglStateSnapshot?: () => {
        instances?: Array<{
          visible?: boolean;
          app?: { alive?: boolean };
          frameCount?: number;
          state?: {
            highlightRange?: [number, number] | null;
            viewportRange?: [number, number] | null;
          };
        }>;
      };
      __webglRenderer?: {
        getTrackDiagnostics?: (id: string) => {
          readDifferenceMarkCount?: number;
          pairedReadColor?: number;
          forwardReadColor?: number;
          reverseReadColor?: number;
          readGlyphContract?: string;
          readGlyphRasterSize?: number;
        } | null;
        getPileupGlobalGuideDiagnostics?: () => { positions?: number[] } | null;
      };
    };
    const tabs = Object.values(target.__canvasStore?.getState?.().panels ?? {}).flatMap(
      (panel) => panel.tabs ?? []
    );
    const tab = tabs.find(
      (candidate) => candidate.indexedGenome?.assembly?.assemblyId === 'grch38'
    );
    const dataset = target.__laneContractStore
      ?.getState?.()
      .activeDatasets?.find((candidate) => candidate.trackId === trackId);
    const renderer = [...(target.__webglStateSnapshot?.().instances ?? [])]
      .filter((instance) => instance.app?.alive === true && instance.visible === true)
      .sort((left, right) => (right.frameCount ?? 0) - (left.frameCount ?? 0))[0];
    const pileupDiagnostics = target.__webglRenderer?.getTrackDiagnostics?.(trackId);
    return {
      chromosomeCount: tab?.indexedGenome?.assembly?.chromosomes?.length ?? 0,
      variantSourcePath: tab?.indexedGenome?.variantSource?.sourcePath ?? null,
      queryPath: tab?.indexedGenome?.variantSource?.queryPath ?? null,
      indexPath: tab?.indexedGenome?.variantSource?.indexPath ?? null,
      matchedReferences: tab?.indexedGenome?.variantSource?.matchedReferences ?? [],
      bamPath: dataset?.source?.bamPath ?? null,
      bamIndexPath: dataset?.source?.indexPath ?? null,
      highlightRange: renderer?.state?.highlightRange ?? null,
      viewportRange: renderer?.state?.viewportRange ?? null,
      differenceMarks: pileupDiagnostics?.readDifferenceMarkCount ?? 0,
      pairedReadColor: pileupDiagnostics?.pairedReadColor ?? null,
      forwardReadColor: pileupDiagnostics?.forwardReadColor ?? null,
      reverseReadColor: pileupDiagnostics?.reverseReadColor ?? null,
      readGlyphContract: pileupDiagnostics?.readGlyphContract ?? null,
      readGlyphRasterSize: pileupDiagnostics?.readGlyphRasterSize ?? null,
      guidePositions: target.__webglRenderer?.getPileupGlobalGuideDiagnostics?.()?.positions ?? [],
    };
  }, TRACK);
}

test.describe('full-genome mutation navigator', () => {
  test.skip(
    true,
    'E2E-2824 intentionally removed the VCF-specific toolbar entry pending a dedicated navigator home.'
  );
  test.skip(!ENABLED, 'opt-in: WAYPOINT_FULLGENOME_PILEUP_E2E=1');
  test.skip(!GENOME_ASSETS_ROOT, GENOME_ASSETS_SKIP_REASON);
  test.setTimeout(600_000);

  let indexedApp: IndexedApp | null = null;
  test.afterEach(async () => {
    await closeIndexedApp(indexedApp);
    indexedApp = null;
  });

  test('opens real HG002 calls and navigates the complete BAM-backed assembly', async () => {
    expect(requireFixturesFor(PRESET).map((fixture) => fixture.path)).toEqual(
      expect.arrayContaining([HG002_80X_BAM, HG002_80X_BAI])
    );
    expect(requireHg002VariantFixtures().map((fixture) => fixture.path)).toEqual([
      HG002_GRCH38_VCF,
      HG002_GRCH38_VCF_TBI,
    ]);
    expect(statSync(HG002_80X_BAM).size).toBeGreaterThan(100_000_000_000);
    expect(statSync(HG002_GRCH38_VCF).size).toBeGreaterThan(100_000_000);

    indexedApp = await launchIndexedApp('e2e1795-full-genome-mutation-navigator', {
      sidecarMode: 'isolated',
    });
    await installVariantDialogResult(indexedApp);
    const { page } = indexedApp;
    const variantResponses: Array<{ path: string; status: number }> = [];
    const coveragePrepareRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname === '/tiles/variants/prepare' || url.pathname === '/tiles/variants/page') {
        variantResponses.push({ path: url.pathname, status: response.status() });
      }
    });
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/tiles/coverage/precompute') {
        coveragePrepareRequests.push(request.url());
      }
    });
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await applyFullSourcePreset(page);
    expect(await waitForViewerAlive(page, 180_000)).toBe(true);
    await page.evaluate(() => {
      (window as unknown as { __e2e119ExposePileupRows?: boolean }).__e2e119ExposePileupRows = true;
    });
    await expect
      .poll(() => readMutationState(page), { timeout: 180_000 })
      .toMatchObject({
        chromosomeCount: 24,
        bamPath: HG002_80X_BAM,
        bamIndexPath: HG002_80X_BAI,
      });

    const coveragePreparationCountBeforeMutationOpen = coveragePrepareRequests.length;
    await page.getByTestId('open-mutation-navigator').click();

    const drawer = page.getByTestId('mutation-navigator');
    await expect(drawer).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => (await drawer.boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(450);
    await expect(drawer).toContainText('HG002_GRCh38_1_22_v4.2.1_benchmark.vcf.gz');
    await expect(drawer.getByText('chr1:611,317')).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'chr1:611,317 A → G' })).toContainText(
      'HG002 1/1'
    );
    expect(variantResponses).toEqual(
      expect.arrayContaining([
        { path: '/tiles/variants/prepare', status: 200 },
        { path: '/tiles/variants/page', status: 200 },
      ])
    );

    const rowsBeforePaging = await drawer.getByRole('listitem').count();
    expect(rowsBeforePaging).toBe(100);
    await drawer.getByRole('button', { name: 'Load more mutations' }).click();
    await expect.poll(() => drawer.getByRole('listitem').count()).toBe(200);
    await expect(drawer.getByText('chr1:611,317')).toBeVisible();
    const codingRow = drawer.getByRole('button', { name: CODING_ROW_LABEL });
    await expect(codingRow).toBeVisible();

    await drawer.getByRole('button', { name: 'chr1:611,317 A → G' }).click();
    await expect
      .poll(() => readMutationState(page), { timeout: 45_000 })
      .toMatchObject({
        chromosomeCount: 24,
        variantSourcePath: HG002_GRCH38_VCF,
        queryPath: HG002_GRCH38_VCF,
        indexPath: HG002_GRCH38_VCF_TBI,
        matchedReferences: expect.arrayContaining(['chr1', 'chr22', 'chrX', 'chrY']),
        bamPath: HG002_80X_BAM,
        bamIndexPath: HG002_80X_BAI,
        highlightRange: [CALLED_POSITION_0_BASED, CALLED_POSITION_0_BASED],
        viewportRange: [...EXPECTED_VIEWPORT],
      });
    await expect
      .poll(
        async () => {
          const state = await readMutationState(page);
          return {
            differenceMarks: state.differenceMarks,
            pairedReadColor: state.pairedReadColor,
            forwardReadColor: state.forwardReadColor,
            reverseReadColor: state.reverseReadColor,
            readGlyphContract: state.readGlyphContract,
            readGlyphRasterSize: state.readGlyphRasterSize,
            calledGuideVisible: state.guidePositions.includes(CALLED_POSITION_0_BASED),
          };
        },
        { timeout: 45_000 }
      )
      .toMatchObject({
        differenceMarks: expect.any(Number),
        pairedReadColor: expect.any(Number),
        readGlyphContract: 'reference-sequence-text-v1',
        readGlyphRasterSize: 16,
        calledGuideVisible: true,
      });
    const calledState = await readMutationState(page);
    expect(calledState.differenceMarks).toBeGreaterThan(0);
    expect(calledState.forwardReadColor).toBe(calledState.pairedReadColor);
    expect(calledState.reverseReadColor).toBe(calledState.pairedReadColor);

    await codingRow.click();
    await expect(codingRow.getByText('CDS substitution')).toBeVisible({ timeout: 45_000 });
    await expect(codingRow.getByText('Affected annotations')).toBeVisible();
    await expect(codingRow.getByText('SAMD11', { exact: true }).first()).toBeVisible();
    await expect(codingRow.getByText('gene', { exact: true }).first()).toBeVisible();
    await expect(codingRow.getByText('mRNA', { exact: true }).first()).toBeVisible();
    await expect(codingRow.getByText('exon', { exact: true }).first()).toBeVisible();
    await expect(codingRow.getByText('CDS', { exact: true }).first()).toBeVisible();
    await expect(codingRow.getByText('NM_001385640.1', { exact: true }).first()).toBeVisible();
    await expect(codingRow.getByText('NP_001372569.1', { exact: true }).first()).toBeVisible();
    await expect
      .poll(() => readMutationState(page), { timeout: 45_000 })
      .toMatchObject({
        chromosomeCount: 24,
        variantSourcePath: HG002_GRCH38_VCF,
        queryPath: HG002_GRCH38_VCF,
        indexPath: HG002_GRCH38_VCF_TBI,
        bamPath: HG002_80X_BAM,
        bamIndexPath: HG002_80X_BAI,
        highlightRange: [CODING_POSITION_0_BASED, CODING_POSITION_0_BASED],
        viewportRange: [...EXPECTED_CODING_VIEWPORT],
      });

    await page.getByRole('button', { name: 'Close mutations' }).click();
    await page.getByTestId('open-mutation-navigator').click();
    await expect(drawer.getByRole('button', { name: CODING_ROW_LABEL })).toContainText(
      'CDS substitution'
    );
    expect(coveragePrepareRequests).toHaveLength(coveragePreparationCountBeforeMutationOpen);
    expect(pageErrors).toEqual([]);

    await page.reload();
    expect(await waitForViewerAlive(page, 180_000)).toBe(true);
    await expect
      .poll(() => readMutationState(page), { timeout: 180_000 })
      .toMatchObject({
        chromosomeCount: 24,
        variantSourcePath: HG002_GRCH38_VCF,
        bamPath: HG002_80X_BAM,
        bamIndexPath: HG002_80X_BAI,
      });
    await expect(page.getByTestId('open-mutation-navigator')).toBeVisible();
  });
});

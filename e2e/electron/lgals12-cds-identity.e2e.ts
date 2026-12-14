// @electron-lane manual: needs the complete lossless GRCh38 annotation source family under DNAFORGE_E2E_GENOME_ASSETS

import { expect, test } from './electron-fixtures';
import { requireGrch38AnnotationFixtures } from './indexed-view/fixture-preconditions';
import { frameSpanAroundCenter } from './indexed-view/harness';

const GRCH38_LENGTH_BP = 3_088_269_832;
const GRCH38_CHROMOSOME_COUNT = 24;

const LGALS12_SOURCE_CHILD_COUNTS: ReadonlyMap<string, { cds: number; exons: number }> = new Map([
  ['NM_001142535.2', { cds: 9, exons: 9 }],
  ['NM_001142536.2', { cds: 8, exons: 8 }],
  ['NM_001142537.2', { cds: 8, exons: 8 }],
  ['NM_001142538.2', { cds: 7, exons: 7 }],
  ['NM_033101.4', { cds: 9, exons: 9 }],
  ['XM_017018458.2', { cds: 9, exons: 9 }],
  ['XM_047427779.1', { cds: 8, exons: 8 }],
]);

const NM_033101_4_SOURCE_CDS_KEYS = [
  '63506459-63506527',
  '63508553-63508641',
  '63508778-63508991',
  '63509778-63509897',
  '63510463-63510501',
  '63511079-63511105',
  '63511752-63511840',
  '63515563-63515713',
  '63516247-63516393',
];

const LGALS12_LOCUS_VIEWPORT = { start: 63_504_000, end: 63_518_000 };

let grch38FixtureFailure: string | null = null;
try {
  requireGrch38AnnotationFixtures();
} catch (error) {
  grch38FixtureFailure = error instanceof Error ? error.message : String(error);
}

test.skip(
  grch38FixtureFailure !== null,
  `requires the complete lossless GRCh38 annotation source family: ${grch38FixtureFailure ?? ''}`
);

test('complete GRCh38 preserves LGALS12 CDS identity and annotation controls', async ({ page }) => {
  test.setTimeout(240_000);

  const references = await page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        __test?: {
          getAssemblyOverviewChroms?: (
            id: string
          ) => Promise<Array<{ chrom: string; length: number }> | null>;
        };
      }
    ).__test;
    return (await bridge?.getAssemblyOverviewChroms?.('grch38')) ?? null;
  });
  expect(references, 'complete GRCh38 chromosome identities are unavailable').not.toBeNull();
  expect(references).toHaveLength(GRCH38_CHROMOSOME_COUNT);
  expect(references?.reduce((sum, reference) => sum + reference.length, 0)).toBe(GRCH38_LENGTH_BP);
  const chr11Index = references?.findIndex((reference) => reference.chrom === 'chr11') ?? -1;
  expect(chr11Index, 'complete GRCh38 assembly is missing chr11').toBeGreaterThanOrEqual(0);
  const chr11GlobalOffsetBp =
    references?.slice(0, chr11Index).reduce((sum, reference) => sum + reference.length, 0) ?? 0;

  const opened = await page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        __test?: {
          openReferenceAssembly?: (id: string) => Promise<{ ok?: boolean; reason?: string }>;
        };
      }
    ).__test;
    return (await bridge?.openReferenceAssembly?.('grch38')) ?? null;
  });
  expect(opened, `openReferenceAssembly(grch38) failed: ${JSON.stringify(opened)}`).toMatchObject({
    ok: true,
  });

  await expect(page.locator('[data-testid="indexed-genome-tab"]')).toBeVisible({
    timeout: 120_000,
  });
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const r = (
            window as unknown as {
              __webglRenderer?: { genome?: { length?: number; features?: unknown[] } };
            }
          ).__webglRenderer;
          return {
            length: r?.genome?.length ?? 0,
            features: r?.genome?.features?.length ?? 0,
          };
        }),
      { timeout: 180_000, intervals: [500, 1_000, 2_000] }
    )
    .toMatchObject({ length: GRCH38_LENGTH_BP });

  await page.evaluate(
    ({ start, end }) => {
      const w = window as unknown as {
        __test?: {
          workspaceViewer?: { setViewport?: (range: { start: number; end: number }) => void };
        };
      };
      w.__test?.workspaceViewer?.setViewport?.({ start, end });
    },
    {
      start: chr11GlobalOffsetBp + LGALS12_LOCUS_VIEWPORT.start,
      end: chr11GlobalOffsetBp + LGALS12_LOCUS_VIEWPORT.end,
    }
  );

  await expect
    .poll(
      () =>
        page.evaluate((expectedTranscriptCount) => {
          const runtime = window as unknown as {
            __indexedGenomeFindFeatureStructures?: (
              query: string,
              max?: number
            ) => Array<{ type?: string }>;
            __indexedGenomeViewerDebug?: {
              renderedFeatureCount?: number;
              annotationViewportTile?: unknown;
              rendererFeatureLaneSamples?: Array<{ label?: string; type?: string }>;
            };
            __assemblyDetailDebug?: {
              detailStats?: Record<string, unknown>;
              detailCounts?: Record<string, number>;
            };
          };
          const features = runtime.__indexedGenomeFindFeatureStructures?.('LGALS12', 20) ?? [];
          const diagnostics = {
            matchedTranscripts: features.filter(
              (feature) => feature.type === 'mRNA' || feature.type === 'transcript'
            ).length,
            matchedStructures: features.length,
            hookReady: typeof runtime.__indexedGenomeFindFeatureStructures === 'function',
            renderedFeatureCount: runtime.__indexedGenomeViewerDebug?.renderedFeatureCount ?? null,
            annotationViewportTile:
              runtime.__indexedGenomeViewerDebug?.annotationViewportTile ?? null,
            laneSamples:
              runtime.__indexedGenomeViewerDebug?.rendererFeatureLaneSamples?.slice(0, 6) ?? [],
            chr11DetailStats: runtime.__assemblyDetailDebug?.detailStats?.chr11 ?? null,
            chr11DetailCount: runtime.__assemblyDetailDebug?.detailCounts?.chr11 ?? null,
          };
          return diagnostics.matchedTranscripts === expectedTranscriptCount
            ? 'ready'
            : JSON.stringify(diagnostics);
        }, LGALS12_SOURCE_CHILD_COUNTS.size),
      { timeout: 30_000, intervals: [100, 250, 500] }
    )
    .toBe('ready');

  await openAnnotationTypePicker(page);
  await expect
    .poll(
      async () => {
        const parity = await readAnnotationTypeParity(page);
        return parity.availableTypes.length > 0 &&
          JSON.stringify(parity.availableTypes) === JSON.stringify(parity.pickerTypes)
          ? 'equal'
          : JSON.stringify(parity);
      },
      { timeout: 10_000 }
    )
    .toBe('equal');
  const { availableTypes } = await readAnnotationTypeParity(page);
  expect(availableTypes).toContain('mRNA');

  const mrnaButton = page.getByTestId('annotation-type-mRNA');
  const mrnaWasVisible = (await mrnaButton.getAttribute('aria-pressed')) === 'true';
  await mrnaButton.click();
  await expect(mrnaButton).toHaveAttribute('aria-pressed', String(!mrnaWasVisible));
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Array.from(
            (
              window as unknown as {
                __indexedGenomeViewerDebug?: { visibleTypes?: string[] };
              }
            ).__indexedGenomeViewerDebug?.visibleTypes ?? []
          ).includes('mRNA')
        ),
      { timeout: 10_000 }
    )
    .toBe(!mrnaWasVisible);
  await mrnaButton.click();
  await expect(mrnaButton).toHaveAttribute('aria-pressed', String(mrnaWasVisible));
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Array.from(
            (
              window as unknown as {
                __indexedGenomeViewerDebug?: { visibleTypes?: string[] };
              }
            ).__indexedGenomeViewerDebug?.visibleTypes ?? []
          ).includes('mRNA')
        ),
      { timeout: 10_000 }
    )
    .toBe(mrnaWasVisible);
  await closeAnnotationTypePicker(page);

  const lgals12Features = await page.evaluate(() => {
    const w = window as unknown as {
      __indexedGenomeFindFeatureStructures?: (
        query: string,
        max?: number
      ) => ReadonlyArray<{
        type: string;
        start: number;
        end: number;
        lane: number;
        displayName: string;
        transcriptId: string | null;
        cds: ReadonlyArray<{ start: number; end: number }>;
        exons: ReadonlyArray<{ start: number; end: number }>;
      }>;
    };
    const all = w.__indexedGenomeFindFeatureStructures?.('LGALS12', 20) ?? [];
    const out: Array<{
      type: string;
      start: number;
      end: number;
      lane: number;
      displayName?: string;
      transcriptId?: string;
      embeddedCds: Array<{ start: number; end: number }>;
      embeddedExons: Array<{ start: number; end: number }>;
    }> = [];
    for (const f of all) {
      out.push({
        type: f.type,
        start: f.start,
        end: f.end,
        lane: f.lane,
        displayName: f.displayName,
        transcriptId: f.transcriptId,
        embeddedCds: Array.isArray(f.cds) ? f.cds.map((c) => ({ start: c.start, end: c.end })) : [],
        embeddedExons: Array.isArray(f.exons)
          ? f.exons.map((e) => ({ start: e.start, end: e.end }))
          : [],
      });
    }
    return out;
  });

  const mrnaFeatures = lgals12Features.filter((f) => f.type === 'mRNA' || f.type === 'transcript');
  const actualSourceTranscriptIds = mrnaFeatures.map((feature) => feature.displayName).sort();
  expect(
    actualSourceTranscriptIds,
    `complete-GRCh38 LGALS12 transcript identities diverged: ${JSON.stringify(mrnaFeatures)}`
  ).toEqual([...LGALS12_SOURCE_CHILD_COUNTS.keys()].sort());

  const standaloneCds = lgals12Features.filter((f) => f.type === 'CDS');
  expect(
    standaloneCds.length,
    `expected no LGALS12 standalone CDS rows in indexed-mode (CDS live embedded in mRNA), got ${standaloneCds.length}`
  ).toBe(0);

  for (const feature of mrnaFeatures) {
    const sourceTranscriptId = feature.displayName;
    const expected = LGALS12_SOURCE_CHILD_COUNTS.get(sourceTranscriptId);
    expect(expected, `unexpected LGALS12 transcript ${sourceTranscriptId}`).toBeDefined();
    expect(
      feature.embeddedCds,
      `${sourceTranscriptId} CDS count diverged from its Parent-linked GFF3 source`
    ).toHaveLength(expected?.cds ?? -1);
    expect(
      feature.embeddedExons,
      `${sourceTranscriptId} exon count diverged from its Parent-linked GFF3 source`
    ).toHaveLength(expected?.exons ?? -1);
  }

  const canonical = mrnaFeatures.find((feature) => feature.displayName === 'NM_033101.4');
  expect(canonical, 'canonical LGALS12 transcript NM_033101.4 is missing').toBeDefined();
  const canonicalLocalCdsKeys = (canonical?.embeddedCds ?? [])
    .map(({ start, end }) => `${start - chr11GlobalOffsetBp}-${end - chr11GlobalOffsetBp}`)
    .sort();
  expect(
    canonicalLocalCdsKeys,
    `NM_033101.4 absorbed a sibling CDS or lost one of its own: ${JSON.stringify(canonical)}`
  ).toEqual([...NM_033101_4_SOURCE_CDS_KEYS].sort());

  await assertIsoformPresentationRoundTrip(page, 'fine-detail');

  const overviewZoom = await frameSpanAroundCenter(page, 1_000_000);
  expect(
    overviewZoom.reached,
    `overview LOD was not reached: ${JSON.stringify(overviewZoom)}`
  ).toBe(true);
  expect(overviewZoom.visBp ?? 0).toBeGreaterThan(512_000);
  await assertIsoformPresentationRoundTrip(page, 'overview');
});

interface AnnotationPresentationState {
  readonly mode: 'canonical' | 'expanded' | null;
  readonly viewSpanBp: number | null;
  readonly visibleTranscriptCount: number;
  readonly ownerVerdict: string | null;
}

async function readAnnotationPresentationState(
  page: import('@playwright/test').Page
): Promise<AnnotationPresentationState> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglPrepackedAnnotationSceneOwnerSnapshot?: () => {
        verdict?: string;
        instanceId?: string;
        instanceCreatedAt?: number;
        owner?: {
          runtimePolicy?: { isoformMode?: 'canonical' | 'expanded' };
        };
      };
      __webglStateSnapshot?: () => {
        instances?: Array<{
          instanceId?: string;
          createdAt?: number;
          visible?: boolean;
          genome?: { length?: number };
          state?: { viewportRange?: number[]; zoom?: number };
          renderer?: {
            rendererDebug?: {
              annotationOverlay?: {
                retainedLinearTranscriptVisibleFeatureCount?: number;
                prepackedAnnotationSceneVisibleInstanceCount?: number;
              };
            };
          };
        }>;
      };
    };
    const registry = runtime.__webglPrepackedAnnotationSceneOwnerSnapshot?.() ?? null;
    const instances = runtime.__webglStateSnapshot?.()?.instances ?? [];
    const instance =
      registry?.verdict === 'exactly-one'
        ? instances.find(
            (candidate) =>
              candidate.instanceId === registry.instanceId &&
              candidate.createdAt === registry.instanceCreatedAt
          )
        : instances.find((candidate) => candidate.visible === true);
    const overlay = instance?.renderer?.rendererDebug?.annotationOverlay;
    const prepackedCount = overlay?.prepackedAnnotationSceneVisibleInstanceCount ?? 0;
    const retainedCount = overlay?.retainedLinearTranscriptVisibleFeatureCount ?? 0;
    const viewportRange = instance?.state?.viewportRange;
    const genomeLength = instance?.genome?.length;
    const zoom = instance?.state?.zoom;
    return {
      mode: registry?.owner?.runtimePolicy?.isoformMode ?? null,
      viewSpanBp:
        typeof genomeLength === 'number' && typeof zoom === 'number' && zoom > 0
          ? genomeLength / zoom
          : Array.isArray(viewportRange) && viewportRange.length === 2
            ? Number(viewportRange[1]) - Number(viewportRange[0])
            : null,
      visibleTranscriptCount: prepackedCount > 0 ? prepackedCount : retainedCount,
      ownerVerdict: registry?.verdict ?? null,
    };
  });
}

async function assertIsoformPresentationRoundTrip(
  page: import('@playwright/test').Page,
  lod: string
): Promise<void> {
  const primaryOnly = page.getByRole('button', { name: 'Primary only', exact: true });
  await expect(primaryOnly, `${lod}: Primary-only control is not active`).toBeVisible();
  await expect
    .poll(() => readAnnotationPresentationState(page), {
      message: `${lod}: canonical renderer presentation did not settle`,
      timeout: 20_000,
      intervals: [100, 250, 500],
    })
    .toMatchObject({
      mode: 'canonical',
      ownerVerdict: 'exactly-one',
    });
  const canonical = await readAnnotationPresentationState(page);
  const canonicalCount = canonical.visibleTranscriptCount;
  expect(canonicalCount, `${lod}: Primary-only presented no transcripts`).toBeGreaterThan(0);

  await primaryOnly.click();
  const allIsoforms = page.getByRole('button', { name: '✓ All isoforms', exact: true });
  await expect(allIsoforms, `${lod}: All-isoforms control did not commit`).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(async () => (await readAnnotationPresentationState(page)).mode, {
      message: `${lod}: renderer policy did not switch to expanded`,
      timeout: 20_000,
      intervals: [100, 250, 500],
    })
    .toBe('expanded');
  await expect
    .poll(async () => (await readAnnotationPresentationState(page)).visibleTranscriptCount, {
      message: `${lod}: All isoforms did not expand the presented transcript set`,
      timeout: 20_000,
      intervals: [100, 250, 500],
    })
    .toBeGreaterThan(canonicalCount);

  await allIsoforms.click();
  await expect(primaryOnly, `${lod}: Primary-only control did not restore`).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => readAnnotationPresentationState(page), {
      message: `${lod}: Primary-only renderer presentation did not restore`,
      timeout: 20_000,
      intervals: [100, 250, 500],
    })
    .toMatchObject({
      mode: 'canonical',
      visibleTranscriptCount: canonicalCount,
      ownerVerdict: 'exactly-one',
    });
}

async function openAnnotationTypePicker(page: import('@playwright/test').Page): Promise<void> {
  const picker = page.getByTestId('annotation-type-picker');
  if ((await picker.getAttribute('data-morphed').catch(() => null)) !== 'true') {
    await page.getByTestId('annotation-type-picker-summary').click();
  }
  await expect(picker).toHaveAttribute('data-morphed', 'true');
  await expect(page.getByTestId('annotation-type-picker-options')).toBeVisible();
}

async function closeAnnotationTypePicker(page: import('@playwright/test').Page): Promise<void> {
  const picker = page.getByTestId('annotation-type-picker');
  if ((await picker.count()) === 0) return;
  await page.getByTestId('annotation-type-picker-summary-expanded').click();
  await expect(picker).toHaveCount(0);
}

async function readAnnotationTypeParity(page: import('@playwright/test').Page): Promise<{
  availableTypes: string[];
  pickerTypes: string[];
}> {
  return page.evaluate(() => {
    const availableTypes = Array.from(
      (
        window as unknown as {
          __indexedGenomeViewerDebug?: { availableTypes?: string[] };
        }
      ).__indexedGenomeViewerDebug?.availableTypes ?? []
    ).sort((left, right) => left.localeCompare(right));
    const pickerTypes = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="annotation-type-picker-options"] button[data-testid^="annotation-type-"]'
      )
    )
      .map((button) => button.getAttribute('data-testid')?.replace(/^annotation-type-/, '') ?? '')
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right));
    return { availableTypes, pickerTypes };
  });
}

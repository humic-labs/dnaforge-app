// @electron-lane manual: needs prepared GRCh38 and hosted reference caches and WAYPOINT_PREPARED_REFERENCE_E2E=1

import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { expect, test } from './electron-fixtures';
import { openHostedReferenceFromLibrary } from './fixtures/reference-library';
import { frameAssemblyLocus } from './custom-reference-import/pileup-payload';
import {
  assertPublishedCacheBaselineUnchanged,
  readPublishedCacheBaseline,
  type PublishedCacheBaseline,
} from './helpers/prepared-reference-cache-baseline';

const GRCH38_ASSEMBLY_ID = 'grch38';
const GRCH38_ASSEMBLY_LENGTH_BP = 3_088_269_832;
const PREPARED_GRCH38_OPEN_TIMEOUT_MS = 60_000;
const PREPARED_REFERENCE_E2E_ENABLED = process.env.WAYPOINT_PREPARED_REFERENCE_E2E === '1';

type AnnotationOwnerState = {
  readonly ready: boolean;
  readonly visibleOwnerCount: number;
  readonly completeVisibleOwnerCount: number;
  readonly ownerViolations: readonly unknown[];
  readonly layoutViolations: readonly unknown[];
  readonly lodViolation: unknown;
  readonly layerTypes: readonly string[];
  readonly annotationTop: number | null;
  readonly forwardStrandTop: number | null;
};

type CytobandAcceptanceState = {
  readonly ready: boolean;
  readonly trackId: string | null;
  readonly camera: {
    readonly startBp: number;
    readonly endBp: number;
    readonly widthPx: number;
  };
  readonly bounds: {
    readonly topPx: number;
    readonly heightPx: number;
    readonly bottomPx: number;
    readonly scrollsVertically: boolean;
  } | null;
  readonly annotationTopPx: number | null;
  readonly trackScrollTopPx: number;
  readonly maxTrackScrollTopPx: number;
  readonly hoverPositionBp: number | null;
  readonly positionGuideAcceptsOverview: boolean;
  readonly positionGuideAcceptsTracks: boolean;
  readonly diagnostics: {
    readonly chromosomeCount: number;
    readonly allocatedHeightPx: number;
    readonly contentBottomPx: number;
    readonly overflowPx: number;
    readonly labelsFit: boolean;
    readonly silhouetteChromosomeCount: number;
    readonly genericContigCount: number;
    readonly sourceCytobandCount: number;
    readonly legacyCytobandFillCount: number;
    readonly bodyFillCount: number;
    readonly stripFillColor: string;
    readonly stripOutlineWidthPx: number;
    readonly viewportIndicatorColor: number;
    readonly viewportIndicatorAlpha: number;
    readonly viewportIndicatorMode: string;
    readonly viewportIndicatorClipHeightPx: number;
    readonly dividerLineCount: number;
    readonly visibleLabelCount: number;
    readonly hiddenLabelCount: number;
    readonly labelLayouts: ReadonlyArray<{
      readonly chromosomeId: string;
      readonly text: string;
      readonly visible: boolean;
      readonly memberLeftPx: number;
      readonly memberRightPx: number;
      readonly labelLeftPx: number | null;
      readonly labelRightPx: number | null;
    }>;
    readonly viewportStartBp: number | null;
    readonly viewportEndBp: number | null;
    readonly viewportIndicatorLeftPx: number | null;
    readonly viewportIndicatorWidthPx: number | null;
    readonly hoverPreviewMode: string | null;
    readonly hoverPreviewStartBp: number | null;
    readonly hoverPreviewEndBp: number | null;
    readonly hoverPreviewLeftPx: number | null;
    readonly hoverPreviewWidthPx: number | null;
    readonly hoveredChromosomeId: string | null;
    readonly hoverPreviewColor: number | null;
    readonly hoverPreviewAlpha: number | null;
    readonly morphology: ReadonlyArray<{
      readonly chromosomeId: string;
      readonly kind: string;
      readonly morphologyKind?: string;
      readonly leftPx: number;
      readonly rightPx: number;
      readonly centromereStartPx?: number;
      readonly centromereEndPx?: number;
    }>;
  } | null;
};

let fixtureFailure: string | null = null;
let publishedBaseline: PublishedCacheBaseline | null = null;
if (PREPARED_REFERENCE_E2E_ENABLED) {
  try {
    publishedBaseline = readPublishedCacheBaseline({
      assemblyId: GRCH38_ASSEMBLY_ID,
      assemblyLengthBp: GRCH38_ASSEMBLY_LENGTH_BP,
      memberCount: 24,
      themeMode: 'light',
    });
  } catch (error) {
    fixtureFailure = error instanceof Error ? error.message : String(error);
  }
}

test.describe('full GRCh38 visible one-click entry', () => {
  test.describe.configure({ retries: 0 });
  test.skip(
    !PREPARED_REFERENCE_E2E_ENABLED,
    'full-reference acceptance needs a prepared GRCh38 cache and WAYPOINT_PREPARED_REFERENCE_E2E=1'
  );
  test.setTimeout(180_000);
  test.afterEach(() => {
    if (!publishedBaseline) return;
    assertPublishedCacheBaselineUnchanged(publishedBaseline);
  });

  test('one Human Genome click presents the complete assembly and annotations', async ({
    page,
    electronApp,
  }) => {
    if (fixtureFailure) throw new Error(fixtureFailure);
    if (!publishedBaseline) throw new Error('Published GRCh38 baseline was not captured.');

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedRequests: string[] = [];
    const errorResponses: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('requestfailed', (request) => {
      if (isIndexedGenomeRequest(request.url())) {
        failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText}`);
      }
    });
    page.on('response', (response) => {
      if (response.status() >= 400 && isIndexedGenomeRequest(response.url())) {
        errorResponses.push(
          `${response.status()} ${response.request().method()} ${response.url()}`
        );
      }
    });

    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 700);
    });

    await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
    const libraryButton = page.getByTestId('reference-picker-open');
    await expect(libraryButton).toBeVisible();
    await expect(libraryButton).toBeEnabled();
    await libraryButton.click();

    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    const humanGenome = page.getByTestId('reference-hosted-grch38');
    await expect(humanGenome).toBeVisible();
    await expect(humanGenome).toBeEnabled();
    await expect(humanGenome).toContainText('GRCh38 (human)');
    await openHostedReferenceFromLibrary(humanGenome, {
      timeoutMs: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
    });

    const indexedTab = page.getByTestId('indexed-genome-tab');
    await expect(indexedTab).toBeVisible({ timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS });
    await expect(indexedTab).toHaveAttribute('data-coordinate-ready', 'true', {
      timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
    });
    await expect(library).not.toBeVisible();
    await expect(page.getByTestId('activity-bar').locator('button.text-accent')).toHaveCount(0);
    await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, {
      timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
    });

    const toolbar = page.getByTestId('indexed-genome-toolbar');
    await expect(toolbar.getByRole('heading', { name: 'GRCh38 (human)' })).toBeVisible();
    await expect(page.getByTestId('indexed-genome-identity')).toHaveClass(/sr-only/);
    await expect(page.getByTestId('indexed-genome-annotation-count')).toHaveClass(/sr-only/);
    await expect(page.getByTestId('indexed-genome-live-range')).toHaveClass(/sr-only/);
    await expect(page.getByTestId('indexed-genome-live-span')).toHaveClass(/sr-only/);
    await expect(page.getByLabel('Window size')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Previous window' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Next window' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reload range' })).toHaveCount(0);
    await expect(page.getByTestId('open-mutation-navigator')).toHaveCount(0);
    await assertWholeGenomeCoordinates(page);

    const canvas = page.getByTestId('indexed-genome-canvas-host').locator('canvas').first();
    await expect(canvas).toBeVisible();
    await expect
      .poll(
        () =>
          canvas.evaluate(
            (node) =>
              (node as HTMLCanvasElement).width > 300 &&
              (node as HTMLCanvasElement).height > 150 &&
              (node as HTMLCanvasElement).clientWidth > 300 &&
              (node as HTMLCanvasElement).clientHeight > 150
          ),
        {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          message: 'waiting for the full-genome WebGL surface to be sized',
        }
      )
      .toBe(true);

    await expect
      .poll(
        async () => {
          const presentation = await readViewerPresentationState(page);
          return (
            presentation.visibleRendererCount === 1 &&
            presentation.allVisibleRenderersAlive &&
            presentation.minimumPresentedFrameCount >= 2 &&
            presentation.openFrameCircuitCount === 0
          );
        },
        {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          intervals: [16, 32, 64, 128, 250],
          message: 'waiting for exactly one live full-genome renderer to present frames',
        }
      )
      .toBe(true);

    await expect
      .poll(() => readAnnotationOwnerState(page), {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
        intervals: [16, 32, 64, 128, 250],
        message: 'waiting for one complete visible full-genome annotation owner',
      })
      .toMatchObject({
        ready: true,
        visibleOwnerCount: 1,
        completeVisibleOwnerCount: 1,
        ownerViolations: [],
        layoutViolations: [],
        lodViolation: null,
      });

    const annotationOwner = await readAnnotationOwnerState(page);
    expect(annotationOwner.layerTypes.length).toBeGreaterThan(0);
    expect(annotationOwner.forwardStrandTop).toBeGreaterThan(annotationOwner.annotationTop ?? -1);

    await expect
      .poll(() => readCytobandAcceptanceState(page), {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
        intervals: [16, 32, 64, 128, 250],
        message: 'waiting for the fixed-height GRCh38 chromosome silhouettes',
      })
      .toMatchObject({ ready: true });
    const initialCytoband = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(initialCytoband);
    await assertCanvasHasContentEventually(
      page,
      'indexed-genome-canvas-host',
      { bandTopY: 0, bandHeight: 14, minNonBackground: 500 },
      { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
    );

    const toolbarHeightBeforeSelection = await toolbar.evaluate(
      (element) => element.getBoundingClientRect().height
    );
    await page.evaluate(() => {
      const viewer = (
        window as unknown as {
          __test?: {
            workspaceViewer?: {
              selectAnnotationForTest?: (annotation: {
                featureId: number;
                type: string;
                name: string;
                start: number;
                end: number;
                direction?: number;
              }) => void;
            };
          };
        }
      ).__test?.workspaceViewer;
      if (!viewer?.selectAnnotationForTest) {
        throw new Error('indexed feature-selection test bridge is unavailable');
      }
      viewer.selectAnnotationForTest({
        featureId: 0,
        type: 'gene',
        name: 'gene-DDX11L1',
        start: 11_869,
        end: 14_409,
        direction: 1,
      });
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  __test?: {
                    workspaceViewer?: { getFeatureDetailsState?: () => { kind: string } };
                  };
                }
              ).__test?.workspaceViewer?.getFeatureDetailsState?.().kind ?? null
          ),
        {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          message: 'waiting for selected annotation details to reach the compact toolbar',
        }
      )
      .toBe('ready');
    const featureInspector = page.getByTestId('indexed-genome-feature-inspector');
    await expect(featureInspector).toBeVisible();
    await expect(featureInspector).toHaveAttribute('data-state', 'ready');
    await expect(featureInspector).toContainText('related records');
    await expect(featureInspector).toContainText('bp');
    await expect(
      page
        .getByTestId('indexed-genome-runtime-area')
        .getByTestId('indexed-genome-feature-inspector')
    ).toHaveCount(0);
    expect(await toolbar.evaluate((element) => element.getBoundingClientRect().height)).toBeCloseTo(
      toolbarHeightBeforeSelection,
      1
    );
    await page.evaluate(() => {
      (
        window as unknown as {
          __test?: {
            workspaceViewer?: { selectAnnotationForTest?: (annotation: null) => void };
          };
        }
      ).__test?.workspaceViewer?.selectAnnotationForTest?.(null);
    });
    await expect(featureInspector).toHaveCount(0);

    const coordinateInput = page.getByLabel('Go to coordinate');
    await coordinateInput.fill('1000001');
    await expect(coordinateInput).toHaveValue('1,000,001');
    await coordinateInput.press('Enter');
    await expect
      .poll(() => readCytobandAcceptanceState(page).then(({ camera }) => camera.startBp), {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
        message: 'waiting for formatted coordinate entry to move the real camera',
      })
      .toBeCloseTo(1_000_000, -2);
    await expect
      .poll(
        () => readCytobandAcceptanceState(page).then(({ camera }) => camera.endBp - camera.startBp),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBeCloseTo(2_000, -2);
    assertCytobandAcceptance(await readCytobandAcceptanceState(page));

    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('indexed-genome canvas has no screen bounds');

    await zoomCameraAroundCenter(page, 0.5);
    await expect
      .poll(
        () => readCytobandAcceptanceState(page).then(({ camera }) => camera.endBp - camera.startBp),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBeLessThan(GRCH38_ASSEMBLY_LENGTH_BP * 0.8);
    assertCytobandAcceptance(await readCytobandAcceptanceState(page));

    const clickedAxisFraction = 0.73;
    const beforeBodyClick = await readCytobandAcceptanceState(page);
    const spanBeforeBodyClick = beforeBodyClick.camera.endBp - beforeBodyClick.camera.startBp;
    const bodyTargetX = canvasBox.x + canvasBox.width * clickedAxisFraction;
    await page.mouse.move(bodyTargetX, canvasBox.y + 7);
    await expect
      .poll(
        () =>
          readCytobandAcceptanceState(page).then(
            ({ diagnostics }) => diagnostics?.hoverPreviewMode
          ),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBe('viewport-pan');
    const bodyHover = await readCytobandAcceptanceState(page);
    expect(bodyHover.camera).toEqual(beforeBodyClick.camera);
    expect(bodyHover.trackScrollTopPx).toBe(beforeBodyClick.trackScrollTopPx);
    expect(bodyHover.hoverPositionBp).toBeNull();
    expect(bodyHover.positionGuideAcceptsOverview).toBe(false);
    expect(bodyHover.positionGuideAcceptsTracks).toBe(true);
    expect(bodyHover.diagnostics).toMatchObject({
      hoveredChromosomeId: null,
      hoverPreviewColor: 0x4a40d2,
      hoverPreviewAlpha: 1,
    });
    expect(
      bodyHover.diagnostics!.hoverPreviewEndBp! - bodyHover.diagnostics!.hoverPreviewStartBp!
    ).toBeCloseTo(spanBeforeBodyClick, -4);
    expect(bodyHover.diagnostics!.hoverPreviewWidthPx).toBeCloseTo(
      beforeBodyClick.diagnostics!.viewportIndicatorWidthPx!,
      4
    );

    await page.mouse.click(bodyTargetX, canvasBox.y + 7);
    await expect
      .poll(
        () =>
          readCytobandAcceptanceState(page).then(
            ({ camera }) => (camera.startBp + camera.endBp) / 2
          ),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBeCloseTo(GRCH38_ASSEMBLY_LENGTH_BP * clickedAxisFraction, -6);
    const afterClick = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(afterClick);
    expect(afterClick.camera.endBp - afterClick.camera.startBp).toBeCloseTo(
      spanBeforeBodyClick,
      -4
    );

    const labelTarget = afterClick.diagnostics!.labelLayouts[10];
    if (labelTarget.labelLeftPx == null || labelTarget.labelRightPx == null) {
      throw new Error('expected a visible chromosome label target');
    }
    const expectedChromosomeStartBp =
      (labelTarget.memberLeftPx / afterClick.camera.widthPx) * GRCH38_ASSEMBLY_LENGTH_BP;
    const expectedChromosomeEndBp =
      (labelTarget.memberRightPx / afterClick.camera.widthPx) * GRCH38_ASSEMBLY_LENGTH_BP;
    const labelTargetX = canvasBox.x + (labelTarget.labelLeftPx + labelTarget.labelRightPx) / 2;
    await page.mouse.move(labelTargetX, canvasBox.y + 22);
    await expect
      .poll(
        () =>
          readCytobandAcceptanceState(page).then(
            ({ diagnostics }) => diagnostics?.hoverPreviewMode
          ),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBe('chromosome-frame');
    const labelHover = await readCytobandAcceptanceState(page);
    expect(labelHover.camera).toEqual(afterClick.camera);
    expect(labelHover.trackScrollTopPx).toBe(afterClick.trackScrollTopPx);
    expect(labelHover.hoverPositionBp).toBeNull();
    expect(labelHover.diagnostics).toMatchObject({
      hoveredChromosomeId: labelTarget.chromosomeId,
      hoverPreviewColor: 0x4a40d2,
      hoverPreviewAlpha: 1,
    });
    expect(labelHover.diagnostics!.hoverPreviewStartBp).toBeCloseTo(expectedChromosomeStartBp, -4);
    expect(labelHover.diagnostics!.hoverPreviewEndBp).toBeCloseTo(expectedChromosomeEndBp, -4);

    await page.mouse.click(labelTargetX, canvasBox.y + 22);
    await expect
      .poll(() => readCytobandAcceptanceState(page).then(({ camera }) => camera.startBp), {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
      })
      .toBeCloseTo(expectedChromosomeStartBp, -4);
    await expect
      .poll(() => readCytobandAcceptanceState(page).then(({ camera }) => camera.endBp), {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
      })
      .toBeCloseTo(expectedChromosomeEndBp, -4);
    const afterLabelClick = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(afterLabelClick);

    await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + 80);
    await expect
      .poll(
        () =>
          readCytobandAcceptanceState(page).then(
            ({ diagnostics }) => diagnostics?.hoverPreviewMode
          ),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBeNull();
    await expect
      .poll(
        () => readCytobandAcceptanceState(page).then(({ hoverPositionBp }) => hoverPositionBp),
        {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
        }
      )
      .not.toBeNull();
    await panCameraBySpanFraction(page, -0.18);
    await expect
      .poll(() => readCytobandAcceptanceState(page).then(({ camera }) => camera.startBp), {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
      })
      .not.toBeCloseTo(afterClick.camera.startBp, -4);
    const afterPan = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(afterPan);

    await zoomCameraAroundCenter(page, 0.5);
    await expect
      .poll(
        () => readCytobandAcceptanceState(page).then(({ camera }) => camera.endBp - camera.startBp),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBeLessThan(afterPan.camera.endBp - afterPan.camera.startBp);
    const afterZoom = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(afterZoom);

    if (afterZoom.maxTrackScrollTopPx <= 0) {
      const laneLimit = page.getByRole('spinbutton', { name: 'Max lanes' });
      await laneLimit.fill('64');
      await laneLimit.press('Enter');
      const isoformMode = page.getByRole('button', { name: 'Primary only' });
      await isoformMode.click();
      await expect(page.getByRole('button', { name: /All isoforms/ })).toBeVisible();
      await expect
        .poll(
          () =>
            readCytobandAcceptanceState(page).then(
              ({ maxTrackScrollTopPx }) => maxTrackScrollTopPx
            ),
          { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
        )
        .toBeGreaterThan(0);
    }
    const beforeVerticalScroll = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(beforeVerticalScroll);
    await expect(page.getByTestId('track-gutter')).toBeVisible();
    await scrollTracksBy(page, 360);
    await expect
      .poll(
        () => readCytobandAcceptanceState(page).then(({ trackScrollTopPx }) => trackScrollTopPx),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBeGreaterThan(beforeVerticalScroll.trackScrollTopPx);
    const afterVerticalScroll = await readCytobandAcceptanceState(page);
    assertCytobandAcceptance(afterVerticalScroll, { requireNoInitialOverlap: false });
    expect(afterVerticalScroll.bounds?.topPx).toBe(beforeVerticalScroll.bounds?.topPx);
    expect(afterVerticalScroll.camera).toEqual(beforeVerticalScroll.camera);

    const openedState = await readOpenedAssemblyState(page);
    expect(
      isPathInsideOrEqual(openedState.workspaceRoot, publishedBaseline.assemblyCacheRoot)
    ).toBe(true);
    expect(isPathInsideOrEqual(openedState.sourcePath, publishedBaseline.assemblyCacheRoot)).toBe(
      true
    );
    expect(openedState.assetGeneration).toMatchObject({
      contract: 'assembly-reference-asset-generation.v1',
      sourceFingerprint: expect.stringMatching(/^[0-9a-f]{24}$/),
      inventoryFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      themeMode: 'light',
    });
    const roots = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: {
            path: {
              appDataDir(): Promise<string>;
              referenceAssetCacheRoot(): Promise<string>;
              referenceAssetPublicationRoot(): Promise<string>;
            };
          };
        }
      ).electronAPI;
      return {
        userDataRoot: await api.path.appDataDir(),
        cacheRoot: await api.path.referenceAssetCacheRoot(),
        publicationRoot: await api.path.referenceAssetPublicationRoot(),
      };
    });
    expect(resolve(roots.cacheRoot)).toBe(resolve(publishedBaseline.assemblyCacheRoot, '..'));
    expect(resolve(roots.publicationRoot)).not.toBe(resolve(roots.cacheRoot));
    expect(isPathInsideOrEqual(roots.publicationRoot, roots.userDataRoot)).toBe(true);

    await zoomCameraAroundCenter(page, 0.5);
    await panCameraBySpanFraction(page, 0.24);

    await expect
      .poll(
        async () => {
          const viewport = await readPersistedGrch38Viewport(page);
          return viewport ? viewport.end0 - viewport.start0 : GRCH38_ASSEMBLY_LENGTH_BP;
        },
        {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          message: 'waiting for the moved camera to persist into the GRCh38 tab',
        }
      )
      .toBeLessThan(GRCH38_ASSEMBLY_LENGTH_BP / 2);
    const persistedBeforeReload = await readPersistedGrch38Viewport(page);
    expect(persistedBeforeReload).toBeTruthy();
    const visibleBeforeReload = await readVisibleIndexedViewport(page);
    expect(viewportsMatchWithinOneBase(visibleBeforeReload, persistedBeforeReload)).toBe(true);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(indexedTab).toBeVisible({ timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS });
    await expect(indexedTab).toHaveAttribute('data-coordinate-ready', 'true', {
      timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
    });
    await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, {
      timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
    });
    await expect
      .poll(
        async () =>
          viewportsMatchWithinOneBase(
            await readVisibleIndexedViewport(page),
            persistedBeforeReload
          ),
        {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          message: 'waiting for renderer reload to restore the saved GRCh38 camera',
        }
      )
      .toBe(true);
    expect(await readPersistedGrch38Viewport(page)).toEqual(persistedBeforeReload);

    const restored = await readRendererViewState(page);
    expect(restored.genomeLen).toBe(GRCH38_ASSEMBLY_LENGTH_BP);
    expect(restored.zoom).toBeGreaterThan(2);
    expect(restored.visBp).toBeCloseTo(
      persistedBeforeReload!.end0 - persistedBeforeReload!.start0,
      -1
    );

    const beforeThemeChange = await readCytobandAcceptanceState(page);
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/u);
    await expect
      .poll(
        () =>
          readCytobandAcceptanceState(page).then(
            ({ diagnostics }) => diagnostics?.viewportIndicatorColor
          ),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBe(0x6366f1);
    const darkCytoband = await readCytobandAcceptanceState(page);
    expect(darkCytoband.camera).toEqual(beforeThemeChange.camera);
    expect(darkCytoband.trackScrollTopPx).toBe(beforeThemeChange.trackScrollTopPx);
    expect(darkCytoband.diagnostics).toMatchObject({
      viewportIndicatorColor: 0x6366f1,
      hoverPreviewColor: null,
      legacyCytobandFillCount: 0,
      dividerLineCount: 0,
    });
    await assertCanvasHasContentEventually(
      page,
      'indexed-genome-canvas-host',
      { bandTopY: 0, bandHeight: 14, minNonBackground: 500 },
      { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
    );

    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    await expect(page.locator('html')).not.toHaveClass(/dark/u);
    await expect
      .poll(
        () =>
          readCytobandAcceptanceState(page).then(
            ({ diagnostics }) => diagnostics?.viewportIndicatorColor
          ),
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      )
      .toBe(0x4a40d2);
    const restoredLightCytoband = await readCytobandAcceptanceState(page);
    expect(restoredLightCytoband.camera).toEqual(beforeThemeChange.camera);
    expect(restoredLightCytoband.trackScrollTopPx).toBe(beforeThemeChange.trackScrollTopPx);
    expect(pageErrors, 'uncaught renderer errors during one-click Human Genome entry').toEqual([]);
    expect(failedRequests, 'failed indexed-genome requests').toEqual([]);
    expect(errorResponses, 'HTTP errors from indexed-genome requests').toEqual([]);
    expect(
      consoleErrors.filter((line) =>
        /assembly|annotation|genome|index|tile|couldn.t open|required compiled/i.test(line)
      ),
      'indexed-genome console errors during one-click Human Genome entry'
    ).toEqual([]);
  });
});

async function readPersistedGrch38Viewport(
  page: Page
): Promise<{ start0: number; end0: number } | null> {
  return page.evaluate((assemblyId) => {
    const raw = localStorage.getItem('waypoint-desktop-canvas');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      state?: {
        panels?: Record<
          string,
          {
            tabs?: Array<{
              type?: string;
              indexedGenome?: { assembly?: { assemblyId?: string } };
              viewState?: { indexedViewport?: { start0: number; end0: number } };
            }>;
          }
        >;
      };
    };
    const tabs = Object.values(parsed.state?.panels ?? {}).flatMap((panel) => panel.tabs ?? []);
    return (
      tabs.find(
        (tab) => tab.type === 'sequence' && tab.indexedGenome?.assembly?.assemblyId === assemblyId
      )?.viewState?.indexedViewport ?? null
    );
  }, GRCH38_ASSEMBLY_ID);
}

async function readVisibleIndexedViewport(
  page: Page
): Promise<{ start0: number; end0: number } | null> {
  const text = await page.getByTestId('indexed-genome-live-range').textContent();
  const coordinates = text?.match(/\d[\d,]*/g)?.map((value) => Number(value.replaceAll(',', '')));
  if (!coordinates || coordinates.length < 2) return null;
  return { start0: coordinates[0] - 1, end0: coordinates[1] };
}

function viewportsMatchWithinOneBase(
  actual: { start0: number; end0: number } | null,
  expected: { start0: number; end0: number } | null
): boolean {
  return Boolean(
    actual &&
    expected &&
    Math.abs(actual.start0 - expected.start0) <= 1 &&
    Math.abs(actual.end0 - expected.end0) <= 1
  );
}

async function zoomCameraAroundCenter(page: Page, spanFactor: number): Promise<void> {
  const { camera } = await readCytobandAcceptanceState(page);
  const centerBp = (camera.startBp + camera.endBp) / 2;
  const halfSpan = ((camera.endBp - camera.startBp) * spanFactor) / 2;
  await frameCamera(page, Math.round(centerBp - halfSpan), Math.round(centerBp + halfSpan));
}

async function panCameraBySpanFraction(page: Page, fraction: number): Promise<void> {
  const { camera } = await readCytobandAcceptanceState(page);
  const shiftBp = Math.round((camera.endBp - camera.startBp) * fraction);
  await frameCamera(page, Math.round(camera.startBp) + shiftBp, Math.round(camera.endBp) + shiftBp);
}

async function frameCamera(page: Page, start: number, end: number): Promise<void> {
  await frameAssemblyLocus(page, { start, end });
  const toleranceBp = Math.max(2, (end - start) * 0.01);
  await expect
    .poll(
      async () => {
        const { camera } = await readCytobandAcceptanceState(page);
        return (
          Math.abs(camera.startBp - start) <= toleranceBp &&
          Math.abs(camera.endBp - end) <= toleranceBp
        );
      },
      {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
        message: `waiting for the camera to frame ${start}-${end}`,
      }
    )
    .toBe(true);
}

async function scrollTracksBy(page: Page, deltaY: number): Promise<void> {
  const scrolled = await page.evaluate((delta) => {
    const runtime = window as unknown as {
      __webglRenderer?: { scrollTracksBy?: (deltaY: number) => boolean };
      __webglRequestRender?: () => void;
    };
    const moved = runtime.__webglRenderer?.scrollTracksBy?.(delta) ?? false;
    if (moved) runtime.__webglRequestRender?.();
    return moved;
  }, deltaY);
  expect(scrolled, 'indexed track stack did not accept a vertical scroll').toBe(true);
}

async function readRendererViewState(
  page: Page
): Promise<{ genomeLen: number | null; zoom: number | null; visBp: number | null }> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglState?: { zoom?: number };
      __webglRenderer?: { genome?: { length?: number } };
      __webglGenome?: { length?: number };
    };
    const zoom = runtime.__webglState?.zoom ?? null;
    const genomeLen =
      runtime.__webglRenderer?.genome?.length ?? runtime.__webglGenome?.length ?? null;
    return {
      genomeLen,
      zoom,
      visBp: zoom && genomeLen ? Math.round(genomeLen / zoom) : null,
    };
  });
}

const HOSTED_MORPHOLOGY_CASES = [
  {
    assemblyId: 'ce11',
    assemblyLengthBp: 100_286_401,
    memberCount: 7,
    silhouetteCount: 6,
    genericCount: 1,
    bodyFillCount: 7,
    dividerLineCount: 1,
    morphologyCounts: { holocentric: 6 },
  },
  {
    assemblyId: 'mm39',
    assemblyLengthBp: 2_723_431_143,
    memberCount: 22,
    silhouetteCount: 21,
    genericCount: 1,
    bodyFillCount: 22,
    dividerLineCount: 1,
    morphologyCounts: { localized: 21 },
  },
  {
    assemblyId: 'dm6',
    assemblyLengthBp: 137_567_484,
    memberCount: 8,
    silhouetteCount: 7,
    genericCount: 1,
    bodyFillCount: 6,
    dividerLineCount: 1,
    morphologyCounts: { 'between-members': 4, 'unlocalized-centromere': 3 },
  },
  {
    assemblyId: 'rn8',
    assemblyLengthBp: 2_812_370_470,
    memberCount: 22,
    silhouetteCount: 22,
    genericCount: 0,
    bodyFillCount: 22,
    dividerLineCount: 0,
    morphologyCounts: { localized: 17, schematic: 5 },
  },
] as const;

test.describe('hosted reference chromosome morphology admission', () => {
  test.describe.configure({ retries: 0 });
  test.skip(
    !PREPARED_REFERENCE_E2E_ENABLED,
    'hosted morphology acceptance needs prepared reference caches and WAYPOINT_PREPARED_REFERENCE_E2E=1'
  );
  test.setTimeout(120_000);

  for (const fixture of HOSTED_MORPHOLOGY_CASES) {
    test(`${fixture.assemblyId} presents its admitted chromosome morphology`, async ({
      page,
      electronApp,
    }) => {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 700);
      });
      await page.getByTestId('reference-picker-open').click();
      const library = page.getByRole('region', { name: 'Reference genome library' });
      await expect(library).toBeVisible();
      const reference = page.getByTestId(`reference-hosted-${fixture.assemblyId}`);
      await expect(reference).toBeVisible();
      await expect(reference).toBeEnabled();
      await reference.getByRole('button', { name: /^Open /u }).click();

      const indexedTab = page.getByTestId('indexed-genome-tab');
      await expect(indexedTab).toBeVisible({ timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS });
      await expect(indexedTab).toHaveAttribute('data-coordinate-ready', 'true', {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
      });
      await expect(library).not.toBeVisible();
      await expect(page.getByTestId('activity-bar').locator('button.text-accent')).toHaveCount(0);
      await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, {
        timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
      });

      await expect
        .poll(() => readCytobandAcceptanceState(page), {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          intervals: [16, 32, 64, 128, 250],
          message: `waiting for the ${fixture.assemblyId} chromosome overview`,
        })
        .toMatchObject({ ready: true });
      await expect
        .poll(() => readViewerPresentationState(page), {
          timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
          intervals: [16, 32, 64, 128, 250],
        })
        .toMatchObject({
          visibleRendererCount: 1,
          allVisibleRenderersAlive: true,
          openFrameCircuitCount: 0,
        });

      const canvas = page.getByTestId('indexed-genome-canvas-host').locator('canvas').first();
      await expect(canvas).toBeVisible();
      await assertCanvasHasContentEventually(
        page,
        'indexed-genome-canvas-host',
        { bandTopY: 0, bandHeight: 14, minNonBackground: 300 },
        { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
      );

      const state = await readCytobandAcceptanceState(page);
      expect(state.trackId).toBe(`cytoband-${fixture.assemblyId}`);
      expect(state.camera).toMatchObject({ startBp: 0, endBp: fixture.assemblyLengthBp });
      expect(state.bounds).toEqual({
        topPx: 0,
        heightPx: 32,
        bottomPx: 32,
        scrollsVertically: false,
      });
      expect(state.annotationTopPx).toBeGreaterThanOrEqual(32);
      expect(state.trackScrollTopPx).toBe(0);
      expect(state.diagnostics).toMatchObject({
        chromosomeCount: fixture.memberCount,
        allocatedHeightPx: 32,
        contentBottomPx: 32,
        overflowPx: 0,
        silhouetteChromosomeCount: fixture.silhouetteCount,
        genericContigCount: fixture.genericCount,
        bodyFillCount: fixture.bodyFillCount,
        stripOutlineWidthPx: 0,
        legacyCytobandFillCount: 0,
        dividerLineCount: fixture.dividerLineCount,
        viewportIndicatorMode: 'silhouette-recolor',
        viewportStartBp: null,
        viewportEndBp: null,
        viewportIndicatorLeftPx: null,
        viewportIndicatorWidthPx: null,
      });
      const diagnostics = state.diagnostics!;
      expect(diagnostics.morphology).toHaveLength(fixture.memberCount);
      for (const [kind, expectedCount] of Object.entries(fixture.morphologyCounts)) {
        expect(
          diagnostics.morphology.filter(({ morphologyKind }) => morphologyKind === kind)
        ).toHaveLength(expectedCount);
      }
      const visibleLabels = diagnostics.labelLayouts.filter(({ visible }) => visible);
      for (let index = 1; index < visibleLabels.length; index += 1) {
        expect(visibleLabels[index].labelLeftPx).toBeGreaterThan(
          visibleLabels[index - 1].labelRightPx ?? Number.NEGATIVE_INFINITY
        );
      }
      if (fixture.assemblyId === 'rn8') {
        const canvasBox = await canvas.boundingBox();
        if (!canvasBox) throw new Error('rn8 canvas has no screen bounds');
        await zoomCameraAroundCenter(page, 0.5);
        await expect
          .poll(
            () =>
              readCytobandAcceptanceState(page).then(({ camera }) => camera.endBp - camera.startBp),
            { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
          )
          .toBeLessThan(fixture.assemblyLengthBp * 0.9);

        const beforeHover = await readCytobandAcceptanceState(page);
        const bodyTargetX = canvasBox.x + canvasBox.width * 0.5;
        await page.mouse.move(bodyTargetX, canvasBox.y + 7);
        await expect
          .poll(
            () =>
              readCytobandAcceptanceState(page).then(
                ({ diagnostics }) => diagnostics?.hoverPreviewMode
              ),
            { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
          )
          .toBe('viewport-pan');
        const bodyHover = await readCytobandAcceptanceState(page);
        expect(bodyHover.hoverPositionBp).toBeNull();
        expect(bodyHover.positionGuideAcceptsOverview).toBe(false);
        expect(bodyHover.positionGuideAcceptsTracks).toBe(true);
        expect(bodyHover.camera).toEqual(beforeHover.camera);
        expect(bodyHover.trackScrollTopPx).toBe(beforeHover.trackScrollTopPx);

        const label = bodyHover.diagnostics!.labelLayouts.find(
          ({ visible, labelLeftPx, labelRightPx }) =>
            visible && labelLeftPx !== null && labelRightPx !== null
        );
        if (!label || label.labelLeftPx === null || label.labelRightPx === null) {
          throw new Error('rn8 has no visible chromosome label hover target');
        }
        await page.mouse.move(
          canvasBox.x + (label.labelLeftPx + label.labelRightPx) / 2,
          canvasBox.y + 22
        );
        await expect
          .poll(
            () =>
              readCytobandAcceptanceState(page).then(
                ({ diagnostics }) => diagnostics?.hoverPreviewMode
              ),
            { timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS }
          )
          .toBe('chromosome-frame');
        const labelHover = await readCytobandAcceptanceState(page);
        expect(labelHover.diagnostics?.hoveredChromosomeId).toBe(label.chromosomeId);
        expect(labelHover.hoverPositionBp).toBeNull();
        expect(labelHover.camera).toEqual(beforeHover.camera);
        expect(labelHover.trackScrollTopPx).toBe(beforeHover.trackScrollTopPx);

        await page.mouse.move(bodyTargetX, canvasBox.y + 64);
        await expect
          .poll(
            () => readCytobandAcceptanceState(page).then(({ hoverPositionBp }) => hoverPositionBp),
            {
              timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
            }
          )
          .not.toBeNull();
        const trackHover = await readCytobandAcceptanceState(page);
        expect(trackHover.diagnostics?.hoverPreviewMode).toBeNull();
        expect(trackHover.camera).toEqual(beforeHover.camera);
        expect(trackHover.trackScrollTopPx).toBe(beforeHover.trackScrollTopPx);
      }
      expect(pageErrors, `${fixture.assemblyId} uncaught renderer errors`).toEqual([]);
      expect(
        consoleErrors.filter((line) =>
          /assembly|annotation|genome|index|tile|couldn.t open|required compiled/i.test(line)
        ),
        `${fixture.assemblyId} indexed-genome console errors`
      ).toEqual([]);
    });
  }
});

async function assertWholeGenomeCoordinates(page: Page): Promise<void> {
  await expect
    .poll(() => readCytobandAcceptanceState(page).then(({ camera }) => camera), {
      timeout: PREPARED_GRCH38_OPEN_TIMEOUT_MS,
    })
    .toEqual({
      startBp: 0,
      endBp: GRCH38_ASSEMBLY_LENGTH_BP,
      widthPx: expect.any(Number),
    });
}

async function readViewerPresentationState(page: Page): Promise<{
  readonly visibleRendererCount: number;
  readonly allVisibleRenderersAlive: boolean;
  readonly minimumPresentedFrameCount: number;
  readonly openFrameCircuitCount: number;
}> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglStateSnapshot?: () => {
        instances?: Array<{
          app?: { alive?: boolean };
          visible?: boolean;
          frameCount?: number;
          frameCircuit?: unknown;
        }>;
      };
    };
    const visible = (runtime.__webglStateSnapshot?.().instances ?? []).filter(
      (instance) => instance.visible === true
    );
    return {
      visibleRendererCount: visible.length,
      allVisibleRenderersAlive:
        visible.length > 0 && visible.every((instance) => instance.app?.alive === true),
      minimumPresentedFrameCount:
        visible.length > 0 ? Math.min(...visible.map((instance) => instance.frameCount ?? 0)) : 0,
      openFrameCircuitCount: visible.filter((instance) => instance.frameCircuit != null).length,
    };
  });
}

async function readAnnotationOwnerState(page: Page): Promise<AnnotationOwnerState> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglRenderer?: {
        getRendererDebugSnapshot?: () => {
          annotationOverlay?: {
            annotationPresentationOwners?: Array<{
              visible?: boolean;
              coverageComplete?: boolean;
            }>;
            annotationPresentationOwnerViolations?: unknown[];
            annotationPresentationLayerTypes?: string[];
            layoutInvariantViolations?: unknown[];
            annotationLodContractViolation?: unknown;
            drawAudit?: {
              layout?: { annotationTop?: number; fwdStrandTop?: number };
            };
            layout?: { annotationTop?: number; fwdStrandTop?: number };
          };
        };
      };
    };
    const overlay = runtime.__webglRenderer?.getRendererDebugSnapshot?.()?.annotationOverlay;
    const owners = overlay?.annotationPresentationOwners ?? [];
    const visibleOwners = owners.filter((owner) => owner.visible === true);
    const completeVisibleOwners = visibleOwners.filter((owner) => owner.coverageComplete === true);
    const ownerViolations = overlay?.annotationPresentationOwnerViolations ?? [];
    const layoutViolations = overlay?.layoutInvariantViolations ?? [];
    const lodViolation = overlay?.annotationLodContractViolation ?? null;
    const layerTypes = overlay?.annotationPresentationLayerTypes ?? [];
    const layout = overlay?.drawAudit?.layout ?? overlay?.layout;
    const annotationTop = Number(layout?.annotationTop);
    const forwardStrandTop = Number(layout?.fwdStrandTop);
    return {
      ready:
        visibleOwners.length === 1 &&
        completeVisibleOwners.length === 1 &&
        ownerViolations.length === 0 &&
        layoutViolations.length === 0 &&
        lodViolation == null &&
        layerTypes.length > 0 &&
        Number.isFinite(annotationTop) &&
        Number.isFinite(forwardStrandTop) &&
        forwardStrandTop > annotationTop,
      visibleOwnerCount: visibleOwners.length,
      completeVisibleOwnerCount: completeVisibleOwners.length,
      ownerViolations,
      layoutViolations,
      lodViolation,
      layerTypes,
      annotationTop: Number.isFinite(annotationTop) ? annotationTop : null,
      forwardStrandTop: Number.isFinite(forwardStrandTop) ? forwardStrandTop : null,
    };
  });
}

async function readOpenedAssemblyState(page: Page): Promise<{
  readonly workspaceRoot: string | null;
  readonly sourcePath: string | null;
  readonly assetGeneration: {
    readonly contract?: string;
    readonly sourceFingerprint?: string;
    readonly inventoryFingerprint?: string;
    readonly themeMode?: string;
  } | null;
}> {
  return page.evaluate(() => {
    const store = (
      window as unknown as {
        __test?: {
          getCanvasStore?: () => {
            panels?: Record<
              string,
              {
                tabs?: Array<{
                  entityId?: string;
                  indexedGenome?: {
                    assembly?: { assemblyId?: string };
                    workspaceRoot?: string;
                    sourcePath?: string;
                    assemblyAssetGeneration?: {
                      contract?: string;
                      sourceFingerprint?: string;
                      inventoryFingerprint?: string;
                      themeMode?: string;
                    };
                  };
                }>;
              }
            >;
          };
        };
      }
    ).__test?.getCanvasStore?.();
    for (const panel of Object.values(store?.panels ?? {})) {
      const tab = panel.tabs?.find(
        (candidate) => candidate.indexedGenome?.assembly?.assemblyId === 'grch38'
      );
      if (!tab) continue;
      return {
        workspaceRoot: tab.indexedGenome?.workspaceRoot ?? null,
        sourcePath: tab.indexedGenome?.sourcePath ?? null,
        assetGeneration: tab.indexedGenome?.assemblyAssetGeneration ?? null,
      };
    }
    return { workspaceRoot: null, sourcePath: null, assetGeneration: null };
  });
}

function isIndexedGenomeRequest(url: string): boolean {
  return /\/(?:genome|tiles|annotation)(?:\/|\?|$)/i.test(url);
}

async function readCytobandAcceptanceState(page: Page): Promise<CytobandAcceptanceState> {
  return page.evaluate(() => {
    type Snapshot = {
      camera?: { viewStartBp?: number; viewEndBp?: number; viewportWidthPx?: number };
      laneContract?: {
        trackInstanceIds?: string[];
        trackScreenBounds?: Record<
          string,
          { topPx?: number; heightPx?: number; bottomPx?: number; scrollsVertically?: boolean }
        >;
        trackDiagnostics?: Record<string, Record<string, unknown>>;
        overlayLayout?: {
          annotationTop?: number;
          trackScrollTop?: number;
          maxTrackScrollTop?: number;
        };
      };
    };
    const renderer = (
      window as unknown as {
        __webglRenderer?: {
          getRendererDebugSnapshot?: () => Snapshot;
          hitTestPositionGuideSurface?: (
            screenX: number,
            screenY: number,
            state: unknown
          ) => boolean;
        };
        __webglState?: { hoverPosition?: number | null; height?: number };
      }
    ).__webglRenderer;
    const renderState = (
      window as unknown as { __webglState?: { hoverPosition?: number | null; height?: number } }
    ).__webglState;
    const snapshot = renderer?.getRendererDebugSnapshot?.();
    const lane = snapshot?.laneContract;
    const trackId = lane?.trackInstanceIds?.find((id) => id.startsWith('cytoband-')) ?? null;
    const rawBounds = trackId ? lane?.trackScreenBounds?.[trackId] : undefined;
    const rawDiagnostics = trackId ? lane?.trackDiagnostics?.[trackId] : undefined;
    const morphology = Array.isArray(rawDiagnostics?.morphology)
      ? (rawDiagnostics.morphology as NonNullable<
          CytobandAcceptanceState['diagnostics']
        >['morphology'])
      : [];
    const labelLayouts = Array.isArray(rawDiagnostics?.labelLayouts)
      ? (rawDiagnostics.labelLayouts as NonNullable<
          CytobandAcceptanceState['diagnostics']
        >['labelLayouts'])
      : [];
    const numberOrNull = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) ? value : null;
    const diagnostics = rawDiagnostics
      ? {
          chromosomeCount: Number(rawDiagnostics.chromosomeCount),
          allocatedHeightPx: Number(rawDiagnostics.allocatedHeightPx),
          contentBottomPx: Number(rawDiagnostics.contentBottomPx),
          overflowPx: Number(rawDiagnostics.overflowPx),
          labelsFit: rawDiagnostics.labelsFit === true,
          silhouetteChromosomeCount: Number(rawDiagnostics.silhouetteChromosomeCount),
          genericContigCount: Number(rawDiagnostics.genericContigCount),
          sourceCytobandCount: Number(rawDiagnostics.sourceCytobandCount),
          legacyCytobandFillCount: Number(rawDiagnostics.legacyCytobandFillCount),
          bodyFillCount: Number(rawDiagnostics.bodyFillCount),
          stripFillColor: String(rawDiagnostics.stripFillColor),
          stripOutlineWidthPx: Number(rawDiagnostics.stripOutlineWidthPx),
          viewportIndicatorColor: Number(rawDiagnostics.viewportIndicatorColor),
          viewportIndicatorAlpha: Number(rawDiagnostics.viewportIndicatorAlpha),
          viewportIndicatorMode: String(rawDiagnostics.viewportIndicatorMode),
          viewportIndicatorClipHeightPx: Number(rawDiagnostics.viewportIndicatorClipHeightPx),
          dividerLineCount: Number(rawDiagnostics.dividerLineCount),
          visibleLabelCount: Number(rawDiagnostics.visibleLabelCount),
          hiddenLabelCount: Number(rawDiagnostics.hiddenLabelCount),
          labelLayouts,
          viewportStartBp: numberOrNull(rawDiagnostics.viewportStartBp),
          viewportEndBp: numberOrNull(rawDiagnostics.viewportEndBp),
          viewportIndicatorLeftPx: numberOrNull(rawDiagnostics.viewportIndicatorLeftPx),
          viewportIndicatorWidthPx: numberOrNull(rawDiagnostics.viewportIndicatorWidthPx),
          hoverPreviewMode:
            typeof rawDiagnostics.hoverPreviewMode === 'string'
              ? rawDiagnostics.hoverPreviewMode
              : null,
          hoverPreviewStartBp: numberOrNull(rawDiagnostics.hoverPreviewStartBp),
          hoverPreviewEndBp: numberOrNull(rawDiagnostics.hoverPreviewEndBp),
          hoverPreviewLeftPx: numberOrNull(rawDiagnostics.hoverPreviewLeftPx),
          hoverPreviewWidthPx: numberOrNull(rawDiagnostics.hoverPreviewWidthPx),
          hoveredChromosomeId:
            typeof rawDiagnostics.hoveredChromosomeId === 'string'
              ? rawDiagnostics.hoveredChromosomeId
              : null,
          hoverPreviewColor: numberOrNull(rawDiagnostics.hoverPreviewColor),
          hoverPreviewAlpha: numberOrNull(rawDiagnostics.hoverPreviewAlpha),
          morphology,
        }
      : null;
    const camera = {
      startBp: Number(snapshot?.camera?.viewStartBp),
      endBp: Number(snapshot?.camera?.viewEndBp),
      widthPx: Number(snapshot?.camera?.viewportWidthPx),
    };
    const bounds = rawBounds
      ? {
          topPx: Number(rawBounds.topPx),
          heightPx: Number(rawBounds.heightPx),
          bottomPx: Number(rawBounds.bottomPx),
          scrollsVertically: rawBounds.scrollsVertically === true,
        }
      : null;
    const numericState = [
      camera.startBp,
      camera.endBp,
      camera.widthPx,
      bounds?.topPx,
      bounds?.heightPx,
      bounds?.bottomPx,
      diagnostics?.allocatedHeightPx,
      diagnostics?.contentBottomPx,
    ];
    return {
      ready:
        trackId !== null &&
        bounds !== null &&
        diagnostics !== null &&
        numericState.every((value) => typeof value === 'number' && Number.isFinite(value)),
      trackId,
      camera,
      bounds,
      annotationTopPx: numberOrNull(lane?.overlayLayout?.annotationTop),
      trackScrollTopPx: Number(lane?.overlayLayout?.trackScrollTop ?? 0),
      maxTrackScrollTopPx: Number(lane?.overlayLayout?.maxTrackScrollTop ?? 0),
      hoverPositionBp: numberOrNull(renderState?.hoverPosition),
      positionGuideAcceptsOverview:
        renderer?.hitTestPositionGuideSurface?.(camera.widthPx / 2, 16, renderState) ?? true,
      positionGuideAcceptsTracks:
        renderer?.hitTestPositionGuideSurface?.(camera.widthPx / 2, 40, renderState) ?? true,
      diagnostics,
    };
  });
}

function assertCytobandAcceptance(
  state: CytobandAcceptanceState,
  options: { requireNoInitialOverlap?: boolean } = {}
): void {
  expect(state.ready).toBe(true);
  expect(state.trackId).toBe('cytoband-grch38');
  expect(state.bounds).toEqual({
    topPx: 0,
    heightPx: 32,
    bottomPx: 32,
    scrollsVertically: false,
  });
  const expectedBodyFill = state.diagnostics?.viewportStartBp === null ? '#4338ca' : '#a19ce5';
  expect(state.diagnostics).toMatchObject({
    chromosomeCount: 24,
    allocatedHeightPx: 32,
    contentBottomPx: 32,
    overflowPx: 0,
    labelsFit: true,
    silhouetteChromosomeCount: 24,
    genericContigCount: 0,
    bodyFillCount: 24,
    stripFillColor: expectedBodyFill,
    stripOutlineWidthPx: 0,
    viewportIndicatorColor: 0x4a40d2,
    viewportIndicatorAlpha: 1,
    viewportIndicatorMode: 'silhouette-recolor',
    viewportIndicatorClipHeightPx: 14,
    dividerLineCount: 0,
    visibleLabelCount: 24,
    hiddenLabelCount: 0,
  });
  const diagnostics = state.diagnostics!;
  expect(diagnostics.sourceCytobandCount).toBeGreaterThan(0);
  expect(diagnostics.legacyCytobandFillCount).toBe(0);
  expect(diagnostics.morphology).toHaveLength(24);
  expect(diagnostics.morphology.every(({ kind }) => kind === 'chromosome-silhouette')).toBe(true);
  expect(diagnostics.labelLayouts.map(({ text }) => text)).toEqual([
    ...Array.from({ length: 22 }, (_, index) => String(index + 1)),
    'X',
    'Y',
  ]);
  expect(diagnostics.labelLayouts.every(({ visible }) => visible)).toBe(true);
  for (let index = 0; index < diagnostics.labelLayouts.length; index += 1) {
    const label = diagnostics.labelLayouts[index];
    expect(label.labelLeftPx).not.toBeNull();
    expect(label.labelRightPx).not.toBeNull();
    expect(label.labelLeftPx!).toBeGreaterThan(label.memberLeftPx);
    expect(label.labelRightPx!).toBeLessThan(label.memberRightPx);
    if (index > 0) {
      expect(label.labelLeftPx!).toBeGreaterThan(diagnostics.labelLayouts[index - 1].labelRightPx!);
    }
  }
  expect(diagnostics.morphology[0]?.leftPx).toBeCloseTo(0, 4);
  expect(diagnostics.morphology.at(-1)?.rightPx).toBeCloseTo(state.camera.widthPx, 4);
  for (let index = 0; index < diagnostics.morphology.length; index += 1) {
    const item = diagnostics.morphology[index];
    expect(item.rightPx).toBeGreaterThan(item.leftPx);
    expect(item.centromereStartPx).toBeGreaterThan(item.leftPx);
    expect(item.centromereEndPx).toBeGreaterThan(item.centromereStartPx ?? item.leftPx);
    expect(item.centromereEndPx).toBeLessThan(item.rightPx);
    if (index > 0) {
      expect(item.leftPx).toBeCloseTo(diagnostics.morphology[index - 1].rightPx, 4);
    }
  }
  const visibleStartBp = Math.max(0, state.camera.startBp);
  const visibleEndBp = Math.min(GRCH38_ASSEMBLY_LENGTH_BP, state.camera.endBp);
  const isWholeAssembly = visibleStartBp === 0 && visibleEndBp >= GRCH38_ASSEMBLY_LENGTH_BP - 1;
  if (isWholeAssembly) {
    expect(diagnostics.viewportStartBp).toBeNull();
    expect(diagnostics.viewportEndBp).toBeNull();
    expect(diagnostics.viewportIndicatorLeftPx).toBeNull();
    expect(diagnostics.viewportIndicatorWidthPx).toBeNull();
  } else {
    expect(diagnostics.viewportStartBp).toBeCloseTo(visibleStartBp, 4);
    expect(diagnostics.viewportEndBp).toBeCloseTo(visibleEndBp, 4);
    const expectedLeftPx = (visibleStartBp / GRCH38_ASSEMBLY_LENGTH_BP) * state.camera.widthPx;
    const expectedWidthPx = Math.max(
      2,
      ((visibleEndBp - visibleStartBp) / GRCH38_ASSEMBLY_LENGTH_BP) * state.camera.widthPx
    );
    expect(diagnostics.viewportIndicatorLeftPx).toBeCloseTo(expectedLeftPx, 4);
    expect(diagnostics.viewportIndicatorWidthPx).toBeCloseTo(expectedWidthPx, 4);
  }
  if (options.requireNoInitialOverlap !== false) {
    expect(state.annotationTopPx).not.toBeNull();
    expect(state.annotationTopPx!).toBeGreaterThanOrEqual(state.bounds!.bottomPx);
  }
}

function isPathInsideOrEqual(candidate: string | null, boundary: string): boolean {
  const normalizedCandidate = normalizePath(candidate);
  const normalizedBoundary = normalizePath(boundary);
  return (
    normalizedCandidate === normalizedBoundary ||
    normalizedCandidate.startsWith(`${normalizedBoundary}/`)
  );
}

function normalizePath(value: string | null): string {
  return value?.replace(/\\/g, '/').replace(/\/+$/, '') ?? '';
}

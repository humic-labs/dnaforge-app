// @electron-lane manual: needs the local HG002 BAM under DNAFORGE_E2E_GENOME_ASSETS and WAYPOINT_FULLGENOME_PILEUP_E2E=1
/* eslint-disable @typescript-eslint/no-explicit-any -- renderer diagnostics are untyped runtime globals */
import { expect, test } from '@playwright/test';
import { closeIndexedApp, launchIndexedApp, waitForViewerAlive, type IndexedApp } from './harness';
import { GENOME_ASSETS_ROOT, GENOME_ASSETS_SKIP_REASON } from './fixture-preconditions';

const ENABLED = process.env.WAYPOINT_FULLGENOME_PILEUP_E2E === '1';
const PRESET = process.env.E2E708_PILEUP_PRESET ?? 'assembly-grch38-local-hg002-80x';
const TRACK = 'pileup-genomewide-grch38';
const READ_WINDOW_BP = 4_000;
const FAR_JUMP_BP = 25_000_000;
const ZOOM_OUT_BP = 40_000_000;
const ARRIVE_BUDGET_MS = 8_000;

interface StreamSample {
  viewStart: number | null;
  viewEnd: number | null;
  readWindowCovers: boolean | null;
  readWindowFraction: number | null;
  meshFraction: number | null;
  recordExtentCovers: boolean | null;
  coverageCoveredFraction: number | null;
  coverageRole: string | null;
  coverageBinCount: number | null;
  coverageNonzeroBins: number | null;
  residentSpanBp: number | null;
  sampleCount: number;
  medianReadSpanBp: number | null;
  maxReadSpanBp: number | null;
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function sampleStream(app: IndexedApp): Promise<StreamSample> {
  return app.page.evaluate((trackId) => {
    const renderer = (window as unknown as { __webglRenderer?: any }).__webglRenderer;
    const snap = renderer?.getRendererDebugSnapshot?.() ?? null;
    const diag = snap?.laneContract?.trackDiagnostics?.[trackId] ?? null;
    const model = renderer?.getCurrentPathMapper?.()?.model ?? null;
    const tileDebug = (
      window as unknown as { __tileEngineDebug?: () => any }
    ).__tileEngineDebug?.()?.[trackId];
    const resident = Array.isArray(tileDebug?.residentCoverage) ? tileDebug.residentCoverage : [];
    let residentSpanBp = 0;
    for (const row of resident) {
      const span = Number(row?.endBp) - Number(row?.startBp);
      if (Number.isFinite(span) && span > residentSpanBp) residentSpanBp = span;
    }
    const samples = Array.isArray(diag?.visibleReadSamples) ? diag.visibleReadSamples : [];
    const spans = samples
      .map((sample: { start?: number; end?: number }) => Number(sample.end) - Number(sample.start))
      .filter((span: number) => Number.isFinite(span) && span > 0)
      .sort((a: number, b: number) => a - b);
    const mid = spans.length === 0 ? null : spans[Math.floor(spans.length / 2)];
    return {
      viewStart: model ? Math.round(model.viewStartBp) : null,
      viewEnd: model ? Math.round(model.viewEndBp) : null,
      readWindowCovers: diag?.readSourceWindowCoversViewport ?? null,
      readWindowFraction:
        typeof diag?.readSourceWindowCoverageFraction === 'number'
          ? diag.readSourceWindowCoverageFraction
          : null,
      meshFraction:
        typeof diag?.rowsMeshViewportCoverageFraction === 'number'
          ? diag.rowsMeshViewportCoverageFraction
          : null,
      recordExtentCovers: diag?.recordExtentCoversViewport ?? null,
      coverageCoveredFraction:
        typeof diag?.coverageLodCurrentCoveredFraction === 'number'
          ? diag.coverageLodCurrentCoveredFraction
          : null,
      coverageRole: typeof diag?.coverageLodRole === 'string' ? diag.coverageLodRole : null,
      coverageBinCount:
        typeof diag?.renderedCoverageBinCount === 'number' ? diag.renderedCoverageBinCount : null,
      coverageNonzeroBins:
        typeof diag?.coverageSignalNonzeroBinCount === 'number'
          ? diag.coverageSignalNonzeroBinCount
          : null,
      residentSpanBp,
      sampleCount: samples.length,
      medianReadSpanBp: mid,
      maxReadSpanBp: spans.length ? spans[spans.length - 1] : null,
    };
  }, TRACK);
}

async function jumpTo(app: IndexedApp, start: number, end: number) {
  await app.page.evaluate(
    ({ start, end }) => {
      const bridge = (window as unknown as { __test?: any }).__test?.workspaceViewer;
      bridge?.setViewport?.({ start: Math.round(start), end: Math.round(end) });
      (
        window as unknown as { __webglFireCameraChange?: (kind: string) => void }
      ).__webglFireCameraChange?.('zoom');
    },
    { start, end }
  );
}

test.describe('streaming follows the camera off the opening window', () => {
  test.skip(!ENABLED, 'opt-in: WAYPOINT_FULLGENOME_PILEUP_E2E=1');
  test.skip(!GENOME_ASSETS_ROOT, GENOME_ASSETS_SKIP_REASON);
  test.setTimeout(900_000);

  let ia: IndexedApp | null = null;
  test.afterEach(async () => {
    await closeIndexedApp(ia);
    ia = null;
  });

  test('a dense whole-genome pileup shows reads far from the opening window, and coverage after zoom-out', async () => {
    ia = await launchIndexedApp('streaming-away-from-origin');
    const app = ia;
    await app.page.evaluate(() => {
      (globalThis as { __e2e119ExposePileupRows?: boolean }).__e2e119ExposePileupRows = true;
      (globalThis as { __e2e119MeasurePileupCoverage?: boolean }).__e2e119MeasurePileupCoverage =
        true;
    });
    const applied = await app.page.evaluate(async (preset) => {
      const scenarios = (window as unknown as { __scenarios?: any }).__scenarios;
      if (!scenarios?.applyDevScenarioPreset) return false;
      try {
        await scenarios.applyDevScenarioPreset(preset);
        return true;
      } catch {
        return false;
      }
    }, PRESET);
    expect(applied, `preset ${PRESET} did not apply`).toBe(true);
    expect(await waitForViewerAlive(app.page, 180_000)).toBe(true);

    const origin = await sampleStream(app);
    expect(origin.viewStart, 'opening viewport').not.toBeNull();
    const originCenter = ((origin.viewStart ?? 0) + (origin.viewEnd ?? 0)) / 2;
    const readStart = originCenter - READ_WINDOW_BP / 2;
    await jumpTo(app, readStart, readStart + READ_WINDOW_BP);
    let atReadZoom: StreamSample = origin;
    const readDeadline = Date.now() + 20_000;
    while (Date.now() < readDeadline) {
      atReadZoom = await sampleStream(app);
      if ((atReadZoom.sampleCount ?? 0) >= 5) break;
      await sleep(250);
    }

    const farStart = readStart + FAR_JUMP_BP;
    const jumpedAt = Date.now();
    await jumpTo(app, farStart, farStart + READ_WINDOW_BP);
    let far: StreamSample = atReadZoom;
    let farArrivedMs: number | null = null;
    while (Date.now() - jumpedAt < ARRIVE_BUDGET_MS) {
      far = await sampleStream(app);
      const center = ((far.viewStart ?? 0) + (far.viewEnd ?? 0)) / 2;
      const moved = Math.abs(center - (readStart + READ_WINDOW_BP / 2)) > FAR_JUMP_BP / 2;
      const hasReads = far.sampleCount >= 5 && (far.readWindowFraction ?? 0) >= 0.5;
      if (moved && hasReads) {
        farArrivedMs = Date.now() - jumpedAt;
        break;
      }
      await sleep(200);
    }

    const zoomStart = farStart - ZOOM_OUT_BP / 2;
    await jumpTo(app, zoomStart, zoomStart + ZOOM_OUT_BP);
    let zoomed: StreamSample = far;
    const zoomDeadline = Date.now() + ARRIVE_BUDGET_MS;
    while (Date.now() < zoomDeadline) {
      zoomed = await sampleStream(app);
      const span = (zoomed.viewEnd ?? 0) - (zoomed.viewStart ?? 0);
      if (span > ZOOM_OUT_BP / 2) break;
      await sleep(200);
    }
    await sleep(1500);
    zoomed = await sampleStream(app);

    const report = { origin, atReadZoom, far, farArrivedMs, zoomed };
    console.log(`[STREAM-AWAY] ${JSON.stringify(report)}`);

    expect(
      farArrivedMs,
      `reads did not arrive within ${ARRIVE_BUDGET_MS}ms after a ${FAR_JUMP_BP} bp jump. ${JSON.stringify(far)}`
    ).not.toBeNull();
    expect(
      far.medianReadSpanBp ?? Number.POSITIVE_INFINITY,
      `drawn reads are far longer than a short read: median ${far.medianReadSpanBp} bp, max ${far.maxReadSpanBp} bp`
    ).toBeLessThan(2_000);
    const zoomSpan = (zoomed.viewEnd ?? 0) - (zoomed.viewStart ?? 0);
    expect(
      zoomed.residentSpanBp ?? 0,
      `zoomed-out coverage is still the opening snippet (viewport ${zoomSpan} bp, resident ${zoomed.residentSpanBp} bp)`
    ).toBeGreaterThan(zoomSpan * 0.8);
    expect(
      zoomed.coverageNonzeroBins ?? 0,
      `zoomed-out histogram has no depth (${zoomed.coverageNonzeroBins} nonzero bins of ${zoomed.coverageBinCount})`
    ).toBeGreaterThan(10);
  });
});

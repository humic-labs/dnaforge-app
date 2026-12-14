// @electron-lane manual: needs the local HG002 BAM under DNAFORGE_E2E_GENOME_ASSETS and WAYPOINT_FULLGENOME_PILEUP_E2E=1
/* eslint-disable @typescript-eslint/no-explicit-any -- renderer diagnostics are untyped runtime globals */
import { expect, test } from '@playwright/test';
import { closeIndexedApp, launchIndexedApp, waitForViewerAlive, type IndexedApp } from './harness';
import { GENOME_ASSETS_ROOT, GENOME_ASSETS_SKIP_REASON } from './fixture-preconditions';

const ENABLED = process.env.WAYPOINT_FULLGENOME_PILEUP_E2E === '1';
const PRESET = process.env.E2E708_PILEUP_PRESET ?? 'assembly-grch38-local-hg002-80x';
const TRACK = 'pileup-genomewide-grch38';
const READ_BIN_BP_MAX = 4;
const SETTLE_MS = 8_000;

const LADDER_BP = [4_000, 16_000, 65_536, 1_000_000, 8_000_000, 40_000_000, 4_000];

interface LodFrame {
  spanBp: number;
  viewStart: number | null;
  viewEnd: number | null;
  bpPerPx: number | null;
  expectedLevel: number | null;
  expectedBinBp: number | null;
  expectReads: boolean;
  servedLevel: number | null;
  servedBinBp: number | null;
  coverageRole: string | null;
  coverageNonzeroBins: number | null;
  coverageBinCount: number | null;
  residentSpanBp: number | null;
  readSamples: number;
  medianReadSpanBp: number | null;
  saysNoReads: boolean;
  saysLoading: boolean;
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function readFrame(app: IndexedApp, spanBp: number): Promise<LodFrame> {
  return app.page.evaluate(
    ({ trackId, spanBp, readBinMax }) => {
      const renderer = (window as unknown as { __webglRenderer?: any }).__webglRenderer;
      const snap = renderer?.getRendererDebugSnapshot?.() ?? null;
      const diag = snap?.laneContract?.trackDiagnostics?.[trackId] ?? null;
      const model = renderer?.getCurrentPathMapper?.()?.model ?? null;
      const width = Math.max(1, renderer?.app?.canvas?.clientWidth ?? window.innerWidth);
      const viewStart = model ? Math.round(model.viewStartBp) : null;
      const viewEnd = model ? Math.round(model.viewEndBp) : null;
      const span = viewStart != null && viewEnd != null ? Math.max(1, viewEnd - viewStart) : spanBp;
      const bpPerPx = span / width;
      const expectedLevel =
        bpPerPx > 0 ? Math.max(0, Math.ceil(Math.log(bpPerPx) / Math.log(2))) : null;
      const expectedBinBp = expectedLevel == null ? null : 2 ** expectedLevel;
      const tileDebug = (
        window as unknown as { __tileEngineDebug?: () => Record<string, any> }
      ).__tileEngineDebug?.()?.[trackId];
      const resident = Array.isArray(tileDebug?.residentCoverage) ? tileDebug.residentCoverage : [];
      let residentSpanBp = 0;
      for (const row of resident) {
        const rowSpan = Number(row?.endBp) - Number(row?.startBp);
        if (Number.isFinite(rowSpan) && rowSpan > residentSpanBp) residentSpanBp = rowSpan;
      }
      const samples = Array.isArray(diag?.visibleReadSamples) ? diag.visibleReadSamples : [];
      const readSpans = samples
        .map(
          (sample: { start?: number; end?: number }) => Number(sample.end) - Number(sample.start)
        )
        .filter((n: number) => Number.isFinite(n) && n > 0)
        .sort((a: number, b: number) => a - b);
      const text = document.body.innerText;
      return {
        spanBp,
        viewStart,
        viewEnd,
        bpPerPx,
        expectedLevel,
        expectedBinBp,
        expectReads: expectedBinBp != null && expectedBinBp <= readBinMax,
        servedLevel: typeof diag?.coverageLodLevel === 'number' ? diag.coverageLodLevel : null,
        servedBinBp:
          typeof diag?.coverageLodBinSize === 'number'
            ? diag.coverageLodBinSize
            : typeof diag?.coverageLodSourceBinSize === 'number'
              ? diag.coverageLodSourceBinSize
              : null,
        coverageRole: typeof diag?.coverageLodRole === 'string' ? diag.coverageLodRole : null,
        coverageNonzeroBins:
          typeof diag?.coverageSignalNonzeroBinCount === 'number'
            ? diag.coverageSignalNonzeroBinCount
            : null,
        coverageBinCount:
          typeof diag?.renderedCoverageBinCount === 'number' ? diag.renderedCoverageBinCount : null,
        residentSpanBp,
        readSamples: samples.length,
        medianReadSpanBp: readSpans.length ? readSpans[Math.floor(readSpans.length / 2)] : null,
        saysNoReads: text.includes('No aligned reads'),
        saysLoading: text.includes('Still loading'),
      };
    },
    { trackId: TRACK, spanBp, readBinMax: READ_BIN_BP_MAX }
  );
}

async function jump(app: IndexedApp, start: number, end: number) {
  await app.page.evaluate(
    ({ start, end }) => {
      (window as unknown as { __test?: any }).__test?.workspaceViewer?.setViewport?.({
        start: Math.round(start),
        end: Math.round(end),
      });
      (
        window as unknown as { __webglFireCameraChange?: (kind: string) => void }
      ).__webglFireCameraChange?.('zoom');
    },
    { start, end }
  );
}

test.describe('LOD pixels agree with the level that should be served', () => {
  test.skip(!ENABLED, 'opt-in: WAYPOINT_FULLGENOME_PILEUP_E2E=1');
  test.skip(!GENOME_ASSETS_ROOT, GENOME_ASSETS_SKIP_REASON);
  test.setTimeout(900_000);

  let ia: IndexedApp | null = null;
  test.afterEach(async () => {
    await closeIndexedApp(ia);
    ia = null;
  });

  test('zoom ladder on HG002: served LOD and painted pixels match the camera', async () => {
    ia = await launchIndexedApp('lod-pixel-audit');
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

    const origin = await readFrame(app, 0);
    const center = ((origin.viewStart ?? 0) + (origin.viewEnd ?? 0)) / 2;
    const frames: LodFrame[] = [];
    const problems: string[] = [];

    for (const span of LADDER_BP) {
      const start = center - span / 2;
      await jump(app, start, start + span);
      const deadline = Date.now() + SETTLE_MS;
      let frame = await readFrame(app, span);
      while (Date.now() < deadline) {
        frame = await readFrame(app, span);
        const viewSpan = (frame.viewEnd ?? 0) - (frame.viewStart ?? 0);
        const cameraArrived = viewSpan > span * 0.5 && viewSpan < span * 2;
        const readsOk = !frame.expectReads || frame.readSamples >= 20;
        const coverageOk =
          frame.expectReads ||
          ((frame.coverageNonzeroBins ?? 0) > 10 && (frame.residentSpanBp ?? 0) > viewSpan * 0.5);
        if (cameraArrived && readsOk && coverageOk) break;
        await sleep(250);
      }
      frames.push(frame);
      const viewSpan = (frame.viewEnd ?? 0) - (frame.viewStart ?? 0);
      const tooCoarse =
        frame.expectedBinBp != null &&
        frame.servedBinBp != null &&
        frame.servedBinBp > frame.expectedBinBp * 2;
      if (tooCoarse) {
        problems.push(
          `${span} bp: served ${frame.servedBinBp} bp/bin, screen wants ${frame.expectedBinBp}`
        );
      }
      if (frame.expectReads && frame.readSamples < 20 && (frame.coverageNonzeroBins ?? 0) > 0) {
        problems.push(
          `${span} bp: overview still has coverage (${frame.coverageNonzeroBins} bins) but only ${frame.readSamples} reads are drawn`
        );
      }
      if (frame.expectReads && frame.saysNoReads && (frame.coverageNonzeroBins ?? 0) > 0) {
        problems.push(`${span} bp: "no aligned reads" is on screen while coverage still has depth`);
      }
      if (
        !frame.expectReads &&
        viewSpan > 100_000 &&
        ((frame.coverageNonzeroBins ?? 0) < 10 || (frame.residentSpanBp ?? 0) < viewSpan * 0.5)
      ) {
        problems.push(
          `${span} bp: zoomed-out coverage is missing or only a snippet (nonzero ${frame.coverageNonzeroBins}, resident ${frame.residentSpanBp} bp, view ${viewSpan} bp)`
        );
      }
    }

    console.log(`[LOD-AUDIT]\n${JSON.stringify(frames, null, 2)}`);
    expect(problems, problems.join('\n')).toEqual([]);
  });
});

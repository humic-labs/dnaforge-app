import { expect, type Page } from '@playwright/test';
import type { DesktopTestWindow } from './desktop-test-window';

export type ZoomMotionPoint = { x: number; y: number; bp: number };
export type ZoomMotionSample = {
  t: number;
  bp: number | null;
  pinnedBp: number;
  drift: number;
  charWidth: number;
  cpr: number;
  topBp: number;
  predictedTopBp: number | null;
  scrollTop: number;
  targetCpr: number | null;
  capacity: number | null;
  forecastDirection: -1 | 1 | null;
  trackForecastActive: boolean;
  lineIndex: number | null;
  paintedSequenceY: number | null;
  zooming: boolean;
  presentationPending: boolean;
  submittedLayoutMatches: boolean;
  bandY: number | null;
  stripe: number | null;
  rowCount: number;
  anchorYDrift: number;
  annotationBandHeight: number | null;
  naturalAnnotationBandHeight: number | null;
  rulerOffset: number | null;
  rowHeight: number | null;
  annotationSegments: Array<{
    key: string;
    slot: number;
    visibleStart: number;
    visibleEnd: number;
    xStart: number;
    xEnd: number;
    xCenter: number;
  }>;
  neighborBands: Array<{ y: number; stripe: number } | null>;
  distalBands: Array<{
    slot: number;
    y: number;
    height: number;
    gap: number;
    stripeHeight: number;
    stripeInset: number;
    stripeTopOffset: number;
    naturalHeight: number;
    startPos: number;
    endPos: number;
    lanes: number;
    cdsLanes: number;
    annotationBand: number;
    naturalBands: number[] | null;
    paintedBands: number[] | null;
    stripe: number;
  }>;
  neighborBaseXs: Array<{
    bp: number;
    x: number;
    rowIndex: number;
    rowStart: number;
    xOffset: number;
  } | null>;
  drawTime: number;
  paintMatchesState: boolean;
  paintMismatch?: Record<string, unknown>;
  vertices: number;
  missingViewportRows: number;
  outsideViewportRows: number;
  anchorCommits: Array<{
    t: number;
    zoomLevel: number;
    prevScrollTop: number;
    targetScrollTop: number;
    wrote: boolean;
  }>;
  releaseCommits: Array<Record<string, number | boolean | null>>;
};
export type ZoomMotionReceipt = {
  point: ZoomMotionPoint;
  samples: ZoomMotionSample[];
  inputEnd: number;
  lastZoomWheelAt: number;
  commits: number;
  wheelEvents: number;
  abandons: number;
  liveDraws: number;
  liveZooms: number;
  maxDrift: number;
  maxBandStep: number;
  maxRowPitchStep: number;
  stripeChanges: number;
  maxAnchorYDrift: number;
  stalePaints: number;
  emptyPaints: number;
  maxRows: number;
  missingViewportRows: number;
  outsideViewportRows: number;
  anchorCaptures: Array<{
    t: number;
    bp: number;
    cursorYViewport: number;
    sequenceProgress: number | null;
    trackPoint: { band: number; progress: number } | null;
    edgePoint: { edge: 'start' | 'end'; offsetPx: number } | null;
  }>;
};

export async function recordZoomMotion(
  page: Page,
  drive: (point: ZoomMotionPoint) => Promise<void>,
  options: {
    anchorBp?: number;
    settleMs?: number;
    centerControl?: boolean;
    waitForPresentation?: boolean;
  } = {}
): Promise<ZoomMotionReceipt> {
  const point = await page.evaluate(async ({ anchorBp, centerControl }) => {
    const w = window as unknown as DesktopTestWindow;
    w.__canvasDrawnRowDiagnostics = true;
    w.__enableDiag = true;
    w.__diag?.enable();
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]')!;

    sc.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
    let g = w.__sequenceViewerDiagnostics.layoutGeometry();
    const rect = sc.getBoundingClientRect();
    const circularDistance = (bp: number, start: number) =>
      (((bp - start) % g.summary.seqLength) + g.summary.seqLength) % g.summary.seqLength;

    const inset = anchorBp === undefined ? 20 : 0;
    const candidates = () =>
      g.rows
        .filter((row: any) => {
          const y = row.paintedTracks.sequenceY + row.paintedSequenceHeight / 2 - sc.scrollTop;
          return (
            y > inset &&
            y < sc.clientHeight - inset &&
            (anchorBp === undefined ||
              circularDistance(anchorBp, row.startPos) <
                (g.summary.isCircular ? g.summary.cpr : row.endPos - row.startPos))
          );
        })
        .sort(
          (a: any, b: any) =>
            Math.abs(
              a.paintedTracks.sequenceY +
                a.paintedSequenceHeight / 2 -
                sc.scrollTop -
                sc.clientHeight / 2
            ) -
            Math.abs(
              b.paintedTracks.sequenceY +
                b.paintedSequenceHeight / 2 -
                sc.scrollTop -
                sc.clientHeight / 2
            )
        );
    let row = candidates()[0];

    const readyUntil = performance.now() + 15_000;
    while (!row && performance.now() < readyUntil) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      g = w.__sequenceViewerDiagnostics.layoutGeometry();
      row = candidates()[0];
    }
    if (!row)
      throw Error(
        'No visible nucleotide row for the requested screen anchor: ' +
          JSON.stringify({
            anchorBp,
            scrollTop: sc.scrollTop,
            clientHeight: sc.clientHeight,
            cpr: g.summary.cpr,
            rows: g.rows.map(
              (visibleRow: {
                startPos: number;
                endPos: number;
                paintedTracks: { sequenceY: number };
                paintedSequenceHeight: number;
              }) => ({
                start: visibleRow.startPos,
                end: visibleRow.endPos,
                sequenceY: visibleRow.paintedTracks.sequenceY,
                sequenceHeight: visibleRow.paintedSequenceHeight,
              })
            ),
          })
      );
    const column =
      anchorBp === undefined
        ? Math.min(
            Math.round(g.summary.cpr * 0.43),
            (g.summary.isCircular ? g.summary.cpr : row.endPos - row.startPos) - 1
          )
        : circularDistance(anchorBp, row.startPos);

    const x = centerControl
      ? rect.left + sc.clientWidth / 2
      : Math.floor(
          rect.left + g.config.marginLeft + (row.xOffset ?? 0) + column * g.config.charWidth
        );
    const dnaCenterY =
      rect.top + row.paintedTracks.sequenceY + row.paintedSequenceHeight / 2 - sc.scrollTop;
    const y = centerControl ? dnaCenterY : Math.floor(dnaCenterY);
    const bp = w.__harnessAnchor.zoomBpAt(x, y);
    if (bp === null) throw Error('The starting screen point has no base');
    const neighborBaseBps = [-2, -1, 1, 2].map((offset) => {
      const neighbor = g.rows.find((line: any) => line.lineIndex === row.lineIndex + offset);
      return neighbor
        ? (neighbor.startPos + Math.floor(g.summary.cpr / 2)) % g.summary.seqLength
        : null;
    });
    w.__zoomPerf = { samples: [], logThresholdMs: Infinity };
    let sequenceProgress =
      (y - rect.top - row.paintedTracks.sequenceY + sc.scrollTop) / row.paintedSequenceHeight;
    let anchorY = y - rect.top;
    let anchorCaptured = centerControl === true;
    let previousBand = new Set<number>();
    const motion = {
      point: { x, y, bp },
      samples: [] as any[],
      started: performance.now(),
      stopped: false,
      inputEnd: Infinity,
      lastZoomWheelAt: null as number | null,
      wheelEvents: 0,
      raf: 0,
    };

    const captureWheelPoint = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      motion.wheelEvents++;
      motion.lastZoomWheelAt = performance.now() - motion.started;
      if (anchorCaptured) return;
      const current = w.__sequenceViewerDiagnostics.layoutGeometry();
      anchorY = event.clientY - sc.getBoundingClientRect().top;
      const atInput = current.rows
        .filter(
          (line: any) =>
            circularDistance(bp, line.startPos) <
            (current.summary.isCircular ? current.summary.cpr : line.endPos - line.startPos)
        )
        .sort(
          (a: any, b: any) =>
            Math.abs(
              a.paintedTracks.sequenceY +
                a.paintedSequenceHeight * sequenceProgress -
                sc.scrollTop -
                anchorY
            ) -
            Math.abs(
              b.paintedTracks.sequenceY +
                b.paintedSequenceHeight * sequenceProgress -
                sc.scrollTop -
                anchorY
            )
        )[0];
      if (!atInput) throw Error('No presented DNA row at native zoom input');
      sequenceProgress =
        (anchorY - atInput.paintedTracks.sequenceY + sc.scrollTop) / atInput.paintedSequenceHeight;
      anchorCaptured = true;
    };
    window.addEventListener('wheel', captureWheelPoint, { capture: true });
    Object.assign(motion, {
      dispose: () => window.removeEventListener('wheel', captureWheelPoint, { capture: true }),
    });
    w.__wrappedZoomMotion = motion;
    const tick = () => {
      if (motion.stopped) return;
      const geom = w.__sequenceViewerDiagnostics.layoutGeometry();

      const capture = (w.__zoomPerf?.anchorCaptures ?? []).at(-1);
      const currentProgress =
        capture?.bp === bp && capture.sequenceProgress !== null
          ? capture.sequenceProgress
          : sequenceProgress;
      const currentAnchorY = capture?.bp === bp ? capture.cursorYViewport : anchorY;
      const bpNow = w.__harnessAnchor.zoomBpAt(x, y);
      const absolute = bpNow === null ? Infinity : Math.abs(bpNow - bp);
      const drift = geom.summary.isCircular
        ? Math.min(absolute, geom.summary.seqLength - absolute)
        : absolute;
      const matching = geom.rows
        .filter(
          (line: any) =>
            circularDistance(bp, line.startPos) <
            (geom.summary.isCircular ? geom.summary.cpr : line.endPos - line.startPos)
        )
        .sort(
          (a: any, b: any) =>
            Math.abs(
              a.paintedTracks.sequenceY +
                a.paintedSequenceHeight * currentProgress -
                sc.scrollTop -
                currentAnchorY
            ) -
            Math.abs(
              b.paintedTracks.sequenceY +
                b.paintedSequenceHeight * currentProgress -
                sc.scrollTop -
                currentAnchorY
            )
        )[0];
      const capturedTrackY = (() => {
        if (!matching) return null;
        if (capture?.bp !== bp || capture.sequenceProgress !== null)
          return (
            matching.paintedTracks.sequenceY + matching.paintedSequenceHeight * currentProgress
          );
        const bands = matching.paintedBands;
        if (!bands) return null;
        if (capture.edgePoint)
          return (
            matching.y +
            (capture.edgePoint.edge === 'start' ? 0 : bands[bands.length - 1]) +
            capture.edgePoint.offsetPx
          );
        const trackPoint = capture.trackPoint;
        return trackPoint && trackPoint.band >= 0 && trackPoint.band < bands.length - 1
          ? matching.y +
              bands[trackPoint.band] +
              (bands[trackPoint.band + 1] - bands[trackPoint.band]) * trackPoint.progress
          : null;
      })();
      const frame = w.__canvasLastDrawnFrame;
      const anchorState = w.__sequenceViewerDiagnostics.viewportAnchor();
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-main"]'
      )!;
      const summary = geom.summary,
        offsets = summary.rowYOffsets;
      const vpTop = sc.scrollTop - 100,
        vpBottom = sc.scrollTop + sc.clientHeight + 100;
      let lo = 0,
        hi = summary.totalRows;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsets[mid] + summary.rowHeights[mid] < vpTop) lo = mid + 1;
        else hi = mid;
      }
      const expected = new Set<number>();
      for (let index = lo; index < summary.totalRows && offsets[index] <= vpBottom; index++) {
        if (offsets[index] + summary.rowHeights[index] >= vpTop) expected.add(index);
      }
      const drawn = new Set<number>((frame?.rows ?? []).map((row: any) => row.index));
      const visible = new Set(
        [...expected].filter(
          (index) =>
            offsets[index] + summary.rowHeights[index] > sc.scrollTop &&
            offsets[index] < sc.scrollTop + sc.clientHeight
        )
      );
      const priorBand = previousBand;
      previousBand = expected;
      const distalBands = matching
        ? geom.rows.flatMap((line: any) => {
            const slot = line.lineIndex - matching.lineIndex;
            const y = line.y - sc.scrollTop + (line.stripeTopOffsetPx ?? 0);
            const height = summary.rowHeights[line.lineIndex];
            return y + height >= 0 && y <= sc.clientHeight
              ? [
                  {
                    slot,
                    y,
                    height,
                    gap:
                      summary.rowYOffsets[line.lineIndex + 1] -
                      summary.rowYOffsets[line.lineIndex] -
                      height,
                    stripeHeight: height - (line.stripeInsetPx ?? 0),
                    stripeInset: line.stripeInsetPx ?? 0,
                    stripeTopOffset: line.stripeTopOffsetPx ?? 0,
                    naturalHeight: line.naturalHeight ?? height,
                    startPos: line.startPos,
                    endPos: line.endPos,
                    lanes: line.annotationLaneCount,
                    cdsLanes: line.translationLaneCount ?? 0,
                    annotationBand: line.paintedTracks.translationY - line.y,
                    naturalBands: line.trackMorph?.natural ?? null,
                    paintedBands: line.trackMorph?.painted ?? null,
                    stripe: Math.abs((line.lineIndex + (geom.config.rowBackgroundOffset ?? 0)) % 2),
                  },
                ]
              : [];
          })
        : [];
      const paintMatchesState =
        !!frame &&
        Math.abs(canvas.getBoundingClientRect().top - sc.getBoundingClientRect().top) <= 0.5 &&
        frame.charWidth === geom.config.charWidth &&
        frame.cpr === geom.summary.cpr &&
        frame.topBp === geom.summary.topBp &&
        Math.abs(frame.scrollTop - sc.scrollTop) <= 0.5 &&
        frame.rowBackgroundOffset === (geom.config.rowBackgroundOffset ?? 0) &&
        frame.rows?.length > 0 &&
        frame.rows.every((painted: any) => {
          const row = geom.rows.find((row: any) => row.lineIndex === painted.index);
          return (
            !!row &&
            Math.abs(painted.y - (row.y - sc.scrollTop)) <= 0.5 &&
            Math.abs(painted.xOffset - (row.xOffset ?? 0)) < 0.001 &&
            Math.abs(painted.sequenceY - (row.paintedTracks.sequenceY - sc.scrollTop)) <= 0.5 &&
            Math.abs(painted.sequenceHeight - row.paintedSequenceHeight) < 0.001
          );
        });
      motion.samples.push({
        t: performance.now() - motion.started,
        bp: bpNow,
        pinnedBp: Math.round(
          (x - sc.getBoundingClientRect().left - geom.config.marginLeft) / geom.config.charWidth
        ),
        drift,
        charWidth: geom.config.charWidth,
        cpr: geom.summary.cpr,
        topBp: geom.summary.topBp,
        predictedTopBp: geom.config.predictedTopBp ?? null,
        scrollTop: sc.scrollTop,
        targetCpr: geom.config.wrapPreviewTargetCpr ?? null,
        capacity: geom.config.wrapCapacity ?? null,
        forecastDirection: geom.config.wrapForecastDirection ?? null,
        trackForecastActive: geom.config.wrapTrackForecast !== false,
        lineIndex: matching?.lineIndex ?? null,
        paintedSequenceY: matching?.paintedTracks.sequenceY ?? null,
        zooming: !!anchorState.zooming,
        presentationPending: !!anchorState.presentationPending,
        submittedLayoutMatches: anchorState.ackMatchesDisplayedLayout === true,
        anchorYDrift: !anchorCaptured
          ? 0
          : capturedTrackY === null
            ? Infinity
            : Math.abs(capturedTrackY - sc.scrollTop - currentAnchorY),
        bandY: matching ? matching.y - sc.scrollTop : null,
        annotationBandHeight: matching ? matching.paintedTracks.translationY - matching.y : null,
        naturalAnnotationBandHeight: matching ? matching.tracks.translationY - matching.y : null,
        rulerOffset: matching ? matching.paintedTracks.rulerY - matching.y : null,
        rowHeight: matching ? summary.rowHeights[matching.lineIndex] : null,
        annotationSegments: matching
          ? w.__sequenceViewerDiagnostics.annotationGeometry().map((segment: any) => ({
              ...segment,
              slot: segment.lineIndex - matching.lineIndex,
            }))
          : [],
        stripe: matching
          ? Math.abs((matching.lineIndex + (geom.config.rowBackgroundOffset ?? 0)) % 2)
          : null,
        neighborBands: [-2, -1, 0, 1, 2].map((offset) => {
          const row =
            matching && geom.rows.find((r: any) => r.lineIndex === matching.lineIndex + offset);
          return row
            ? {
                y: row.y - sc.scrollTop + (row.stripeTopOffsetPx ?? 0),
                stripe: Math.abs((row.lineIndex + (geom.config.rowBackgroundOffset ?? 0)) % 2),
              }
            : null;
        }),
        distalBands,
        neighborBaseXs: [-2, -1, 1, 2].map((offset, index) => {
          const markerBp = neighborBaseBps[index];
          const line =
            matching && geom.rows.find((r: any) => r.lineIndex === matching.lineIndex + offset);
          if (markerBp === null || !line) return null;
          const column = circularDistance(markerBp, line.startPos);
          if (column >= geom.summary.cpr) return null;
          return {
            bp: markerBp,
            x: geom.config.marginLeft + (line.xOffset ?? 0) + column * geom.config.charWidth,
            rowIndex: line.lineIndex,
            rowStart: line.startPos,
            xOffset: line.xOffset ?? 0,
          };
        }),
        rowCount: w.__canvasLastDrawnRows?.rows?.length ?? 0,
        drawTime: frame?.t ?? 0,
        paintMatchesState,
        ...(!paintMatchesState
          ? {
              paintMismatch: {
                canvasTopDelta: canvas.getBoundingClientRect().top - sc.getBoundingClientRect().top,
                frameCharWidth: frame?.charWidth,
                layoutCharWidth: geom.config.charWidth,
                frameCpr: frame?.cpr,
                layoutCpr: geom.summary.cpr,
                frameTopBp: frame?.topBp,
                layoutTopBp: geom.summary.topBp,
                frameScrollTop: frame?.scrollTop,
                layoutScrollTop: sc.scrollTop,
                frameRowBackgroundOffset: frame?.rowBackgroundOffset,
                layoutRowBackgroundOffset: geom.config.rowBackgroundOffset ?? 0,
                rowDifferences: (frame?.rows ?? []).map((painted: any) => {
                  const row = geom.rows.find((item: any) => item.lineIndex === painted.index);
                  return {
                    index: painted.index,
                    missing: !row,
                    y: row ? painted.y - (row.y - sc.scrollTop) : null,
                    xOffset: row ? painted.xOffset - (row.xOffset ?? 0) : null,
                    sequenceY: row
                      ? painted.sequenceY - (row.paintedTracks.sequenceY - sc.scrollTop)
                      : null,
                    sequenceHeight: row ? painted.sequenceHeight - row.paintedSequenceHeight : null,
                  };
                }),
              },
            }
          : {}),
        vertices: Number(canvas.dataset.gpuVertices ?? 0),
        missingViewportRows: [...expected].filter(
          (index) =>
            !drawn.has(index) &&
            (visible.has(index) || (!anchorState.presentationPending && priorBand.has(index)))
        ).length,
        outsideViewportRows: anchorState.presentationPending
          ? 0
          : [...drawn].filter((index) => !expected.has(index) && !priorBand.has(index)).length,
      });
      motion.raf = requestAnimationFrame(tick);
    };
    motion.raf = requestAnimationFrame(tick);
    return motion.point;
  }, options);
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__wrappedZoomMotion?.samples.length > 0
  );
  await drive(point);
  await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    w.__wrappedZoomMotion.inputEnd = performance.now() - w.__wrappedZoomMotion.started;
  });

  await page.waitForFunction((observationMs) => {
    const motion = (window as unknown as DesktopTestWindow).__wrappedZoomMotion;
    return motion?.samples.at(-1)?.t >= motion.inputEnd + observationMs;
  }, options.settleMs ?? 450);
  if (options.waitForPresentation) {
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const state = (
              window as unknown as DesktopTestWindow
            ).__sequenceViewerDiagnostics.viewportAnchor();
            return !state.zooming && !state.presentationPending;
          }),
        { timeout: 15_000 }
      )
      .toBe(true);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
  }
  return page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow,
      motion = w.__wrappedZoomMotion;
    motion.stopped = true;
    motion.dispose();
    cancelAnimationFrame(motion.raf);
    const samples = motion.samples as ZoomMotionSample[];
    const live = samples.filter((s) => s.t < motion.inputEnd);
    const steps = samples.slice(1).flatMap((s, i) =>
      s.neighborBands.map((band, j) => {
        const previous = samples[i].neighborBands[j];
        return band && previous ? Math.abs(band.y - previous.y) : 0;
      })
    );
    const rowPitchSteps = samples.slice(1).flatMap((sample, i) =>
      sample.neighborBands.slice(1).map((band, j) => {
        const previousBand = sample.neighborBands[j];
        const prior = samples[i].neighborBands;
        const priorBand = prior[j + 1];
        const priorPrevious = prior[j];
        return band && previousBand && priorBand && priorPrevious
          ? Math.abs(band.y - previousBand.y - (priorBand.y - priorPrevious.y))
          : 0;
      })
    );
    return {
      point: motion.point,
      samples,
      inputEnd: motion.inputEnd,
      lastZoomWheelAt: motion.lastZoomWheelAt ?? motion.inputEnd,
      commits: w.__zoomPerf?.commitFlushes?.length ?? 0,
      wheelEvents: motion.wheelEvents,
      abandons: w.__zoomPerf?.anchorAbandons?.length ?? 0,
      liveDraws: new Set(live.map((s) => s.drawTime)).size,
      liveZooms: new Set(live.map((s) => s.charWidth)).size,
      maxDrift: Math.max(...samples.map((s) => s.drift)),
      maxAnchorYDrift: Math.max(...samples.map((s) => s.anchorYDrift)),
      maxBandStep: Math.max(...steps),
      maxRowPitchStep: Math.max(...rowPitchSteps),
      stripeChanges: samples
        .slice(1)
        .filter(
          (s, i) =>
            s.stripe !== samples[i].stripe ||
            s.neighborBands.some(
              (band, j) =>
                band &&
                samples[i].neighborBands[j] &&
                band.stripe !== samples[i].neighborBands[j]!.stripe
            )
        ).length,
      stalePaints: samples.filter((s) => !s.paintMatchesState).length,
      emptyPaints: samples.filter((s) => s.vertices === 0 || s.rowCount === 0).length,
      maxRows: Math.max(...samples.map((s) => s.rowCount)),
      missingViewportRows: Math.max(...samples.map((s) => s.missingViewportRows)),
      outsideViewportRows: Math.max(...samples.map((s) => s.outsideViewportRows)),
      anchorCommits: w.__zoomPerf?.commits ?? [],
      releaseCommits: w.__zoomPerf?.releasedAnchors ?? [],
      anchorCaptures: w.__zoomPerf?.anchorCaptures ?? [],
    };
  });
}

export function assertSettledTrackAccommodation(
  receipt: ZoomMotionReceipt,
  maxDurationMs?: number
): void {
  const final = receipt.samples.at(-1)!;
  expect(final.trackForecastActive, 'idle width must not retain future track space').toBe(false);
  expect(final.presentationPending, 'the final pose must finish').toBe(false);
  for (const row of final.distalBands) {
    expect(row.stripeInset, `row ${row.slot} finishes its background height`).toBeCloseTo(0, 4);
    expect(row.stripeTopOffset, `row ${row.slot} finishes its background position`).toBeCloseTo(
      0,
      4
    );
  }

  for (const sample of receipt.samples)
    for (const row of sample.distalBands) {
      if (!row.naturalBands || !row.paintedBands) continue;
      for (const band of [0, 1, 2, 3, 4, 8])
        expect(
          row.paintedBands[band + 1] - row.paintedBands[band],
          `row ${row.slot}, band ${band} retains current content`
        ).toBeGreaterThanOrEqual(row.naturalBands[band + 1] - row.naturalBands[band] - 0.00001);
    }
  if (maxDurationMs === undefined) return;
  let lastTarget = receipt.samples[0].t;
  let lastMovement = receipt.samples[0].t;
  for (let i = 1; i < receipt.samples.length; i++) {
    const sample = receipt.samples[i],
      previous = receipt.samples[i - 1];
    if (
      sample.charWidth !== previous.charWidth ||
      sample.cpr !== previous.cpr ||
      sample.topBp !== previous.topBp ||
      sample.trackForecastActive !== previous.trackForecastActive
    )
      lastTarget = sample.t;
    if (
      sample.distalBands.some((row) => {
        const before = previous.distalBands.find((prior) => prior.slot === row.slot);
        return (
          before &&
          Math.max(
            Math.abs(row.height - before.height),
            Math.abs(row.gap - before.gap),
            Math.abs(row.stripeHeight - before.stripeHeight),
            Math.abs(row.stripeTopOffset - before.stripeTopOffset)
          ) > 0.01
        );
      })
    )
      lastMovement = sample.t;
  }
  expect(
    lastMovement - lastTarget,
    'all vertical track accommodation finishes within the short deadline'
  ).toBeLessThanOrEqual(maxDurationMs);
}

export function assertStableZoomMotion(
  receipt: ZoomMotionReceipt,
  maxAnchorYDrift = 1.25,
  origin: 'anchored' | 'pinned-first-row-at-top' = 'anchored'
): void {
  expect(receipt.samples.length).toBeGreaterThan(12);
  expect(receipt.liveZooms, 'zoom must change while the gesture is held').toBeGreaterThan(5);
  expect(receipt.liveDraws, 'GPU frames must arrive during input').toBeGreaterThanOrEqual(
    receipt.liveZooms
  );
  if (origin === 'anchored') {
    expect(receipt.maxDrift, 'every sampled frame keeps the captured base under the pointer').toBe(
      0
    );
    expect(
      receipt.maxAnchorYDrift,
      'the exact nucleotide track point stays on its screen pixel'
    ).toBeLessThanOrEqual(maxAnchorYDrift);
  } else {
    const restBandY = receipt.samples[0].bandY;
    for (const sample of receipt.samples) {
      expect(sample.topBp, 'base 1 starts the first row on every frame').toBe(0);
      expect(sample.scrollTop, 'the view stays at the top scroll boundary').toBe(0);
      expect(sample.bandY, 'no space opens above the first row').toBe(restBandY);
      expect(sample.bp, 'the pointer drifts only as far as base 1 at the left margin forces').toBe(
        sample.pinnedBp
      );
    }
  }
  assertSettledTrackAccommodation(receipt, 65);
  expect(receipt.stripeChanges, 'the captured gray/white stripe must keep its identity').toBe(0);
  expect(receipt.stalePaints, 'submitted geometry must match the anchored state').toBe(0);
  expect(receipt.emptyPaints, 'no blank GPU frame during input or settling').toBe(0);
  expect(receipt.missingViewportRows, 'every viewport row is submitted to the GPU').toBe(0);
  expect(receipt.outsideViewportRows, 'no offscreen rows beyond the drawing overscan').toBe(0);
  expect(receipt.maxRows, 'drawing stays bounded to the viewport').toBeLessThan(32);
  expect(receipt.abandons, 'the anchor may never time out').toBe(0);
}

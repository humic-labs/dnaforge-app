import type { Page } from '@playwright/test';
import { PerfTrace } from '../electron-perf/cdp';
import { extractFrames } from '../electron-perf/frame-extractor';
import type { DesktopTestWindow } from './desktop-test-window';

export interface SequenceFrameSample {
  t: number;
  zoom: number | null;
  cpr: number | null;
  scrollTop: number;
  centerBp: number | null;
  drawT: number | null;
  drawScrollTop: number | null;
  drawRows: number;
  vertices: number;
  layoutVersion: number | null;
  backingWidth: number;
  backingHeight: number;
}

export interface SequenceFrameTrace {
  frames: SequenceFrameSample[];
  wheels: Array<{ t: number; deltaY: number; zoom: boolean }>;
  longTasks: Array<{ t: number; duration: number }>;
  compositorTraced: boolean;
  compositor: ReturnType<typeof extractFrames>;
  layout: Array<Record<string, unknown>>;
  morph: Array<Record<string, unknown>>;
  viewerRenders: Array<Record<string, unknown>>;
  drawEvents: Array<Record<string, unknown>>;
  workerEvents: Array<Record<string, unknown>>;
  scrollEvents: Array<Record<string, unknown>>;
}

export async function recordSequenceFrameTrace(
  page: Page,
  drive: () => Promise<void>,
  options: { compositorTrace?: boolean } = {}
): Promise<SequenceFrameTrace> {
  await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="sequence-canvas-main"]'
    );
    if (!sc || !canvas) throw Error('The native sequence viewport is not mounted');
    w.__diag?.enable();
    w.__diag?.clear();
    w.__zoomPerf = { samples: [], logThresholdMs: Infinity };
    const trace = {
      frames: [] as SequenceFrameSample[],
      wheels: [] as Array<{ t: number; deltaY: number; zoom: boolean }>,
      longTasks: [] as Array<{ t: number; duration: number }>,
      active: true,
      raf: 0,
      observer: null as PerformanceObserver | null,
      onWheel: (event: WheelEvent) => {
        trace.wheels.push({
          t: performance.now(),
          deltaY: event.deltaY,
          zoom: event.ctrlKey || event.metaKey,
        });
      },
    };
    try {
      trace.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          trace.longTasks.push({ t: entry.startTime, duration: entry.duration });
      });
      trace.observer.observe({ entryTypes: ['longtask'] });
    } catch {
      trace.observer = null;
    }
    const tick = (t: number) => {
      if (!trace.active) return;
      trace.raf = requestAnimationFrame(tick);
      setTimeout(() => {
        if (!trace.active) return;
        const content = w.__canvasContentReport;
        const draw = w.__canvasLastDrawnFrame;
        const viewport = w.__sequenceViewerDiagnostics?.viewportAnchor?.();
        trace.frames.push({
          t,
          zoom: typeof content?.zoomLevel === 'number' ? content.zoomLevel : null,
          cpr: typeof draw?.cpr === 'number' ? draw.cpr : null,
          scrollTop: sc.scrollTop,
          centerBp: typeof viewport?.centerBp === 'number' ? viewport.centerBp : null,
          drawT: typeof draw?.t === 'number' ? draw.t : null,
          drawScrollTop: typeof draw?.scrollTop === 'number' ? draw.scrollTop : null,
          drawRows: draw?.rows?.length ?? 0,
          vertices: Number(canvas.dataset.gpuVertices ?? 0),
          layoutVersion: typeof content?.layoutVersion === 'number' ? content.layoutVersion : null,
          backingWidth: canvas.width,
          backingHeight: canvas.height,
        });
      }, 0);
    };
    window.addEventListener('wheel', trace.onWheel, { capture: true });
    trace.raf = requestAnimationFrame(tick);
    w.__sequenceFrameTrace = trace;
  });
  const compositorTrace = options.compositorTrace ? new PerfTrace(page) : null;
  await compositorTrace?.start();
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__sequenceFrameTrace?.frames.length > 0
  );
  await drive();
  const observationEnd = await page.evaluate(() => performance.now() + 300);
  await page.waitForFunction(
    (end) => (window as unknown as DesktopTestWindow).__sequenceFrameTrace?.frames.at(-1)?.t >= end,
    observationEnd
  );
  const compositor = extractFrames(compositorTrace ? await compositorTrace.stop() : []);
  const browser = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    const trace = w.__sequenceFrameTrace;
    trace.active = false;
    cancelAnimationFrame(trace.raf);
    window.removeEventListener('wheel', trace.onWheel, { capture: true });
    trace.observer?.disconnect();
    w.__sequenceFrameTrace = null;
    const first = trace.wheels[0]?.t ?? -Infinity;
    const last = trace.wheels.at(-1)?.t ?? Infinity;
    return {
      frames: trace.frames,
      wheels: trace.wheels,
      longTasks: trace.longTasks,
      layout: (w.__zoomPerf?.samples ?? []).filter(
        (sample: any) => sample.t >= first && sample.t <= last + 300
      ),
      morph: (w.__zoomPerf?.trackMorphs ?? []).filter(
        (sample: any) => sample.t >= first && sample.t <= last + 300
      ),
      viewerRenders: (w.__zoomPerf?.viewerRenders ?? []).filter(
        (sample: any) => sample.t >= first && sample.t <= last + 300
      ),
      drawEvents: (w.__diag?.events?.() ?? []).filter(
        (event: any) => event.type === 'render-frame' && event.t >= first && event.t <= last + 300
      ),
      workerEvents: (w.__diag?.events?.() ?? []).filter(
        (event: any) =>
          ['worker-viewport-request', 'worker-viewport-post', 'worker-viewport-complete'].includes(
            event.type
          ) &&
          event.t >= first &&
          event.t <= last + 300
      ),
      scrollEvents: (w.__diag?.events?.() ?? []).filter(
        (event: any) =>
          ['scroll', 'scroll-handler', 'scroll-raf'].includes(event.type) &&
          event.t >= first &&
          event.t <= last + 300
      ),
    };
  });
  return { ...browser, compositor, compositorTraced: compositorTrace !== null };
}

function percentile(values: number[], fraction: number): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

export function summarizeSequenceFrameTrace(trace: SequenceFrameTrace, sequenceLength: number) {
  const movingWheels = trace.wheels.filter((wheel) => wheel.deltaY !== 0);
  if (movingWheels.length === 0) throw Error('Sequence frame evidence requires moving wheel input');
  const first = movingWheels[0]?.t ?? -Infinity;
  const last = movingWheels.at(-1)?.t ?? Infinity;
  const frames = trace.frames.filter((frame) => frame.t >= first && frame.t <= last + 250);
  const intervals = frames.slice(1).map((frame, i) => frame.t - frames[i].t);
  if (!intervals.length) throw Error('Sequence frame evidence has no frame timeline');
  const refreshMs = 1000 / 60;
  const framePeriods = intervals.map((ms) => Math.max(1, Math.round(ms / refreshMs)));
  const distinctDraws = frames.filter(
    (frame, i) => frame.drawT !== null && frame.drawT !== frames[i - 1]?.drawT
  );
  const drawIntervals = distinctDraws.slice(1).map((frame, i) => frame.t - distinctDraws[i].t);
  const drawTimes = distinctDraws.map((frame) => frame.drawT!);
  const wheelToDraw = movingWheels.map((wheel) => {
    const next = drawTimes.find((drawTime) => drawTime >= wheel.t);
    return next === undefined ? null : next - wheel.t;
  });
  const paintedWheelLatencies = wheelToDraw.filter(
    (latency): latency is number => latency !== null
  );
  let forwardBp = 0;
  for (let i = 1; i < frames.length; i++) {
    const before = frames[i - 1].centerBp;
    const after = frames[i].centerBp;
    if (before === null || after === null) continue;
    const advance = (((after - before) % sequenceLength) + sequenceLength) % sequenceLength;
    if (advance < sequenceLength / 4) forwardBp += advance;
  }
  const compositorIntervals = trace.compositor.frames
    .slice(1)
    .map((frame, i) => (frame.tsBeginUs - trace.compositor.frames[i].tsBeginUs) / 1000);
  const layoutDurations = trace.layout.map((sample) => Number(sample.durMs ?? 0));
  const drawDurations = trace.drawEvents.map((event) => Number(event.durMs ?? 0));
  const appWork = [...trace.layout, ...trace.drawEvents].map((event) => ({
    end: Number(event.t ?? 0),
    duration: Number(event.durMs ?? 0),
  }));
  const frameAppBusy = frames.slice(1).map((frame, i) => {
    const start = frames[i].t,
      end = frame.t;
    return appWork.reduce(
      (busy, work) =>
        busy + Math.max(0, Math.min(end, work.end) - Math.max(start, work.end - work.duration)),
      0
    );
  });
  const canvasResizes = frames
    .slice(1)
    .filter(
      (frame, i) =>
        frame.backingWidth !== frames[i].backingWidth ||
        frame.backingHeight !== frames[i].backingHeight
    ).length;
  return {
    wheelEvents: trace.wheels.length,
    movingWheelEvents: movingWheels.length,
    rendererFrames: frames.length,
    gpuDraws: distinctDraws.length,
    zoomStart: frames[0]?.zoom ?? null,
    zoomEnd: frames.at(-1)?.zoom ?? null,
    cprStart: frames[0]?.cpr ?? null,
    cprEnd: frames.at(-1)?.cpr ?? null,
    scrollBp: forwardBp,
    scrollLaps: forwardBp / sequenceLength,
    rafP50: percentile(intervals, 0.5),
    rafP95: percentile(intervals, 0.95),
    rafMean: intervals.reduce((sum, ms) => sum + ms, 0) / intervals.length,
    rafP95BudgetMs: percentile(framePeriods, 0.95) * refreshMs,
    rafMissedFrames: framePeriods.reduce((sum, periods) => sum + periods - 1, 0),
    rafMax: Math.max(0, ...intervals),
    rafOver16_7: intervals.filter((ms) => ms > 16.7).length,
    rafOver33_4: intervals.filter((ms) => ms > 33.4).length,
    rafOver33_4AppBusy: intervals.filter((ms, i) => ms > 33.4 && frameAppBusy[i] > 16.7).length,
    maxFrameAppBusy: Math.max(0, ...frameAppBusy),
    canvasResizes,
    gpuDrawP95Interval: percentile(drawIntervals, 0.95),
    gpuDrawMaxInterval: Math.max(0, ...drawIntervals),
    wheelToDrawP95: percentile(paintedWheelLatencies, 0.95),
    wheelToDrawMax: Math.max(0, ...paintedWheelLatencies),
    unpaintedWheels: wheelToDraw.filter((latency) => latency === null).length,
    compositorTraced: trace.compositorTraced,
    compositorFrames: trace.compositor.frames.length,
    compositorDropped: trace.compositor.droppedFrames,
    compositorP95Interval: percentile(compositorIntervals, 0.95),
    compositorMaxInterval: Math.max(0, ...compositorIntervals),
    layoutCount: trace.layout.length,
    layoutP95: percentile(layoutDurations, 0.95),
    drawCount: trace.drawEvents.length,
    drawP95: percentile(drawDurations, 0.95),
    longTasks: trace.longTasks.length,
    longestTask: Math.max(0, ...trace.longTasks.map((task) => task.duration)),
    maxDrawRows: Math.max(0, ...frames.map((frame) => frame.drawRows)),
    blankSamples: frames.filter((frame) => frame.drawRows === 0 || frame.vertices === 0).length,
    staleScrollSamples: frames.filter(
      (frame) =>
        frame.drawScrollTop !== null && Math.abs(frame.scrollTop - frame.drawScrollTop) > 0.5
    ).length,
    slowestFrames: frames
      .slice(1)
      .map((frame, i) => ({
        t: frame.t,
        dt: frame.t - frames[i].t,
        zoom: frame.zoom,
        cpr: frame.cpr,
        scrollTop: frame.scrollTop,
        centerBp: frame.centerBp,
        drawT: frame.drawT,
        drawScrollTop: frame.drawScrollTop,
        layoutVersion: frame.layoutVersion,
      }))
      .sort((a, b) => b.dt - a.dt)
      .slice(0, 20),
  };
}

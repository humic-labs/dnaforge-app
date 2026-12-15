import { expect, type JSHandle, type Page } from '@playwright/test';
import type { DesktopTestWindow } from './desktop-test-window';

export interface NativeSequenceWheelMetadata {
  precise: boolean;
  phase: number;
  momentumPhase: number;
  ordinal: number;
}

export interface NativeWheelReceiptInput {
  deltaX: number;
  deltaY: number;
  trusted: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  nativeSequenceWheel: NativeSequenceWheelMetadata | null;
  momentum?: boolean;
}

export function assertNativeWheelPackets(
  inputs: readonly NativeWheelReceiptInput[],
  packets: ReadonlyArray<{
    deltaY: number;
    precise?: boolean;
    phase: number;
    momentum?: number;
    command?: boolean;
    control?: boolean;
  }>,
  { preserveDirectionChanges = false } = {}
): void {
  inputs = inputs.filter((input) => input.deltaX !== 0 || input.deltaY !== 0);
  const useMomentum = inputs.every((input) => input.momentum !== undefined);
  const expected: Array<{
    meta: boolean;
    ctrl: boolean;
    momentum: boolean;
    delta: number;
    packets: typeof packets;
  }> = [];
  for (const packet of packets.filter((packet) => packet.deltaY !== 0)) {
    const meta = packet.command === true;
    const ctrl = packet.control === true;
    const momentum = useMomentum && (packet.momentum ?? 0) !== 0;
    const delta = packet.deltaY * (packet.precise === false ? 40 : 1);
    const previous = expected.at(-1);
    if (
      previous &&
      previous.meta === meta &&
      previous.ctrl === ctrl &&
      (!preserveDirectionChanges || Math.sign(previous.delta) === Math.sign(delta)) &&
      previous.momentum === momentum
    ) {
      previous.delta += delta;
      previous.packets = [...previous.packets, packet];
    } else expected.push({ meta, ctrl, momentum, delta, packets: [packet] });
  }
  const actual: Array<{
    meta: boolean;
    ctrl: boolean;
    momentum: boolean;
    delta: number;
    inputs: NativeWheelReceiptInput[];
  }> = [];
  for (const input of inputs) {
    expect(input.trusted, 'wheel input remains an original trusted Chromium event').toBe(true);
    expect(Math.abs(input.deltaX), 'no injected horizontal component').toBe(0);
    expect(Number.isFinite(input.deltaY), 'the browser delta is finite').toBe(true);
    const meta = input.metaKey;
    const ctrl = input.ctrlKey;
    const momentum = useMomentum && input.momentum === true;
    const previous = actual.at(-1);
    if (
      previous &&
      previous.meta === meta &&
      previous.ctrl === ctrl &&
      (!preserveDirectionChanges || Math.sign(previous.delta) === Math.sign(input.deltaY)) &&
      previous.momentum === momentum
    ) {
      previous.delta += input.deltaY;
      previous.inputs.push(input);
    } else actual.push({ meta, ctrl, momentum, delta: input.deltaY, inputs: [input] });
  }
  const expectedMotion = expected.filter((group) => Math.abs(group.delta) > 1e-8);
  const actualMotion = actual.filter((group) => Math.abs(group.delta) > 1e-8);
  expect(
    actualMotion,
    'browser coalescing preserves the native gesture and modifier boundaries'
  ).toHaveLength(expectedMotion.length);
  let previousOrdinal = -1;
  for (const [index, group] of actualMotion.entries()) {
    const source = expectedMotion[index];
    expect({ meta: group.meta, ctrl: group.ctrl, momentum: group.momentum }).toEqual({
      meta: source.meta,
      ctrl: source.ctrl,
      momentum: source.momentum,
    });
    expect(
      group.delta,
      'trusted browser input conserves the complete native delta in each gesture group'
    ).toBeCloseTo(source.delta, 8);
    for (const input of group.inputs) {
      const metadata = input.nativeSequenceWheel;
      if (!metadata) continue;
      expect(
        source.packets.some(
          (packet) =>
            metadata.precise === (packet.precise !== false) &&
            metadata.phase === packet.phase &&
            metadata.momentumPhase ===
              (packet.momentum === 2 ? 4 : packet.momentum === 3 ? 8 : (packet.momentum ?? 0))
        ),
        'matched metadata describes a native packet within the coalesced browser group'
      ).toBe(true);
      expect(
        Number.isSafeInteger(metadata.ordinal),
        'native input ordinal is an exact integer'
      ).toBe(true);
      expect(metadata.ordinal, 'matched native packets retain strict source order').toBeGreaterThan(
        previousOrdinal
      );
      previousOrdinal = metadata.ordinal;
    }
  }
}

export interface WheelSubmission {
  t: number;
  position: number;
  draws: number;
  wrapPaintPosition: number | null;
  zoom: number | null;
  mapZoomSliderValue: number | null;
}

export interface WheelSubmissionLedger {
  start: number;
  end: number;
  frames: WheelSubmission[];
  inputs: Array<{
    t: number;
    eventTime?: number;
    prevented?: boolean;
    captureTime?: number;
    momentum?: boolean;
    deltaX: number;
    deltaY: number;
    trusted: boolean;
    position: number;
    metaKey: boolean;
    ctrlKey: boolean;
    nativeSequenceWheel: NativeSequenceWheelMetadata | null;
  }>;
  metadata?: {
    enabled: boolean;
    packets: Array<{
      receivedAt: number;
      timestamp: number;
      precise: boolean;
      phase: number;
      momentumPhase: number;
      ordinal: number;
    }>;
  };
  performance?: {
    raf: number[];
    longTasks: Array<{ t: number; duration: number }>;
    canvasResizes: number;
    bufferUploads: number;
    bufferUploadBytes: number;
    textureUploads: number;
    heapStart: number | null;
    heapEnd: number | null;
  };
}

export interface AnimationFrameObservation<T> {
  started: number;
  frames: Array<{ t: number; state: T }>;
}

export async function observeAnimationFrames<T>(
  page: Page,
  sample: JSHandle<() => T>,
  observationMs: number
): Promise<AnimationFrameObservation<T>> {
  try {
    return await page.evaluate(
      ({ sample, observationMs }) =>
        new Promise<AnimationFrameObservation<T>>((resolve, reject) => {
          const started = performance.now();
          const frames: AnimationFrameObservation<T>['frames'] = [];
          const capture = () => {
            try {
              const t = performance.now();
              frames.push({ t, state: sample() });
              if (t - started >= observationMs) resolve({ started, frames });
              else requestAnimationFrame(capture);
            } catch (error) {
              reject(error);
            }
          };
          capture();
        }),
      { sample, observationMs }
    );
  } finally {
    await sample.dispose();
  }
}

export async function startWheelSubmissionLedger(
  page: Page,
  options: {
    canvasSelector: string;
    surface: 'wrap' | 'webgl';
    mapZoomSliderSelector?: string;
    measurePerformance?: boolean;
  }
): Promise<void> {
  await page.evaluate(({ canvasSelector, surface, mapZoomSliderSelector, measurePerformance }) => {
    const w = window as unknown as DesktopTestWindow;
    if (w.__stopWheelSubmissions) throw new Error('A wheel submission ledger is already active');
    const canvas = document.querySelector<HTMLCanvasElement>(canvasSelector);
    if (!canvas) throw new Error(`Missing scientific canvas: ${canvasSelector}`);
    const mapZoomSlider = mapZoomSliderSelector
      ? document.querySelector<HTMLElement>(mapZoomSliderSelector)
      : null;
    if (mapZoomSliderSelector && !mapZoomSlider)
      throw new Error(`Missing map zoom slider: ${mapZoomSliderSelector}`);
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) throw new Error('The wheel acceptance canvas has no real WebGL context');
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
    const read = () => {
      const position = surface === 'wrap' ? sc?.scrollTop : w.__webglState?.viewOffset;
      if (!Number.isFinite(position)) throw new Error('Missing live wheel camera position');
      return position as number;
    };
    const ledger: WheelSubmissionLedger = { start: read(), end: read(), frames: [], inputs: [] };
    w.__wheelSubmissions = ledger;
    let active = true;
    let queued = false;
    let drawCount = 0;
    let lastDrawAt = 0;
    const restore: Array<() => void> = [];
    if (measurePerformance) {
      const heap = () =>
        (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
          ?.usedJSHeapSize ?? null;
      const metrics = {
        raf: [] as number[],
        longTasks: [] as Array<{ t: number; duration: number }>,
        canvasResizes: 0,
        bufferUploads: 0,
        bufferUploadBytes: 0,
        textureUploads: 0,
        heapStart: heap(),
        heapEnd: null as number | null,
      };
      ledger.performance = metrics;
      let width = canvas.width;
      let height = canvas.height;
      let raf = 0;
      const tick = (t: number) => {
        if (!active) return;
        metrics.raf.push(t);
        if (canvas.width !== width || canvas.height !== height) metrics.canvasResizes++;
        width = canvas.width;
        height = canvas.height;
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          metrics.longTasks.push({ t: entry.startTime, duration: entry.duration });
      });
      observer.observe({ entryTypes: ['longtask'] });
      restore.push(() => {
        cancelAnimationFrame(raf);
        for (const entry of observer.takeRecords())
          metrics.longTasks.push({ t: entry.startTime, duration: entry.duration });
        observer.disconnect();
        metrics.heapEnd = heap();
      });
      for (const name of ['bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D'] as const) {
        const context = gl as any;
        const original = context[name];
        context[name] = function (...args: any[]) {
          if (name === 'bufferData' || name === 'bufferSubData') {
            metrics.bufferUploads++;
            const data = args[name === 'bufferData' ? 1 : 2];
            const offset = args[3];
            const length = args[4];
            const bytesPerElement = data?.BYTES_PER_ELEMENT ?? 1;
            metrics.bufferUploadBytes +=
              typeof data === 'number'
                ? data
                : typeof data?.byteLength === 'number'
                  ? length
                    ? length * bytesPerElement
                    : data.byteLength - (offset ?? 0) * bytesPerElement
                  : 0;
          } else metrics.textureUploads++;
          return original.apply(this, args);
        };
        restore.push(() => {
          context[name] = original;
        });
      }
    }
    for (const name of [
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
    ] as const) {
      const context = gl as any;
      const original = context[name];
      if (typeof original !== 'function') continue;
      context[name] = function (...args: unknown[]) {
        const result = original.apply(this, args);
        drawCount++;
        lastDrawAt = performance.now();
        if (!queued) {
          queued = true;
          queueMicrotask(() => {
            queued = false;
            if (!active) return;
            ledger.frames.push({
              t: lastDrawAt,
              position: read(),
              draws: drawCount,
              wrapPaintPosition:
                surface === 'wrap' ? (w.__canvasLastDrawnFrame?.scrollTop ?? null) : null,
              zoom:
                surface === 'webgl'
                  ? (w.__webglState?.zoom ?? null)
                  : (w.__canvasContentReport?.zoomLevel ?? null),
              mapZoomSliderValue: mapZoomSlider
                ? Number(mapZoomSlider.style.getPropertyValue('--map-pane-zoom-slider-value'))
                : null,
            });
            drawCount = 0;
          });
        }
        return result;
      };
      restore.push(() => {
        context[name] = original;
      });
    }
    ledger.metadata = {
      enabled: w.electronAPI?.sequenceWheel?.nativeWheelMetadata === true,
      packets: [],
    };
    const unsubscribeMetadata = w.electronAPI?.sequenceWheel?.onWheelMetadata(
      (packet: {
        timestamp: number;
        precise: boolean;
        phase: number;
        momentumPhase: number;
        ordinal: number;
      }) =>
        ledger.metadata!.packets.push({
          ...packet,
          receivedAt: performance.timeOrigin + performance.now(),
        })
    );
    if (unsubscribeMetadata) restore.push(unsubscribeMetadata);
    const onWheel = (event: WheelEvent) =>
      ledger.inputs.push({
        eventTime: performance.timeOrigin + event.timeStamp,
        captureTime: performance.timeOrigin + performance.now(),
        prevented: event.defaultPrevented,
        momentum: (event as WheelEvent & { momentum?: boolean }).momentum === true,
        t: performance.now(),
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        trusted: event.isTrusted,
        position: read(),
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        nativeSequenceWheel:
          (event as WheelEvent & { nativeSequenceWheel?: NativeSequenceWheelMetadata })
            .nativeSequenceWheel ?? null,
      });
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    w.__stopWheelSubmissions = () => {
      active = false;
      for (const cleanup of restore) cleanup();
      window.removeEventListener('wheel', onWheel, { capture: true });
      ledger.end = read();
      delete w.__stopWheelSubmissions;
      delete w.__wheelSubmissions;
      return ledger;
    };
  }, options);
}

export async function stopWheelSubmissionLedger(page: Page): Promise<WheelSubmissionLedger> {
  return page.evaluate(() => {
    const stop = (window as unknown as DesktopTestWindow).__stopWheelSubmissions;
    if (!stop) throw new Error('No active wheel submission ledger');
    return stop();
  });
}

export function summarizeWheelSubmissionPerformance(ledger: WheelSubmissionLedger) {
  if (!ledger.performance) throw new Error('Wheel performance recording was not enabled');
  const inputs = ledger.inputs.filter((input) => input.deltaX !== 0 || input.deltaY !== 0);
  if (inputs.length < 2) throw new Error('Performance observation requires moving wheel input');
  const first = inputs[0].t;
  const last = inputs.at(-1)!.t;
  const frames = ledger.frames.filter((frame) => frame.t >= first && frame.t <= last + 300);
  const raf = ledger.performance.raf.filter((t) => t >= first && t <= last + 50);
  if (frames.length < 2 || raf.length < 2)
    throw new Error('Performance observation has no frame timeline');
  const intervals = raf.slice(1).map((t, index) => t - raf[index]);
  const latencies = inputs.map((input) => {
    const draw = frames.find((frame) => frame.t >= input.t);
    return draw ? draw.t - input.t : null;
  });
  const percentile = (values: number[], fraction: number) => {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? null;
  };
  const painted = latencies.filter((value): value is number => value !== null);
  const inputIntervals = inputs.slice(1).map((input, index) => input.t - inputs[index].t);
  const longTasks = ledger.performance.longTasks.filter(
    (task) => task.t <= last && task.t + task.duration >= first
  );
  return {
    movingInputs: inputs.length,
    durationMs: last - first,
    deliveredInputsPerSecond: ((inputs.length - 1) * 1000) / (last - first),
    deliveredInputIntervalP95: percentile(inputIntervals, 0.95),
    submittedFrames: frames.length,
    rafP50: percentile(intervals, 0.5),
    rafP95: percentile(intervals, 0.95),
    rafP99: percentile(intervals, 0.99),
    rafMax: Math.max(...intervals),
    framesOver33_4: intervals.filter((ms) => ms > 33.4).length,
    inputToDrawP95: percentile(painted, 0.95),
    inputToDrawP99: percentile(painted, 0.99),
    inputToDrawMax: painted.length ? Math.max(...painted) : null,
    unpaintedInputs: latencies.filter((value) => value === null).length,
    longTasks: longTasks.length,
    longestTask: Math.max(0, ...longTasks.map((task) => task.duration)),
    canvasResizes: ledger.performance.canvasResizes,
    bufferUploads: ledger.performance.bufferUploads,
    bufferUploadBytes: ledger.performance.bufferUploadBytes,
    textureUploads: ledger.performance.textureUploads,
    heapDelta:
      ledger.performance.heapEnd == null || ledger.performance.heapStart == null
        ? null
        : ledger.performance.heapEnd - ledger.performance.heapStart,
  };
}

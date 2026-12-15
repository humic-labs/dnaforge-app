import type { Page } from '@playwright/test';

export interface FrameTraceSnapshot {
  frameCount: number;
  intervals: number[];
  totalMs: number;
  jankCount: number;
  badJankCount: number;
  medianFps: number;
  p5Fps: number;
}

export async function installFrameTracer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __frameIntervals?: number[];
      __frameTraceRunning?: boolean;
      __frameTraceRafId?: number;
    };
    w.__frameIntervals = [];
    w.__frameTraceRunning = true;
    let last = performance.now();
    const loop = () => {
      if (!w.__frameTraceRunning) return;
      const now = performance.now();
      w.__frameIntervals!.push(now - last);
      last = now;
      w.__frameTraceRafId = requestAnimationFrame(loop);
    };
    w.__frameTraceRafId = requestAnimationFrame(loop);
  });
}

export async function readFrameTracer(page: Page): Promise<FrameTraceSnapshot> {
  return page.evaluate(() => {
    const w = window as unknown as { __frameIntervals?: number[] };
    const intervals = (w.__frameIntervals ?? []).slice();
    if (intervals.length < 2) {
      return {
        frameCount: 0,
        intervals: [],
        totalMs: 0,
        jankCount: 0,
        badJankCount: 0,
        medianFps: 0,
        p5Fps: 0,
      };
    }
    const usable = intervals.slice(1);
    const total = usable.reduce((s, v) => s + v, 0);
    const sorted = [...usable].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const p95 = sorted[Math.floor(sorted.length * 0.95)] || median;
    const jank = usable.filter((v) => v > 16.7).length;
    const bad = usable.filter((v) => v > 33.3).length;
    return {
      frameCount: usable.length,
      intervals: usable,
      totalMs: total,
      jankCount: jank,
      badJankCount: bad,
      medianFps: 1000 / median,
      p5Fps: 1000 / p95,
    };
  });
}

export async function uninstallFrameTracer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __frameTraceRunning?: boolean; __frameTraceRafId?: number };
    w.__frameTraceRunning = false;
    if (w.__frameTraceRafId) cancelAnimationFrame(w.__frameTraceRafId);
  });
}

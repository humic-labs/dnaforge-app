import type { PerfEntrySnapshot } from './perf-observer';

interface ObsSummary {
  eventCount: number;
  eventP50: number;
  eventP95: number;
  eventP99: number;
  worstEvent?: { name: string; duration: number };
  longtaskCount: number;
  longtaskTotalMs: number;
  worstLongtask?: { duration: number; startTime: number };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
  return sorted[idx];
}

export function summarizePerfObserver(obs: PerfEntrySnapshot): ObsSummary {
  const eventDurations = obs.events.map((e) => e.duration).sort((a, b) => a - b);
  const worstEvent = obs.events.reduce<(typeof obs.events)[number] | undefined>(
    (best, e) => (best && best.duration > e.duration ? best : e),
    undefined
  );
  const worstLongtask = obs.longtasks.reduce<(typeof obs.longtasks)[number] | undefined>(
    (best, lt) => (best && best.duration > lt.duration ? best : lt),
    undefined
  );

  return {
    eventCount: obs.events.length,
    eventP50: quantile(eventDurations, 0.5),
    eventP95: quantile(eventDurations, 0.95),
    eventP99: quantile(eventDurations, 0.99),
    worstEvent: worstEvent ? { name: worstEvent.name, duration: worstEvent.duration } : undefined,
    longtaskCount: obs.longtasks.length,
    longtaskTotalMs: obs.longtasks.reduce((acc, lt) => acc + lt.duration, 0),
    worstLongtask: worstLongtask
      ? { duration: worstLongtask.duration, startTime: worstLongtask.startTime }
      : undefined,
  };
}

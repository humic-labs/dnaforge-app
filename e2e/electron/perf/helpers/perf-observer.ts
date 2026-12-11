import type { Page } from '@playwright/test';

export interface PerfEntrySnapshot {
  events: Array<{
    name: string;
    startTime: number;
    duration: number;
    processingStart?: number;
    processingEnd?: number;
  }>;
  longtasks: Array<{
    name: string;
    startTime: number;
    duration: number;
  }>;
}

export async function installPerfObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __perfObserverEntries?: PerfEntrySnapshot;
      __perfObservers?: PerformanceObserver[];
    };
    for (const obs of w.__perfObservers ?? []) {
      try {
        obs.disconnect();
      } catch {}
    }
    w.__perfObserverEntries = { events: [], longtasks: [] };
    w.__perfObservers = [];

    try {
      const eventObs = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as PerformanceEventTiming[]) {
          w.__perfObserverEntries!.events.push({
            name: e.name,
            startTime: e.startTime,
            duration: e.duration,
            processingStart: e.processingStart,
            processingEnd: e.processingEnd,
          });
        }
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      eventObs.observe({ type: 'event', durationThreshold: 0 } as any);
      w.__perfObservers!.push(eventObs);
    } catch {}

    try {
      const ltObs = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          w.__perfObserverEntries!.longtasks.push({
            name: e.name,
            startTime: e.startTime,
            duration: e.duration,
          });
        }
      });
      ltObs.observe({ type: 'longtask' });
      w.__perfObservers!.push(ltObs);
    } catch {}
  });
}

export async function readPerfObserver(page: Page): Promise<PerfEntrySnapshot> {
  return page.evaluate(() => {
    const w = window as unknown as { __perfObserverEntries?: PerfEntrySnapshot };
    return w.__perfObserverEntries ?? { events: [], longtasks: [] };
  });
}

export async function uninstallPerfObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __perfObservers?: PerformanceObserver[] };
    for (const obs of w.__perfObservers ?? []) {
      try {
        obs.disconnect();
      } catch {}
    }
    w.__perfObservers = [];
  });
}

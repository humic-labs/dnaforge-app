import type { CpuProfile } from './cdp-profiler';
import type { PerfEntrySnapshot } from './perf-observer';

interface HotFunction {
  name: string;
  url: string;
  selfHits: number;
  selfMs: number;
  pctSelf: number;
}

export function topHotFunctions(profile: CpuProfile, limit = 20): HotFunction[] {
  const totalMs = (profile.endTime - profile.startTime) / 1000;
  const totalHits = profile.nodes.reduce((acc, n) => acc + (n.hitCount ?? 0), 0) || 1;
  const msPerHit = totalMs / totalHits;

  const sorted = [...profile.nodes]
    .map((n) => {
      const selfHits = n.hitCount ?? 0;
      const selfMs = selfHits * msPerHit;
      return {
        name: n.callFrame.functionName || '(anonymous)',
        url: n.callFrame.url || '',
        selfHits,
        selfMs,
        pctSelf: (selfHits / totalHits) * 100,
      };
    })
    .filter((n) => n.selfHits > 0)
    .sort((a, b) => b.selfHits - a.selfHits);

  return sorted.slice(0, limit);
}

export function hotLeafStacks(
  profile: CpuProfile,
  limit = 4,
  depth = 8
): Array<{ leaf: string; selfHits: number; path: string[] }> {
  const parentOf = new Map<number, number>();
  const byId = new Map<number, CpuProfile['nodes'][number]>();
  for (const n of profile.nodes) {
    byId.set(n.id, n);
    for (const c of n.children ?? []) parentOf.set(c, n.id);
  }
  const leaves = [...profile.nodes]
    .filter((n) => (n.hitCount ?? 0) > 0)
    .sort((a, b) => (b.hitCount ?? 0) - (a.hitCount ?? 0))
    .slice(0, limit);
  return leaves.map((leaf) => {
    const path: string[] = [];
    let cur: number | undefined = leaf.id;
    for (let i = 0; i < depth && cur != null; i++) {
      const node = byId.get(cur);
      if (!node) break;
      const fn = node.callFrame.functionName || '(anon)';
      const file = (node.callFrame.url || '').replace(/.*\//, '');
      path.push(file ? `${fn} <${file}>` : fn);
      cur = parentOf.get(cur);
    }
    return { leaf: leaf.callFrame.functionName || '(anon)', selfHits: leaf.hitCount ?? 0, path };
  });
}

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

export function summarize(
  profile: CpuProfile,
  obs: PerfEntrySnapshot,
  wallMs: number,
  meta: { typedChars: number; sampleIntervalMicros: number }
): string {
  const hot = topHotFunctions(profile, 20);
  const obsS = summarizePerfObserver(obs);
  const profileMs = (profile.endTime - profile.startTime) / 1000;
  const totalSamples = profile.samples?.length ?? 0;

  const hotTable = [
    '| # | function | url | self hits | self ms | % self |',
    '|---|----------|-----|-----------|---------|--------|',
    ...hot.map(
      (h, i) =>
        `| ${i + 1} | \`${h.name}\` | ${shortenUrl(h.url)} | ${h.selfHits} | ${h.selfMs.toFixed(2)} | ${h.pctSelf.toFixed(1)}% |`
    ),
  ].join('\n');

  return [
    '# Notebook typing diagnostic',
    '',
    `- typed chars: **${meta.typedChars}**`,
    `- wall time: **${wallMs} ms**`,
    `- profile window: **${profileMs.toFixed(1)} ms** (${totalSamples} samples @ ${meta.sampleIntervalMicros}µs)`,
    '',
    '## Input-to-paint (Event Timing)',
    `- count: ${obsS.eventCount}`,
    `- p50: **${obsS.eventP50.toFixed(1)} ms** · p95: **${obsS.eventP95.toFixed(1)} ms** · p99: **${obsS.eventP99.toFixed(1)} ms**`,
    obsS.worstEvent
      ? `- worst: \`${obsS.worstEvent.name}\` ${obsS.worstEvent.duration.toFixed(1)} ms`
      : '- worst: n/a',
    '',
    '## Long tasks (>50 ms)',
    `- count: **${obsS.longtaskCount}**`,
    `- cumulative: ${obsS.longtaskTotalMs.toFixed(1)} ms`,
    obsS.worstLongtask
      ? `- worst: ${obsS.worstLongtask.duration.toFixed(1)} ms at t=${obsS.worstLongtask.startTime.toFixed(0)} ms`
      : '- worst: n/a',
    '',
    '## Top 20 hot functions (self-time)',
    hotTable,
    '',
  ].join('\n');
}

function shortenUrl(url: string): string {
  if (!url) return '';
  return url
    .replace(/^file:\/\/.*\/out\/renderer\//, 'renderer/')
    .replace(/^file:\/\/.*\/node_modules\//, 'nm/');
}

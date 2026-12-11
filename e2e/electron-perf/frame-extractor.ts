import type { ChromeTraceEvent } from './cdp';

export interface Frame {
  id: number | string;
  tsBeginUs: number;
  tsEndUs: number | null;
  durMs: number | null;
}

export interface ExtractorResult {
  frames: Frame[];
  droppedFrames: number;
  unpaired: number;
}

export function extractFrames(events: ChromeTraceEvent[]): ExtractorResult {
  const frames: Frame[] = [];
  const pendingBegin = new Map<string | number, PendingFrame>();
  let droppedFrames = 0;

  for (const e of events) {
    if (e.name === 'PipelineReporter') {
      const id = getPipelineReporterId(e);
      if (id == null) continue;
      if (e.ph === 'b') {
        const state = pipelineReporterState(e);
        if (state.startsWith('STATE_DROPPED')) droppedFrames++;
        if (state === 'STATE_NO_UPDATE_DESIRED') continue;
        pendingBegin.set(id, { id, tsBeginUs: e.ts, frameSequence: state });
        continue;
      }
      if (e.ph === 'e') {
        const begun = pendingBegin.get(id);
        if (!begun) continue;
        const durUs = e.ts - begun.tsBeginUs;
        pendingBegin.delete(id);
        if (durUs > 0 && durUs < 10_000_000) {
          frames.push({
            id: begun.id,
            tsBeginUs: begun.tsBeginUs,
            tsEndUs: e.ts,
            durMs: durUs / 1000,
          });
        }
        continue;
      }
    }

    if (e.name === 'DroppedFrame') {
      droppedFrames++;
      continue;
    }

    if (e.ph === 'X' && (e.name === 'BeginFrame' || e.name === 'Compositor::DrawFrame')) {
      if (typeof e.dur === 'number' && e.dur > 0 && e.dur < 10_000_000) {
        frames.push({
          id: getFrameId(e) ?? frames.length,
          tsBeginUs: e.ts,
          tsEndUs: e.ts + e.dur,
          durMs: e.dur / 1000,
        });
      }
      continue;
    }

    if (e.name === 'BeginFrame' && e.ph === 'B') {
      const id = getFrameId(e) ?? `anon-${e.ts}`;
      pendingBegin.set(id, { id, tsBeginUs: e.ts });
      continue;
    }

    if ((e.name === 'DrawFrame' || e.name === 'Compositor::DrawFrame') && e.ph === 'E') {
      const id = getFrameId(e);
      if (id != null && pendingBegin.has(id)) {
        const begun = pendingBegin.get(id)!;
        const durUs = e.ts - begun.tsBeginUs;
        if (durUs > 0 && durUs < 10_000_000) {
          frames.push({
            id: begun.id,
            tsBeginUs: begun.tsBeginUs,
            tsEndUs: e.ts,
            durMs: durUs / 1000,
          });
        }
        pendingBegin.delete(id);
      }
    }
  }

  return { frames, droppedFrames, unpaired: pendingBegin.size };
}

interface PendingFrame {
  id: string | number;
  tsBeginUs: number;
  frameSequence?: string;
}

function getPipelineReporterId(e: ChromeTraceEvent): string | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const id2 = (e as any).id2;
  if (id2 && typeof id2.local === 'string') return id2.local;
  return null;
}

function pipelineReporterState(e: ChromeTraceEvent): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reporter = (e.args as any)?.chrome_frame_reporter;
  if (!reporter || typeof reporter.state !== 'string') return '';
  return reporter.state;
}

function getFrameId(e: ChromeTraceEvent): string | number | null {
  if (!e.args) return null;
  const args = e.args as Record<string, unknown>;
  if (typeof args.frameSeqId === 'number' || typeof args.frameSeqId === 'string') {
    return args.frameSeqId as number | string;
  }
  if (typeof args.frameNumber === 'number') return args.frameNumber;
  if (typeof args.id === 'string' || typeof args.id === 'number') {
    return args.id as number | string;
  }
  return null;
}

export function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (p <= 0) return sortedAsc[0];
  if (p >= 100) return sortedAsc[sortedAsc.length - 1];
  const idx = (p / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  const frac = idx - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

export function trimFrames(frames: Frame[], trimMs: number): Frame[] {
  if (frames.length === 0 || trimMs <= 0) return frames;
  const firstStart = frames[0].tsBeginUs;
  const lastEnd = (frames[frames.length - 1].tsEndUs ?? frames[frames.length - 1].tsBeginUs) / 1000;
  const firstEndMs = firstStart / 1000 + trimMs;
  const lastStartMs = lastEnd - trimMs;
  return frames.filter((f) => {
    const tMs = f.tsBeginUs / 1000;
    return tMs >= firstEndMs && tMs <= lastStartMs;
  });
}

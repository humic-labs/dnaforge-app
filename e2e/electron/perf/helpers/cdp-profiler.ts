import type { CDPSession } from '@playwright/test';

export interface CpuProfile {
  nodes: Array<{
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    hitCount?: number;
    children?: number[];
  }>;
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

export async function startProfiler(cdp: CDPSession, samplingIntervalMicros = 100): Promise<void> {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: samplingIntervalMicros });
  await cdp.send('Profiler.start');
}

export async function stopProfiler(cdp: CDPSession): Promise<{ profile: CpuProfile }> {
  const result = (await cdp.send('Profiler.stop')) as { profile: CpuProfile };
  return { profile: result.profile };
}

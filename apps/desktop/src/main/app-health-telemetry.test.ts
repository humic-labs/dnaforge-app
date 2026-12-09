import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  trackStartupTimed: vi.fn(),
  trackChildProcessGone: vi.fn(),
  crashLoopRecord: vi.fn(),
  listeners: new Map<string, Array<(...args: unknown[]) => void>>(),
}));

vi.mock('electron', () => ({
  app: {
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const existing = mocks.listeners.get(event) ?? [];
      existing.push(listener);
      mocks.listeners.set(event, existing);
    }),
    getAppMetrics: vi.fn(() => []),
  },
  BrowserWindow: { getFocusedWindow: vi.fn(() => null) },
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));
vi.mock('./analytics', () => ({
  touchAppSessionMarker: vi.fn(),
  trackActivityHeartbeat: vi.fn(),
  trackChildProcessGone: mocks.trackChildProcessGone,
  trackStartupTimed: mocks.trackStartupTimed,
}));
vi.mock('./crash-loop-runtime', () => ({
  crashLoopBreaker: { record: mocks.crashLoopRecord },
  processExitSnapshot: vi.fn(() => ({ process_memory: null, uptime_ms: null })),
  sampleProcessMemory: vi.fn(),
}));

import {
  createActivityAccumulator,
  createStartupClock,
  installAppHealthTelemetry,
} from './app-health-telemetry';

describe('activity accumulator', () => {
  const memory = () => ({
    mainHeapBytes: 150 * 1024 * 1024,
    processes: [
      { type: 'Browser', workingSetKb: 200 * 1024 },
      { type: 'Tab', workingSetKb: 600 * 1024 },
      { type: 'Tab', workingSetKb: 100 * 1024 },
      { type: 'GPU', workingSetKb: 300 * 1024 },
    ],
  });

  it('counts focused and recently used minutes and reports memory once per interval', () => {
    const accumulator = createActivityAccumulator(4);
    expect(accumulator.sample({ focused: true, idleSeconds: 5 }, memory)).toBeNull();
    expect(accumulator.sample({ focused: true, idleSeconds: 600 }, memory)).toBeNull();
    expect(accumulator.sample({ focused: false, idleSeconds: 1 }, memory)).toBeNull();
    expect(accumulator.sample({ focused: true, idleSeconds: 59 }, memory)).toEqual({
      intervalMinutes: 4,
      activeMinutes: 2,
      focusedMinutes: 3,
      mainHeapMb: 150,
      appMemoryMb: 1200,
      rendererMemoryMb: 700,
      gpuMemoryMb: 300,
    });
  });

  it('starts a fresh interval after each report', () => {
    const accumulator = createActivityAccumulator(2);
    accumulator.sample({ focused: true, idleSeconds: 0 }, memory);
    accumulator.sample({ focused: true, idleSeconds: 0 }, memory);
    accumulator.sample({ focused: false, idleSeconds: 0 }, memory);
    expect(accumulator.sample({ focused: false, idleSeconds: 0 }, memory)).toMatchObject({
      intervalMinutes: 2,
      activeMinutes: 0,
      focusedMinutes: 0,
    });
  });
});

describe('startup clock', () => {
  beforeEach(() => mocks.trackStartupTimed.mockClear());

  it('reports process-relative launch phases once, at the first usable shell', () => {
    let now = 1_000;
    const clock = createStartupClock(() => now, 0);
    now = 1_400;
    clock.appReady();
    now = 2_100;
    clock.windowCreated();
    now = 3_900;
    clock.shellReady();
    now = 9_000;
    clock.shellReady();
    expect(mocks.trackStartupTimed).toHaveBeenCalledOnce();
    expect(mocks.trackStartupTimed).toHaveBeenCalledWith({
      readyMs: 1_400,
      windowMs: 2_100,
      shellReadyMs: 3_900,
    });
  });

  it('waits until both earlier phases are known', () => {
    const clock = createStartupClock(() => 10, 0);
    clock.shellReady();
    clock.appReady();
    clock.shellReady();
    expect(mocks.trackStartupTimed).not.toHaveBeenCalled();
    clock.windowCreated();
    clock.shellReady();
    expect(mocks.trackStartupTimed).toHaveBeenCalledOnce();
  });
});

describe('installAppHealthTelemetry', () => {
  let stop: (() => void) | null = null;

  beforeEach(() => {
    mocks.listeners.clear();
    mocks.crashLoopRecord.mockClear();
    mocks.trackChildProcessGone.mockClear();
  });

  afterEach(() => {
    stop?.();
    stop = null;
  });

  it('ignores child and renderer process exits while the app is quitting or installing an update', () => {
    let quitting = true;
    const mainContents = { getOSProcessId: () => 1 } as never;
    const auxContents = { getOSProcessId: () => 2 } as never;
    stop = installAppHealthTelemetry(
      () => mainContents,
      () => quitting
    );

    const onChildGone = mocks.listeners.get('child-process-gone')?.at(-1);
    const onRenderGone = mocks.listeners.get('render-process-gone')?.at(-1);
    expect(onChildGone).toBeTypeOf('function');
    expect(onRenderGone).toBeTypeOf('function');

    onChildGone?.({}, { type: 'GPU', reason: 'killed', exitCode: 15 });
    onRenderGone?.({}, auxContents, { reason: 'killed', exitCode: 15 });
    expect(mocks.crashLoopRecord).not.toHaveBeenCalled();
    expect(mocks.trackChildProcessGone).not.toHaveBeenCalled();

    quitting = false;
    onChildGone?.({}, { type: 'GPU', reason: 'crashed', exitCode: 11 });
    onRenderGone?.({}, auxContents, { reason: 'crashed', exitCode: 11 });
    expect(mocks.crashLoopRecord).toHaveBeenCalledTimes(2);
    expect(mocks.trackChildProcessGone).toHaveBeenCalledTimes(2);
  });
});

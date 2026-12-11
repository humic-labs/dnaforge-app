import { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { terminateChildProcess } from './terminate-child-process';

describe('terminateChildProcess', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('escalates from SIGTERM to SIGKILL if the subprocess ignores SIGTERM', () => {
    vi.useFakeTimers();
    const signals: string[] = [];
    const child = Object.assign(new ChildProcess(), {
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn((signal?: NodeJS.Signals | number) => {
        signals.push(String(signal));
        return true;
      }),
    });

    terminateChildProcess(child, 500);
    expect(signals).toEqual(['SIGTERM']);

    vi.advanceTimersByTime(500);
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(child.listenerCount('exit')).toBe(0);
    expect(child.listenerCount('close')).toBe(0);
  });

  it('does not send SIGKILL when the subprocess exits within the grace window', () => {
    vi.useFakeTimers();
    const signals: string[] = [];
    const child = Object.assign(new ChildProcess(), {
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn((signal?: NodeJS.Signals | number) => {
        signals.push(String(signal));
        return true;
      }),
    });

    terminateChildProcess(child, 500);
    child.exitCode = 0;
    child.emit('exit', 0, null);
    vi.advanceTimersByTime(1000);

    expect(signals).toEqual(['SIGTERM']);
    expect(child.listenerCount('exit')).toBe(0);
    expect(child.listenerCount('close')).toBe(0);
  });
});

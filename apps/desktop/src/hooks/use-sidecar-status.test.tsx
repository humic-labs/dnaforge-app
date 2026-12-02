import { renderHook, act, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  onCb: null as null | ((...a: unknown[]) => void),
  getStatus: () => Promise.resolve('ready'),
  restartSidecar: () => Promise.resolve('restarting'),
  mode: 'normal' as 'normal' | 'throw' | 'no-on',
}));

vi.mock('../platform', () => ({
  platform: () => {
    if (h.mode === 'throw') throw new Error('browser mode — no IPC bridge');
    return {
      config: {
        getSidecarStatus: () => h.getStatus(),
        restartSidecar: () => h.restartSidecar(),
      },
      on:
        h.mode === 'no-on'
          ? undefined
          : (_channel: string, cb: (...a: unknown[]) => void) => {
              h.onCb = cb;
              return () => {
                h.onCb = null;
              };
            },
    };
  },
}));

import { useLocalComputeRecovery, useSidecarStatus } from './use-sidecar-status';

describe('useSidecarStatus — the Starting-Analysis-Engine race is structurally closed', () => {
  beforeEach(() => {
    h.onCb = null;
    h.getStatus = () => Promise.resolve('ready');
    h.restartSidecar = () => Promise.resolve('restarting');
    h.mode = 'normal';
    vi.useRealTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('REGRESSION: recovers when the one-shot push was missed (mount pull reconciles)', async () => {
    h.getStatus = () => Promise.resolve('ready');
    const { result } = renderHook(() => useSidecarStatus('starting'));
    expect(result.current).toBe('starting');
    await waitFor(() => expect(result.current).toBe('ready'));
  });

  it('recovers when the initial pull rejects and a later poll succeeds', async () => {
    vi.useFakeTimers();
    let calls = 0;
    h.getStatus = () =>
      calls++ === 0
        ? Promise.reject(new Error('temporarily unavailable'))
        : Promise.resolve('ready');

    const { result } = renderHook(() => useSidecarStatus('starting'));

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe('starting');

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(result.current).toBe('ready');
  });

  it('still applies later push transitions (subscription intact)', async () => {
    h.getStatus = () => Promise.resolve('starting');
    const { result } = renderHook(() => useSidecarStatus('starting'));
    await waitFor(() => expect(result.current).toBe('starting'));
    act(() => h.onCb?.('ready'));
    await waitFor(() => expect(result.current).toBe('ready'));
  });

  it('AppBar variant (initial "") also reconciles to ready via the pull', async () => {
    h.getStatus = () => Promise.resolve('ready');
    const { result } = renderHook(() => useSidecarStatus(''));
    await waitFor(() => expect(result.current).toBe('ready'));
  });

  it('keeps pulling while non-ready so a stale restarting state converges', async () => {
    vi.useFakeTimers();
    let calls = 0;
    h.getStatus = () => Promise.resolve(calls++ === 0 ? 'restarting' : 'ready');

    const { result } = renderHook(() => useSidecarStatus('restarting'));

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe('restarting');

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(result.current).toBe('ready');
  });

  it('browser mode (no IPC bridge) does not crash; returns initial', () => {
    h.mode = 'throw';
    const { result } = renderHook(() => useSidecarStatus('starting'));
    expect(result.current).toBe('starting');
  });

  it('missing on() (older preload) still reconciles via the pull', async () => {
    h.mode = 'no-on';
    h.getStatus = () => Promise.resolve('ready');
    const { result } = renderHook(() => useSidecarStatus('starting'));
    await waitFor(() => expect(result.current).toBe('ready'));
  });

  it('stops polling once status is unavailable', async () => {
    vi.useFakeTimers();
    const getStatus = vi.fn(() => Promise.resolve('unavailable'));
    h.getStatus = getStatus;

    const { result } = renderHook(() => useSidecarStatus(''));

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe('unavailable');
    expect(getStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale pull response that resolves after a newer push event', async () => {
    let resolvePull!: (status: string) => void;
    h.getStatus = () =>
      new Promise<string>((resolve) => {
        resolvePull = resolve;
      });

    const { result } = renderHook(() => useSidecarStatus('starting'));
    expect(result.current).toBe('starting');

    act(() => h.onCb?.('ready'));
    expect(result.current).toBe('ready');

    await act(async () => {
      resolvePull('error');
      await Promise.resolve();
    });
    expect(result.current).toBe('ready');
  });
});

describe('useLocalComputeRecovery', () => {
  beforeEach(() => {
    h.onCb = null;
    h.getStatus = () => Promise.resolve('error');
    h.restartSidecar = () => Promise.resolve('restarting');
    h.mode = 'normal';
    vi.useRealTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('transitions cleanly through restart request and recovery to ready', async () => {
    h.getStatus = () => Promise.resolve('error');
    let resolveRestart!: (status: string) => void;
    h.restartSidecar = () =>
      new Promise<string>((resolve) => {
        resolveRestart = resolve;
      });

    const { result } = renderHook(() => useLocalComputeRecovery(''));
    await waitFor(() => expect(result.current.view.phase).toBe('offline'));

    let pendingRestart!: Promise<void>;
    act(() => {
      pendingRestart = result.current.restart();
    });
    expect(result.current.restarting).toBe(true);
    expect(result.current.restartFailed).toBe(false);

    await act(async () => {
      resolveRestart('restarting');
      h.onCb?.('restarting');
      await pendingRestart;
    });
    expect(result.current.restarting).toBe(true);
    expect(result.current.restartFailed).toBe(false);

    act(() => h.onCb?.('ready'));
    await waitFor(() => expect(result.current.view.phase).toBe('ready'));
    expect(result.current.restarting).toBe(false);
    expect(result.current.restartFailed).toBe(false);
  });

  it('marks restart failed when the restart transitions back to offline', async () => {
    h.getStatus = () => Promise.resolve('error');
    h.restartSidecar = () => Promise.resolve('restarting');

    const { result } = renderHook(() => useLocalComputeRecovery(''));
    await waitFor(() => expect(result.current.view.phase).toBe('offline'));

    await act(async () => {
      await result.current.restart();
      h.onCb?.('restarting');
    });
    expect(result.current.restarting).toBe(true);
    expect(result.current.restartFailed).toBe(false);

    act(() => h.onCb?.('error'));
    await waitFor(() => expect(result.current.restartFailed).toBe(true));
    expect(result.current.restarting).toBe(false);
    expect(result.current.view.phase).toBe('offline');
  });

  it('marks restart failed when restartSidecar returns an unready status or rejects', async () => {
    h.getStatus = () => Promise.resolve('error');
    h.restartSidecar = () => Promise.resolve('unavailable');

    const { result } = renderHook(() => useLocalComputeRecovery(''));
    await waitFor(() => expect(result.current.view.phase).toBe('offline'));

    await act(async () => {
      await result.current.restart();
    });
    expect(result.current.restarting).toBe(false);
    expect(result.current.restartFailed).toBe(true);

    h.restartSidecar = () => Promise.reject(new Error('restart failed'));
    await act(async () => {
      await result.current.restart();
    });
    expect(result.current.restarting).toBe(false);
    expect(result.current.restartFailed).toBe(true);
  });

  it('settles batched restarting-to-error transitions without stranding pending state', async () => {
    h.getStatus = () => Promise.resolve('error');
    h.restartSidecar = () => Promise.resolve('restarting');

    const { result } = renderHook(() => useLocalComputeRecovery(''));
    await waitFor(() => expect(result.current.view.phase).toBe('offline'));

    await act(async () => {
      await result.current.restart();
      h.onCb?.('restarting');
      h.onCb?.('error');
    });

    await waitFor(() => expect(result.current.restartFailed).toBe(true));
    expect(result.current.restarting).toBe(false);
    expect(result.current.view.phase).toBe('offline');
  });
});

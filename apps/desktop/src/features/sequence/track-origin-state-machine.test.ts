import { afterEach, describe, expect, it, vi } from 'vitest';

import { TrackOriginStateMachine } from './track-origin-state-machine';

afterEach(() => vi.useRealTimers());

describe('TrackOriginStateMachine', () => {
  it('aligns origin backoff to retryAfterMs and deduplicates concurrent track failures on the same host', async () => {
    vi.useFakeTimers();
    const probes: string[] = [];
    const sm = new TrackOriginStateMachine({
      onProbeReady: (origin) => probes.push(origin),
    });
    const origin = 'https://hgdownload.soe.ucsc.edu';

    expect(
      sm.recordFailure({
        origin,
        phase: 'unreachable',
        failureClass: 'transient_network',
        retryAfterMs: 4000,
        retryable: true,
        message: 'Host unreachable',
      })
    ).toBe('recovering');
    expect(
      sm.recordFailure({
        origin,
        phase: 'unreachable',
        failureClass: 'transient_network',
        retryAfterMs: 4000,
        retryable: true,
        message: 'Host unreachable',
      })
    ).toBe('recovering');

    expect(sm.canFetchOrigin(origin)).toBe(false);
    expect(sm.canFetchOrigin('https://s3.amazonaws.com')).toBe(true);
    expect(sm.snapshot(origin).phase).toBe('unreachable');

    await vi.advanceTimersByTimeAsync(3999);
    expect(probes).toEqual([]);
    expect(sm.canFetchOrigin(origin)).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(probes).toEqual([origin]);
    expect(sm.snapshot(origin).phase).toBe('probing');
    expect(sm.canFetchOrigin(origin)).toBe(true);

    sm.recordSuccess(origin);
    expect(sm.snapshot(origin).phase).toBe('online');
    sm.dispose();
  });

  it('does not poison a shared origin on a non-retryable per-track error', () => {
    const sm = new TrackOriginStateMachine({ onProbeReady: vi.fn() });
    const origin = 'https://hgdownload.soe.ucsc.edu';

    expect(
      sm.recordFailure({
        origin,
        failureClass: 'not_found',
        retryable: false,
        message: 'HTTP 404',
      })
    ).toBe('blocked');
    expect(sm.canFetchOrigin(origin)).toBe(true);
    expect(sm.snapshot(origin).phase).toBe('online');
    sm.dispose();
  });

  it('exhausts automatic probes after five attempts and clears on explicit reset', async () => {
    vi.useFakeTimers();
    const probes: string[] = [];
    const sm = new TrackOriginStateMachine({
      onProbeReady: (origin) => probes.push(origin),
    });
    const origin = 'https://hgdownload.soe.ucsc.edu';

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(
        sm.recordFailure({
          origin,
          phase: 'unreachable',
          retryAfterMs: 250,
          retryable: true,
          message: 'HTTP 503',
        })
      ).toBe('recovering');
      await vi.advanceTimersByTimeAsync(250);
    }

    expect(probes).toHaveLength(5);
    expect(
      sm.recordFailure({
        origin,
        phase: 'unreachable',
        retryAfterMs: 250,
        retryable: true,
        message: 'HTTP 503',
      })
    ).toBe('blocked');
    expect(sm.isExhausted(origin)).toBe(true);
    expect(sm.canFetchOrigin(origin)).toBe(false);

    sm.resetOrigin(origin);
    expect(sm.isExhausted(origin)).toBe(false);
    expect(sm.canFetchOrigin(origin)).toBe(true);
    expect(sm.snapshot(origin).phase).toBe('online');
    sm.dispose();
  });

  it('transitions cleanly across offline/online and suspend/wake lifecycle events', async () => {
    vi.useFakeTimers();
    const probes: string[] = [];
    const sm = new TrackOriginStateMachine({
      onProbeReady: (origin) => probes.push(origin),
    });
    const origin = 'https://hgdownload.soe.ucsc.edu';

    sm.recordFailure({
      origin,
      phase: 'unreachable',
      retryAfterMs: 2000,
      retryable: true,
      message: 'down',
    });

    sm.notifyLifecycle('offline');
    expect(sm.isOffline()).toBe(true);
    expect(sm.canFetchOrigin(origin)).toBe(false);
    expect(sm.snapshot(origin).phase).toBe('offline');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(probes).toEqual([]);

    const woken = sm.notifyLifecycle('online');
    expect(woken).toEqual([origin]);
    expect(sm.isOffline()).toBe(false);
    expect(sm.snapshot(origin).phase).toBe('probing');
    expect(sm.canFetchOrigin(origin)).toBe(true);

    sm.notifyLifecycle('suspend');
    expect(sm.canFetchOrigin(origin)).toBe(false);
    expect(sm.notifyLifecycle('wake')).toEqual([origin]);
    expect(sm.canFetchOrigin(origin)).toBe(true);
    sm.dispose();
  });
});

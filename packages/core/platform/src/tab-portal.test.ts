// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  createPortalWidthSampler,
  INITIAL_PORTAL_WIDTH_STABILITY,
  samplePortalReattachWidth,
} from './tab-portal';

describe('samplePortalReattachWidth', () => {
  it('rejects a three-frame intermediate width and settles on the restored width', () => {
    let state = INITIAL_PORTAL_WIDTH_STABILITY;
    const samples = [279, 519, 519, 519, 279, 279, 279, 279];
    const results = samples.map((width) => {
      const result = samplePortalReattachWidth(state, width);
      state = result.state;
      return result;
    });

    expect(results.slice(0, -1).every((result) => !result.settled)).toBe(true);
    expect(results.at(-1)).toEqual({
      state: {
        candidateWidth: 279,
        consecutiveSamples: 4,
      },
      settled: true,
    });
  });

  it('settles a genuinely changed width after four matching positive samples', () => {
    let state = INITIAL_PORTAL_WIDTH_STABILITY;
    const results = [640, 640, 640, 640].map((width) => {
      const result = samplePortalReattachWidth(state, width);
      state = result.state;
      return result;
    });

    expect(results.map((result) => result.settled)).toEqual([false, false, false, true]);
  });

  it('resets stability after a zero-width detached sample', () => {
    let state = INITIAL_PORTAL_WIDTH_STABILITY;
    for (const width of [640, 640, 0]) {
      state = samplePortalReattachWidth(state, width).state;
    }

    expect(state).toEqual(INITIAL_PORTAL_WIDTH_STABILITY);
  });
});

it('keeps a detached portal waiting until a new attachment settles or is cancelled', () => {
  vi.useFakeTimers();
  try {
    const sampler = createPortalWidthSampler();
    const settled = vi.fn();
    const start = (width: number | null) => sampler.start(() => width, settled);
    start(640);
    vi.advanceTimersToNextFrame();
    start(null);
    vi.runAllTimers();
    expect(sampler.settling).toBe(true);
    expect(settled).not.toHaveBeenCalled();

    start(640);
    vi.advanceTimersToNextFrame();
    sampler.cancel();
    vi.runAllTimers();
    expect(sampler.settling).toBe(false);
    expect(settled).not.toHaveBeenCalled();

    start(640);
    vi.runAllTimers();
    expect(sampler.settling).toBe(false);
    expect(settled).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

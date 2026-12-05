import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  prelinkInteractionPrograms,
  type InteractionProgramCanvas,
} from './interactionProgramPrelink';

function createCanvas(parallelShaderCompile: boolean) {
  const reprCount = new BehaviorSubject(0);
  const linkPrograms = vi.fn();
  const finalizePrograms = vi.fn();
  const webgl = {
    isContextLost: false,
    extensions: { parallelShaderCompile: parallelShaderCompile ? {} : null },
    resources: { linkPrograms, finalizePrograms },
  };
  const markingProps = { edgeScale: 2 };
  const canvas = {
    reprCount,
    webgl,
    get props() {
      return { marking: markingProps };
    },
  } as unknown as InteractionProgramCanvas;
  const marking = { update: vi.fn() };
  return { canvas, reprCount, webgl, linkPrograms, finalizePrograms, marking, markingProps };
}

describe('prelinkInteractionPrograms', () => {
  let idleCallbacks: Array<() => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    idleCallbacks = [];
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      idleCallbacks.push(callback);
      return idleCallbacks.length;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const runIdle = () => {
    const pending = idleCallbacks;
    idleCallbacks = [];
    for (const callback of pending) callback();
  };

  it('starts linking highlight and picking programs once the scene settles, without finalizing them', () => {
    const { canvas, reprCount, linkPrograms, finalizePrograms, marking, markingProps } =
      createCanvas(true);
    prelinkInteractionPrograms(canvas, marking);

    reprCount.next(3);
    vi.advanceTimersByTime(100);
    reprCount.next(55);
    vi.advanceTimersByTime(249);
    runIdle();
    expect(linkPrograms).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(linkPrograms).not.toHaveBeenCalled();
    runIdle();

    expect(linkPrograms).toHaveBeenCalledTimes(1);
    expect(linkPrograms).toHaveBeenCalledWith(['marking', 'pick']);
    expect(marking.update).toHaveBeenCalledTimes(1);
    expect(marking.update).toHaveBeenCalledWith(markingProps);
    expect(finalizePrograms).not.toHaveBeenCalled();
  });

  it('links programs added by a later scene change', () => {
    const { canvas, reprCount, linkPrograms } = createCanvas(true);
    prelinkInteractionPrograms(canvas);

    reprCount.next(5);
    vi.advanceTimersByTime(250);
    runIdle();
    reprCount.next(8);
    vi.advanceTimersByTime(250);
    runIdle();

    expect(linkPrograms).toHaveBeenCalledTimes(2);
  });

  it('leaves linking to first use when the context cannot compile in parallel', () => {
    const { canvas, reprCount, linkPrograms, marking } = createCanvas(false);
    prelinkInteractionPrograms(canvas, marking);

    reprCount.next(5);
    vi.advanceTimersByTime(1000);
    runIdle();

    expect(linkPrograms).not.toHaveBeenCalled();
    expect(marking.update).not.toHaveBeenCalled();
  });

  it('does nothing for an empty scene, a lost context or a disposed canvas', () => {
    const empty = createCanvas(true);
    prelinkInteractionPrograms(empty.canvas);
    empty.reprCount.next(0);
    vi.advanceTimersByTime(1000);
    runIdle();
    expect(empty.linkPrograms).not.toHaveBeenCalled();

    const lost = createCanvas(true);
    prelinkInteractionPrograms(lost.canvas);
    lost.reprCount.next(4);
    vi.advanceTimersByTime(250);
    lost.webgl.isContextLost = true;
    runIdle();
    expect(lost.linkPrograms).not.toHaveBeenCalled();

    const disposed = createCanvas(true);
    prelinkInteractionPrograms(disposed.canvas);
    disposed.reprCount.next(4);
    vi.advanceTimersByTime(250);
    disposed.reprCount.complete();
    runIdle();
    disposed.reprCount.next(6);
    vi.advanceTimersByTime(1000);
    runIdle();
    expect(disposed.linkPrograms).not.toHaveBeenCalled();
  });
});

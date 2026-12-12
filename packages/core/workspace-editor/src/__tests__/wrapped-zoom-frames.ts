import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { installNativeWheelSource } from '../../../platform/src/wheel-input.test-helper';
import type { useCanvasWorkerDraw } from '../hooks/useCanvasWorkerDraw';
import { installRecordingCanvas, uninstallRecordingCanvas } from '../testing/recording-canvas-context';

const draws = vi.hoisted(() => ({
  latest: null as Parameters<typeof useCanvasWorkerDraw>[0] | null,
}));
vi.mock('../rendering/webgl-drawing-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../rendering/webgl-drawing-context')>()),
  getSequenceWebGLContext: (canvas: HTMLCanvasElement) =>
    Object.assign(canvas.getContext('2d')!, {
      beginFrame: () => true,
      endFrame: () => undefined,
    }),
}));
vi.mock('../hooks/useCanvasWorkerDraw', () => ({
  useCanvasWorkerDraw: (params: Parameters<typeof useCanvasWorkerDraw>[0]) => {
    draws.latest = params;
  },
}));

let disposeWheel: () => void;
let callbacks: Map<number, FrameRequestCallback>;
let frameId: number;
beforeEach(() => {
  callbacks = new Map();
  frameId = 0;
  draws.latest = null;
  installRecordingCanvas();
  vi.useFakeTimers();
  disposeWheel = installNativeWheelSource(document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [{ target, contentRect: { width: 800, height: 600 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver
        );
      }
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(20000);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 800, 600)
  );
});
afterEach(() => {
  cleanup();
  uninstallRecordingCanvas();
  disposeWheel();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

export function latestDraw() {
  return draws.latest!;
}

export function advanceFrames(count: number, check: () => void) {
  for (let frame = 0; frame < count; frame++) {
    act(() => {
      vi.advanceTimersByTime(16);
      const pending = [...callbacks];
      callbacks.clear();
      for (const [, callback] of pending) callback(performance.now());
    });
    check();
  }
}

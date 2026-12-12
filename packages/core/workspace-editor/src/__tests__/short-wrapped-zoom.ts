import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import * as drawingContext from '../rendering/webgl-drawing-context';
import {
  installRecordingCanvas,
  uninstallRecordingCanvas,
} from '../testing/recording-canvas-context';

export const shortSequence = {
  id: 'short-zoom-boundary',
  name: 'short-zoom-boundary',
  sequence: 'ACGT'.repeat(30),
  length: 120,
  annotations: [],
};

let width = 800;
let height = 600;

export function setMeasuredViewport(viewportWidth: number, viewportHeight: number): void {
  width = viewportWidth;
  height = viewportHeight;
}

class MeasuredResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    const size = { inlineSize: width, blockSize: height };
    this.callback(
      [
        {
          target,
          contentRect: new DOMRectReadOnly(0, 0, width, height),
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [size],
        },
      ],
      this
    );
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  setMeasuredViewport(800, 600);
  installRecordingCanvas();
  vi.spyOn(drawingContext, 'getSequenceWebGLContext').mockReturnValue(null);
  vi.stubGlobal('ResizeObserver', MeasuredResizeObserver);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, width, height)
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = options.top ?? 0;
    },
  });
});

afterEach(() => {
  cleanup();
  uninstallRecordingCanvas();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
});

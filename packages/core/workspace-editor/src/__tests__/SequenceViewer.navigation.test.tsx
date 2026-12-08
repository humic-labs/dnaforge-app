/** @vitest-environment jsdom */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SequenceViewer } from '../SequenceViewer';
import * as layoutUtils from '../layout-utils';
import type { ViewportChangeSource, ViewportRange, WorkspaceEditorHandle } from '../types';
import { DEFAULT_EDITOR_CONFIG } from '../types';
import { cdsReplacementZoomPresentation, computeScaledConfig } from '../zoom-math';
import {
  installRecordingCanvas,
  uninstallRecordingCanvas,
} from '../testing/recording-canvas-context';

type ZoomOptions = Parameters<typeof import('../use-zoom-controller').useZoomController>[0];

const zoomInputs = vi.hoisted(() => ({ options: null as ZoomOptions | null }));
vi.mock('../use-zoom-controller', async (importOriginal) => {
  const original = await importOriginal<typeof import('../use-zoom-controller')>();
  return {
    ...original,
    useZoomController(options: ZoomOptions) {
      zoomInputs.options = options;
      return original.useZoomController(options);
    },
  };
});

const sequence = {
  id: 'navigation-template',
  name: 'navigation-template',
  sequence: 'ACGT'.repeat(1000),
  length: 4000,
  circular: false,
  annotations: [],
};

const scrollTo = vi.fn(function (this: HTMLElement, options: ScrollToOptions) {
  this.scrollTop = options.top ?? 0;
});

let viewportWidth: number;
let viewportHeight: number;

beforeEach(() => {
  viewportWidth = 800;
  viewportHeight = 600;
  zoomInputs.options = null;
  installRecordingCanvas();
  scrollTo.mockClear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [
            {
              target,
              contentRect: { width: viewportWidth, height: viewportHeight },
            } as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver
        );
      }
      unobserve() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => viewportWidth);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => viewportHeight);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(20000);
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
});

afterEach(() => {
  cleanup();
  uninstallRecordingCanvas();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
});

describe('SequenceViewer controlled navigation', () => {
  it('retires the zoom track reservation in the same transaction as instant navigation', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('__enableDiag', true);
    const viewer = createRef<WorkspaceEditorHandle>();
    render(<SequenceViewer ref={viewer} sequence={sequence} zoomLevel={20} />);
    const forecast = () =>
      (window as any).__sequenceViewerDiagnostics.layoutGeometry().config.wrapTrackForecast;
    act(() => zoomInputs.options!.onPreviewZoomTarget!(9.2, -1));
    expect(forecast()).toBe(true);

    act(() => viewer.current!.scrollToBiologicalPosition(2000, { animate: false }));
    await waitFor(() => expect(forecast()).toBe(false));
  });
  it('keeps a far navigation target until the zoom track forecast retires', async () => {
    viewportWidth = 391;
    viewportHeight = 688;
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('__enableDiag', true);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1_000_000);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, viewportWidth, viewportHeight)
    );
    const viewer = createRef<WorkspaceEditorHandle>();
    const fixture = join(
      __dirname,
      '../../../../../test-fixtures/sequences/circular/ecoli-mg1655-complete.gb'
    );
    const chromosome = parseGenBankFull(readFileSync(fixture, 'utf8'));
    const zoomLevel = 2.6;
    const scaled = computeScaledConfig(DEFAULT_EDITOR_CONFIG, zoomLevel);
    const { container } = render(
      <SequenceViewer
        ref={viewer}
        sequence={chromosome}
        zoomLevel={zoomLevel}
        initialContainerWidth={viewportWidth}
        viewportHeightHint={viewportHeight}
        config={{
          ...scaled,
          lodLevel: 'feature',
          showNucleotideLetters: false,
          showReverseComplement: false,
          cdsZoomPresentation: cdsReplacementZoomPresentation(scaled.charWidth, 0),
        }}
      />
    );
    const scroller = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    )!;
    const layoutGeometry = () =>
      (
        window as unknown as {
          __sequenceViewerDiagnostics: {
            layoutGeometry(): {
              config: { wrapTrackForecast: boolean };
              rows: Array<{
                startPos: number;
                endPos: number;
                paintedTracks: { sequenceY: number };
                paintedSequenceHeight: number;
              }>;
            };
          };
        }
      ).__sequenceViewerDiagnostics.layoutGeometry();
    const requested = 270_254;
    const includesRequestedBase = (row: { startPos: number; endPos: number }) =>
      row.startPos <= requested && requested < row.endPos;

    act(() =>
      zoomInputs.options!.setZoomState({
        zoomLevel,
        topBp: 4_640_899,
        circularOffset: 4_640_899,
      })
    );
    act(() => {
      expect(viewer.current!.zoomTo!(2.7)).toBe(true);
      zoomInputs.options!.onWrapAnchor!({
        unwrappedBp: 4_641_820,
        viewportX: viewportWidth / 2,
        viewportY: viewportHeight / 2,
        backgroundParity: 1,
        capacityBias: 0,
      });
      zoomInputs.options!.onPreviewZoomTarget!(zoomLevel, -1);
    });
    const before = layoutGeometry();
    expect(before.config.wrapTrackForecast).toBe(true);
    expect(before.rows.some(includesRequestedBase)).toBe(false);

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    viewer.current!.scrollToBiologicalPosition(requested + 1, { animate: false });

    await waitFor(() => {
      const after = layoutGeometry();
      expect(after.config.wrapTrackForecast).toBe(false);
      const row = after.rows.find(includesRequestedBase);
      expect(row).toBeDefined();
      const midpoint =
        row!.paintedTracks.sequenceY + row!.paintedSequenceHeight / 2 - scroller.scrollTop;
      expect(midpoint).toBeGreaterThan(20);
      expect(midpoint).toBeLessThan(scroller.clientHeight - 20);
    });
  });

  it('prepares the far destination before restoring a large circular viewport after zoom', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('__enableDiag', true);
    const largeSequence = {
      ...sequence,
      id: 'large-circular-navigation',
      sequence: 'ACGT'.repeat(50_000),
      length: 200_000,
      circular: true,
      annotations: Array.from({ length: 200 }, (_, index) => ({
        name: `CDS ${index}`,
        type: 'CDS',
        start: index * 1000 + 1,
        end: index * 1000 + 750,
        direction: 1 as const,
      })),
    };
    const viewer = createRef<WorkspaceEditorHandle>();
    const onViewportChange = vi.fn<(range: ViewportRange) => void>();
    const { rerender, container } = render(
      <SequenceViewer
        ref={viewer}
        sequence={largeSequence}
        zoomLevel={100}
        onViewportChange={onViewportChange}
      />
    );
    rerender(
      <SequenceViewer
        ref={viewer}
        sequence={largeSequence}
        zoomLevel={9.2}
        config={{
          charWidth: 0.736,
          rowHeight: 1.84,
          fontSize: 1.012,
          lodLevel: 'feature',
          showReverseComplement: false,
        }}
        onViewportChange={onViewportChange}
      />
    );
    act(() => viewer.current!.scrollToBiologicalPosition(190_000, { animate: false }));
    await waitFor(() =>
      expect(
        Math.abs((onViewportChange.mock.calls.at(-1)?.[0].centerColumn ?? NaN) - 189_999)
      ).toBeLessThanOrEqual(1)
    );
    const diagnostics = (
      window as unknown as {
        __sequenceViewerDiagnostics: {
          layoutGeometry(): {
            summary: { rowHeights: ArrayLike<number>; rowYOffsets: ArrayLike<number> };
            rows: Array<{ lineIndex: number; startPos: number; endPos: number; y: number }>;
          };
        };
      }
    ).__sequenceViewerDiagnostics;
    const scrollContainer = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    )!;
    const geometry = diagnostics.layoutGeometry();
    const destination = geometry.rows.find(
      (row) => row.startPos <= 189_999 && row.endPos > 189_999
    );
    expect(destination, 'the requested biological row must be materialized').toBeDefined();
    expect(destination!.y).toBeLessThan(scrollContainer.scrollTop + scrollContainer.clientHeight);
    expect(destination!.y + geometry.summary.rowHeights[destination!.lineIndex]).toBeGreaterThan(
      scrollContainer.scrollTop
    );
    expect(geometry.rows[0].y).toBeLessThanOrEqual(scrollContainer.scrollTop);
    expect(
      geometry.summary.rowYOffsets[geometry.rows.at(-1)!.lineIndex + 1]
    ).toBeGreaterThanOrEqual(scrollContainer.scrollTop + scrollContainer.clientHeight);
  });

  it('captures a scroll anchor only when a resize changes the number of bases per row', () => {
    const callbacks: Array<{ target: Element; notify: () => void }> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: () => void) {}
        observe(target: Element) {
          callbacks.push({ target, notify: this.callback });
        }
        unobserve() {}
        disconnect() {}
      }
    );
    let width = 800;
    let height = 600;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    const capture = vi.spyOn(layoutUtils, 'captureSelectionScreenAnchor');
    const { getByTestId } = render(
      <SequenceViewer
        sequence={sequence}
        config={{ charsPerLine: 0, marginLeft: 20, charWidth: 10 }}
        highlightedRange={{ start: 300, end: 330 }}
      />
    );
    const pane = getByTestId('sequence-scroll-container');
    pane.scrollTop = 300;
    const resize = () =>
      callbacks.filter(({ target }) => target === pane).forEach(({ notify }) => notify());
    capture.mockClear();
    width = 804;
    height = 650;
    act(resize);
    expect(capture).not.toHaveBeenCalled();
    width = 814;
    act(resize);
    expect(capture).toHaveBeenCalled();
  });

  it('preserves an explicit instant destination through a pending width change instead of reanchoring its highlight', async () => {
    let width = 800;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);

    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const observers: Array<{ callback: ResizeObserverCallback; target: Element }> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          observers.push({ callback: this.callback, target });
        }
        unobserve() {}
        disconnect() {}
      }
    );
    const viewer = createRef<WorkspaceEditorHandle>();
    const onViewportChange = vi.fn<(range: ViewportRange) => void>();
    const { container } = render(
      <SequenceViewer
        ref={viewer}
        sequence={sequence}
        highlightedRange={{ start: 1900, end: 1910 }}
        onViewportChange={onViewportChange}
      />
    );
    const scrollContainer = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    )!;
    await waitFor(() => expect(viewer.current).not.toBeNull());
    const observer = observers.find(({ target }) => target === scrollContainer)!;
    expect(observer).toBeDefined();

    width = 400;
    act(() => viewer.current!.scrollToBiologicalPosition(2000, { animate: false }));
    act(() =>
      observer.callback(
        [
          {
            target: scrollContainer,
            contentRect: { width, height: 600 },
          } as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      )
    );

    await waitFor(() =>
      expect(
        Math.abs((onViewportChange.mock.calls.at(-1)?.[0].centerColumn ?? NaN) - 1999)
      ).toBeLessThanOrEqual(1)
    );
    expect(scrollContainer.scrollTop).toBeGreaterThan(0);
  });

  it.each([
    ['floors', Math.floor],
    ['rounds', Math.round],
  ])(
    'reports base 1, not the last base, after centring a circular origin when the scroller %s to whole pixels',
    async (_rule, snap) => {
      viewportWidth = 700;
      viewportHeight = 517;
      const offsets = new WeakMap<HTMLElement, number>();
      Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
        configurable: true,
        get(this: HTMLElement) {
          return offsets.get(this) ?? 0;
        },
        set(this: HTMLElement, top: number) {
          offsets.set(this, Math.max(0, snap(top)));
        },
      });
      try {
        const plasmid = parseGenBankFull(
          readFileSync(
            join(__dirname, '../../../../../test-fixtures/sequences/circular/pUC19.gb'),
            'utf8'
          )
        );
        const zoomLevel = 90.9;
        const config = computeScaledConfig(DEFAULT_EDITOR_CONFIG, zoomLevel);
        const onViewportChange = vi.fn<(range: ViewportRange) => void>();
        const onComplete = vi.fn();
        const renderAt = (position: number) => (
          <SequenceViewer
            sequence={plasmid}
            zoomLevel={zoomLevel}
            config={config}
            initialContainerWidth={viewportWidth}
            viewportHeightHint={viewportHeight}
            scrollToPosition={position}
            scrollAnimate={false}
            onScrollToPositionComplete={onComplete}
            onViewportChange={onViewportChange}
          />
        );
        const { rerender, container } = render(renderAt(500));
        await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));

        rerender(renderAt(1));
        await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(2));
        const scroller = container.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        )!;
        expect(scroller.scrollTop).toBeGreaterThan(0);
        expect(onViewportChange.mock.calls.at(-1)?.[0].centerColumn).toBe(0);
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop');
      }
    }
  );

  it('acknowledges an instant jump once and does not replay it on a layout change', async () => {
    const onComplete = vi.fn();
    const { rerender, container } = render(
      <SequenceViewer
        sequence={sequence}
        scrollToPosition={2000}
        scrollAnimate={false}
        onScrollToPositionComplete={onComplete}
      />
    );
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    const scrollContainer = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    );
    expect(scrollContainer?.scrollTop).toBeGreaterThan(0);
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    scrollTo.mockClear();
    rerender(
      <SequenceViewer
        sequence={{
          ...sequence,
          annotations: [
            { name: 'binding', type: 'misc_feature', start: 1980, end: 2020, direction: 1 },
          ],
        }}
        scrollToPosition={2000}
        scrollAnimate={false}
        onScrollToPositionComplete={onComplete}
      />
    );
    expect(scrollTo).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);

    rerender(<SequenceViewer sequence={sequence} scrollToPosition={null} />);
    rerender(
      <SequenceViewer
        sequence={sequence}
        scrollToPosition={2000}
        scrollAnimate={false}
        onScrollToPositionComplete={onComplete}
      />
    );
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(2));
    expect(scrollTo).toHaveBeenCalled();
  });

  it('finishes an animated jump in the new layout when row geometry changes', async () => {
    let nextFrameId = 0;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = ++nextFrameId;
      frames.set(id, callback);
      return id;
    });
    const cancelFrame = vi.fn((id: number) => frames.delete(id));
    vi.stubGlobal('cancelAnimationFrame', cancelFrame);

    const onComplete = vi.fn();
    const { container } = render(
      <SequenceViewer
        sequence={sequence}
        scrollToPosition={2000}
        onScrollToPositionComplete={onComplete}
      />
    );
    await waitFor(() => expect(frames.size).toBeGreaterThan(0));

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(cancelFrame).toHaveBeenCalled();
    const scrollContainer = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    );
    expect(scrollContainer?.scrollTop).toBeGreaterThan(0);
  });

  it('consumes a new command ID when a batched navigation returns to the rendered position', async () => {
    const firstComplete = vi.fn();
    const intermediateComplete = vi.fn();
    const latestComplete = vi.fn();
    let replaceCommand!: (command: { position: number; id: number }) => void;
    function NavigationOwner() {
      const [command, setCommand] = useState({ position: 2000, id: 1 });
      replaceCommand = setCommand;
      return (
        <SequenceViewer
          sequence={sequence}
          scrollToPosition={command.position}
          scrollCommandId={command.id}
          scrollAnimate={false}
          onScrollToPositionComplete={
            command.id === 1
              ? firstComplete
              : command.id === 2
                ? intermediateComplete
                : latestComplete
          }
        />
      );
    }
    render(<NavigationOwner />);
    await waitFor(() => expect(firstComplete).toHaveBeenCalledTimes(1));

    act(() => {
      replaceCommand({ position: 3000, id: 2 });
      replaceCommand({ position: 2000, id: 3 });
    });
    await waitFor(() => expect(latestComplete).toHaveBeenCalledTimes(1));
    expect(firstComplete).toHaveBeenCalledTimes(1);
    expect(intermediateComplete).not.toHaveBeenCalled();
  });
  it('settles an animated jump within 350 ms when the deadline falls between frames', async () => {
    vi.useFakeTimers({
      toFake: [
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      const viewer = createRef<WorkspaceEditorHandle>();
      const longSequence = {
        ...sequence,
        id: 'long-navigation-deadline',
        sequence: 'ACGT'.repeat(7500),
        length: 30000,
      };
      const { container } = render(<SequenceViewer ref={viewer} sequence={longSequence} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65);
      });
      const viewport = container.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      );
      if (!viewport || !viewer.current) throw new Error('Sequence viewport is unavailable');
      viewport.scrollTop = 10392;
      act(() => viewer.current!.scrollToBiologicalPosition(1001, { animate: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(32);
      });
      expect(viewport.scrollTop).toBeLessThan(10392);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(318);
      });
      const atDeadline = viewport.scrollTop;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });
      expect(Math.abs(viewport.scrollTop - atDeadline)).toBeLessThanOrEqual(0.5);
    } finally {
      vi.useRealTimers();
    }
  });
  it('centers an animated jump requested before measurement on its base after rows move', async () => {
    vi.useFakeTimers({
      toFake: [
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      viewportHeight = 0;
      const viewer = createRef<WorkspaceEditorHandle>();
      const onViewportChange = vi.fn<(range: ViewportRange) => void>();
      const longSequence = {
        ...sequence,
        id: 'long-navigation-relayout',
        sequence: 'ACGT'.repeat(7500),
        length: 30000,
      };
      const view = render(
        <SequenceViewer ref={viewer} sequence={longSequence} onViewportChange={onViewportChange} />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65);
      });
      act(() => viewer.current!.scrollToBiologicalPosition(20001, { animate: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(32);
      });
      viewportHeight = 96;
      view.rerender(
        <SequenceViewer
          ref={viewer}
          sequence={{
            ...longSequence,
            annotations: [
              { name: 'early', type: 'misc_feature', start: 1, end: 1200, direction: 1 },
            ],
          }}
          onViewportChange={onViewportChange}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      const range = onViewportChange.mock.calls.at(-1)![0];
      expect(range.start).toBeLessThanOrEqual(20000);
      expect(range.end).toBeGreaterThanOrEqual(20000);
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not move a detached viewport when the animation deadline expires', async () => {
    vi.useFakeTimers({
      toFake: [
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      const viewer = createRef<WorkspaceEditorHandle>();
      const { container, unmount } = render(<SequenceViewer ref={viewer} sequence={sequence} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65);
      });
      const viewport = container.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      );
      if (!viewport || !viewer.current) throw new Error('Sequence viewport is unavailable');
      act(() => viewer.current!.scrollToBiologicalPosition(3000, { animate: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(32);
      });
      const beforeClose = viewport.scrollTop;
      unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(viewport.scrollTop).toBe(beforeClose);
    } finally {
      vi.useRealTimers();
    }
  });
  it('publishes the moving viewport during animation without a native scroll event', async () => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    });
    try {
      const viewer = createRef<WorkspaceEditorHandle>();
      const onViewportChange = vi.fn<(range: ViewportRange) => void>();
      const { container } = render(
        <SequenceViewer ref={viewer} sequence={sequence} onViewportChange={onViewportChange} />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(64);
      });
      const scrollContainer = container.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      );
      const navigation = viewer.current;
      if (!scrollContainer || !navigation) throw new Error('Sequence viewport is unavailable');
      act(() => navigation.scrollToBiologicalPosition(1000, { animate: false }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(64);
      });
      const initialScrollTop = scrollContainer.scrollTop;
      onViewportChange.mockClear();
      act(() => navigation.scrollToBiologicalPosition(3000, { animate: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(32);
      });
      expect(scrollContainer.scrollTop).toBeGreaterThan(initialScrollTop);
      expect(onViewportChange).toHaveBeenCalledWith(
        expect.objectContaining({ start: expect.any(Number), end: expect.any(Number) }),
        'scroll'
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not resume a controlled animation replaced by its viewport callback', async () => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    });
    try {
      const viewer = createRef<WorkspaceEditorHandle>();
      const onComplete = vi.fn();
      let replaceOnScroll = false;
      let replacementRequests = 0;
      const onViewportChange = (_range: ViewportRange, source?: ViewportChangeSource) => {
        if (!replaceOnScroll || source !== 'scroll') return;
        replaceOnScroll = false;
        replacementRequests += 1;
        viewer.current?.scrollToBiologicalPosition(3000, { animate: true });
      };
      const view = render(
        <SequenceViewer ref={viewer} sequence={sequence} onViewportChange={onViewportChange} />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(64);
      });
      act(() => viewer.current?.scrollToBiologicalPosition(1000, { animate: false }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(64);
      });
      replaceOnScroll = true;
      view.rerender(
        <SequenceViewer
          ref={viewer}
          sequence={sequence}
          onViewportChange={onViewportChange}
          scrollToPosition={2000}
          scrollCommandId={1}
          onScrollToPositionComplete={onComplete}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(replacementRequests).toBe(1);
      expect(onComplete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([false, true])(
    'revokes only its controlled animation with newer imperative motion %s',
    async (newer) => {
      vi.useFakeTimers({
        toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
      });
      try {
        const onComplete = vi.fn();
        const viewer = createRef<WorkspaceEditorHandle>();
        const view = render(<SequenceViewer ref={viewer} sequence={sequence} />);
        const scrollContainer = view.container.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        )!;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(64);
        });
        view.rerender(
          <SequenceViewer
            ref={viewer}
            sequence={sequence}
            scrollToPosition={2000}
            scrollCommandId={1}
            onScrollToPositionComplete={onComplete}
          />
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(64);
        });
        const moving = scrollContainer.scrollTop;
        expect(moving).toBeGreaterThan(0);
        expect(onComplete).not.toHaveBeenCalled();
        if (newer) act(() => viewer.current!.scrollToBiologicalPosition(3000, { animate: true }));
        view.rerender(<SequenceViewer ref={viewer} sequence={sequence} scrollToPosition={null} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(400);
        });
        if (newer) expect(scrollContainer.scrollTop).toBeGreaterThan(moving);
        else expect(scrollContainer.scrollTop).toBe(moving);
        expect(onComplete).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('centers the last base when the scrollport grows before its resize notification', () => {
    viewportHeight = 137;
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      const block = this.firstElementChild as HTMLElement | null;
      const content = block?.firstElementChild as HTMLElement | null;
      const percentBase = block?.style.height === '100%' ? this.clientHeight : 0;
      const minHeight = /^calc\(50% \+ (.+)px\)$/.exec(content?.style.minHeight ?? '');
      return Math.max(
        this.clientHeight,
        Number.parseFloat(content?.style.height || '0'),
        minHeight ? percentBase / 2 + Number(minHeight[1]) : 0
      );
    });
    const viewer = createRef<WorkspaceEditorHandle>();
    const { container } = render(<SequenceViewer ref={viewer} sequence={sequence} />);
    const scroller = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    )!;
    let scrollTop = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, scroller.scrollHeight - scroller.clientHeight));
      },
    });
    const end = container.querySelector<HTMLElement>(
      '[data-testid="sequence-scroll-end-headroom"]'
    )!;
    const centerError = () =>
      Math.abs(
        scroller.scrollTop +
          scroller.clientHeight / 2 -
          Number(end.dataset.lastRowTopY) -
          Number(end.dataset.lastRowHeightPx) / 2
      );

    act(() => viewer.current!.scrollToBiologicalPosition(sequence.length, { animate: false }));
    expect(centerError()).toBeLessThanOrEqual(1);

    viewportHeight = 166;
    let grownError = Number.NaN;
    act(() => {
      viewer.current!.scrollToBiologicalPosition(sequence.length, { animate: false });
      grownError = centerError();
    });
    expect(grownError).toBeLessThanOrEqual(1);
  });
});

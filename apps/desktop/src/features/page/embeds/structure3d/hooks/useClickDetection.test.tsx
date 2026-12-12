// @vitest-environment jsdom

import { act, fireEvent, render, renderHook } from '@testing-library/react';
import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useClickDetection } from './useClickDetection';

function pointerEvent(
  target: Element,
  overrides: Partial<React.PointerEvent> = {}
): React.PointerEvent {
  return {
    button: 0,
    pointerId: 1,
    clientX: 100,
    clientY: 120,
    target,
    stopPropagation: vi.fn(),
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as React.PointerEvent;
}

function readEmptyClickDiagnostics() {
  return (
    window as typeof window & {
      __WAYPOINT_MOLSTAR_EMPTY_CLICK__?: {
        last: {
          stage: string;
          hasHoveredResidue?: boolean;
          hasModifier?: boolean;
          primaryCanvasClassification?: 'empty' | 'non-empty' | 'unknown';
          calledBlankPrimaryCanvasClick?: boolean;
        };
        events: Array<{
          stage: string;
          hasHoveredResidue?: boolean;
          hasModifier?: boolean;
          primaryCanvasClassification?: 'empty' | 'non-empty' | 'unknown';
          calledBlankPrimaryCanvasClick?: boolean;
        }>;
      };
    }
  ).__WAYPOINT_MOLSTAR_EMPTY_CLICK__;
}

function renderViewer() {
  const onRightClick = vi.fn();
  function Viewer() {
    return (
      <div {...useClickDetection({ onRightClick, hasHoveredResidue: false })}>
        <canvas />
      </div>
    );
  }
  const { container, unmount } = render(<Viewer />);
  const canvas = container.querySelector('canvas')!;
  function pointer(type: string, x = 10, pointerId = 1, target: Element = canvas) {
    const event = new MouseEvent(type, {
      button: 2,
      clientX: x,
      clientY: 20,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    fireEvent(target, event);
    return event;
  }
  return { canvas, onRightClick, pointer, unmount };
}

describe('useClickDetection', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (
      window as typeof window & {
        __WAYPOINT_MOLSTAR_EMPTY_CLICK__?: unknown;
      }
    ).__WAYPOINT_MOLSTAR_EMPTY_CLICK__;
  });

  it('preserves selection and lets MolStar receive unmodified primary canvas clicks', () => {
    const canvas = document.createElement('canvas');
    const { result } = renderHook(() =>
      useClickDetection({
        hasHoveredResidue: false,
      })
    );
    const down = pointerEvent(canvas);
    const up = pointerEvent(canvas);

    act(() => {
      result.current.onPointerDownCapture(down);
      result.current.onPointerUpCapture(up);
    });

    expect(down.stopPropagation).not.toHaveBeenCalled();
    expect(up.stopPropagation).not.toHaveBeenCalled();
    expect(readEmptyClickDiagnostics()?.last).toMatchObject({
      stage: 'primary-canvas-click-preserve-selection',
      hasHoveredResidue: false,
      hasModifier: false,
      primaryCanvasClassification: 'unknown',
      calledBlankPrimaryCanvasClick: false,
    });
  });

  it('calls the blank primary canvas handler only when MolStar picking classifies the click as empty', () => {
    const canvas = document.createElement('canvas');
    const onBlankPrimaryCanvasClick = vi.fn();
    const classifyPrimaryCanvasClick = vi.fn(() => 'empty' as const);
    const { result } = renderHook(() =>
      useClickDetection({
        onBlankPrimaryCanvasClick,
        classifyPrimaryCanvasClick,
        hasHoveredResidue: false,
      })
    );

    act(() => {
      result.current.onPointerDownCapture(pointerEvent(canvas));
      result.current.onPointerUpCapture(pointerEvent(canvas));
    });

    expect(classifyPrimaryCanvasClick).toHaveBeenCalledWith({
      target: canvas,
      clientX: 100,
      clientY: 120,
    });
    expect(onBlankPrimaryCanvasClick).toHaveBeenCalledTimes(1);
    expect(readEmptyClickDiagnostics()?.last).toMatchObject({
      stage: 'primary-canvas-click-preserve-selection',
      primaryCanvasClassification: 'empty',
      calledBlankPrimaryCanvasClick: true,
    });
  });

  it('does not call the blank primary canvas handler for non-empty MolStar picks', () => {
    const canvas = document.createElement('canvas');
    const onBlankPrimaryCanvasClick = vi.fn();
    const { result } = renderHook(() =>
      useClickDetection({
        onBlankPrimaryCanvasClick,
        classifyPrimaryCanvasClick: () => 'non-empty',
        hasHoveredResidue: false,
      })
    );

    act(() => {
      result.current.onPointerDownCapture(pointerEvent(canvas));
      result.current.onPointerUpCapture(pointerEvent(canvas));
    });

    expect(onBlankPrimaryCanvasClick).not.toHaveBeenCalled();
    expect(readEmptyClickDiagnostics()?.last).toMatchObject({
      stage: 'primary-canvas-click-preserve-selection',
      primaryCanvasClassification: 'non-empty',
      calledBlankPrimaryCanvasClick: false,
    });
  });

  it('uses the live hover getter instead of stale render-time hover props', () => {
    const canvas = document.createElement('canvas');
    const getHasHoveredResidue = vi.fn(() => false);
    const { result } = renderHook(() =>
      useClickDetection({
        hasHoveredResidue: true,
        getHasHoveredResidue,
      })
    );

    act(() => {
      result.current.onPointerDownCapture(pointerEvent(canvas));
      result.current.onPointerUpCapture(pointerEvent(canvas));
    });

    expect(getHasHoveredResidue).toHaveBeenCalled();
    expect(readEmptyClickDiagnostics()?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'primary-canvas-click-preserve-selection',
          hasHoveredResidue: false,
        }),
      ])
    );
  });

  it('does not classify modified canvas clicks as blank-space preservation clicks', () => {
    const canvas = document.createElement('canvas');
    const { result } = renderHook(() =>
      useClickDetection({
        hasHoveredResidue: true,
      })
    );

    act(() => {
      result.current.onPointerDownCapture(pointerEvent(canvas, { metaKey: true }));
      result.current.onPointerUpCapture(pointerEvent(canvas, { metaKey: true }));
    });

    expect(readEmptyClickDiagnostics()?.events.map((event) => event.stage)).not.toContain(
      'primary-canvas-click-preserve-selection'
    );
    expect(readEmptyClickDiagnostics()?.last).toMatchObject({
      stage: 'left-canvas-pointerup-classified',
      hasModifier: true,
    });
  });

  it('ignores non-canvas clicks for primary canvas preservation diagnostics', () => {
    const div = document.createElement('div');
    const { result } = renderHook(() =>
      useClickDetection({
        hasHoveredResidue: false,
      })
    );

    act(() => {
      result.current.onPointerDownCapture(pointerEvent(div));
      result.current.onPointerUpCapture(pointerEvent(div));
    });

    expect(readEmptyClickDiagnostics()?.events.map((event) => event.stage)).not.toContain(
      'primary-canvas-click-preserve-selection'
    );
  });

  it('lets MolStar receive the full right-button pointer stream and opens once on release', () => {
    const { canvas, onRightClick, pointer } = renderViewer();
    const receive = vi.fn();
    canvas.addEventListener('pointerdown', receive);
    canvas.addEventListener('pointerup', receive);
    pointer('pointerdown');
    pointer('pointerup');
    expect(receive).toHaveBeenCalledTimes(2);
    expect(onRightClick).toHaveBeenCalledTimes(1);
    expect(onRightClick).toHaveBeenCalledWith({ x: 10, y: 20, target: canvas });
  });

  it('suppresses the browser context menu without deciding click versus drag', () => {
    const { onRightClick, pointer } = renderViewer();
    pointer('pointerdown');
    expect(pointer('contextmenu').defaultPrevented).toBe(true);
    expect(onRightClick).not.toHaveBeenCalled();
  });

  it('uses maximum observed movement so drag-out-and-back never becomes a click', () => {
    const { onRightClick, pointer } = renderViewer();
    pointer('pointerdown');
    pointer('pointermove', 40, 1, document.body);
    pointer('pointermove', 10);
    pointer('pointerup');
    expect(onRightClick).not.toHaveBeenCalled();
  });

  it('treats a long stationary right-button hold as a click', () => {
    vi.useFakeTimers();
    const { onRightClick, pointer } = renderViewer();
    pointer('pointerdown');
    vi.advanceTimersByTime(2_000);
    pointer('pointerup');
    expect(onRightClick).toHaveBeenCalledTimes(1);
  });

  it('clears a cancelled right-button gesture and ignores a later release', () => {
    const { onRightClick, pointer } = renderViewer();
    pointer('pointerdown');
    pointer('pointercancel');
    pointer('pointerup');
    expect(onRightClick).not.toHaveBeenCalled();
  });

  it('does not complete a gesture from a different pointer or outside the canvas', () => {
    const { onRightClick, pointer } = renderViewer();
    pointer('pointerdown');
    pointer('pointerup', 10, 2);
    pointer('pointerup', 10, 1, document.body);
    pointer('pointerup');
    expect(onRightClick).not.toHaveBeenCalled();
  });

  it('installs window tracking only during a right-button gesture', () => {
    const subscribe = vi.spyOn(window, 'addEventListener');
    const moves = () => subscribe.mock.calls.filter(([type]) => type === 'pointermove');
    const { pointer } = renderViewer();
    expect(moves()).toHaveLength(0);
    pointer('pointerdown');
    expect(moves()).toHaveLength(1);
    const options = moves()[0][2] as AddEventListenerOptions;
    expect(options.signal?.aborted).toBe(false);
    pointer('pointerup');
    expect(options.signal?.aborted).toBe(true);
  });

  it('releases active gesture listeners on blur and unmount', () => {
    const { onRightClick, pointer, unmount } = renderViewer();
    pointer('pointerdown');
    fireEvent(window, new Event('blur'));
    pointer('pointerup');
    pointer('pointerdown');
    unmount();
    pointer('pointerup', 10, 1, document.body);
    expect(onRightClick).not.toHaveBeenCalled();
  });
});

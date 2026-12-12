import { useEffect, useRef, useCallback } from 'react';

interface PointerStart {
  x: number;
  y: number;
  time: number;
}

const MAX_CLICK_DISTANCE = 5;
const MAX_CLICK_DISTANCE_SQUARED = MAX_CLICK_DISTANCE * MAX_CLICK_DISTANCE;

type ClickDetectionDiagnosticEvent = {
  stage: string;
  at: number;
  button?: number;
  x?: number;
  y?: number;
  targetTag?: string | null;
  isCanvasTarget?: boolean;
  isClick?: boolean;
  hasHoveredResidue?: boolean;
  hasModifier?: boolean;
  primaryCanvasClassification?: 'empty' | 'non-empty' | 'unknown';
  calledBlankPrimaryCanvasClick?: boolean;
};

function isClickEvent(start: PointerStart | null, endX: number, endY: number): boolean {
  if (!start) return false;

  const dx = Math.abs(endX - start.x);
  const dy = Math.abs(endY - start.y);
  const duration = Date.now() - start.time;

  return dx < MAX_CLICK_DISTANCE && dy < MAX_CLICK_DISTANCE && duration < 500;
}

function isCanvasTarget(target: EventTarget | null): boolean {
  return (target as HTMLElement)?.tagName === 'CANVAS';
}

function trackRightClick(
  { pointerId, clientX, clientY }: React.PointerEvent,
  onClick: NonNullable<UseClickDetectionOptions['onRightClick']>
): AbortController {
  const controller = new window.AbortController();
  const options = { capture: true, signal: controller.signal };
  let dragged = false;
  function track(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    const dx = event.clientX - clientX;
    const dy = event.clientY - clientY;
    if (dx * dx + dy * dy > MAX_CLICK_DISTANCE_SQUARED) dragged = true;
  }
  window.addEventListener('pointermove', track, options);
  window.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId !== pointerId) return;
      track(event);
      controller.abort();
      if (!dragged && isCanvasTarget(event.target)) {
        onClick({ x: event.clientX, y: event.clientY, target: event.target });
      }
    },
    options
  );
  window.addEventListener(
    'pointercancel',
    (event) => {
      if (event.pointerId === pointerId) controller.abort();
    },
    options
  );
  window.addEventListener('blur', () => controller.abort(), options);
  return controller;
}

function recordClickDetectionDiagnostic(
  stage: string,
  pointer: React.PointerEvent,
  options: UseClickDetectionOptions,
  details: Partial<ClickDetectionDiagnosticEvent> = {}
): void {
  if (typeof window === 'undefined') return;
  if (!import.meta.env.DEV && import.meta.env.MODE !== 'test') return;
  const testWindow = window as typeof window & {
    __WAYPOINT_MOLSTAR_EMPTY_CLICK__?: {
      last: ClickDetectionDiagnosticEvent;
      events: ClickDetectionDiagnosticEvent[];
    };
  };
  const event: ClickDetectionDiagnosticEvent = {
    stage,
    at: performance.now(),
    button: pointer.button,
    x: pointer.clientX,
    y: pointer.clientY,
    targetTag: (pointer.target as HTMLElement | null)?.tagName ?? null,
    isCanvasTarget: isCanvasTarget(pointer.target),
    hasHoveredResidue: options.getHasHoveredResidue?.() ?? options.hasHoveredResidue,
    ...details,
  };
  const current = testWindow.__WAYPOINT_MOLSTAR_EMPTY_CLICK__;
  testWindow.__WAYPOINT_MOLSTAR_EMPTY_CLICK__ = {
    last: event,
    events: [...(current?.events ?? []), event].slice(-50),
  };
}

interface UseClickDetectionOptions {
  onRightClick?: (position: { x: number; y: number; target: EventTarget | null }) => void;
  onBlankPrimaryCanvasClick?: () => void;
  classifyPrimaryCanvasClick?: (event: {
    target: EventTarget | null;
    clientX: number;
    clientY: number;
  }) => 'empty' | 'non-empty' | 'unknown';
  hasHoveredResidue: boolean;
  getHasHoveredResidue?: () => boolean;
}

interface ClickDetectionHandlers {
  onPointerDownCapture: (e: React.PointerEvent) => void;
  onPointerUpCapture: (e: React.PointerEvent) => void;
  onPointerCancelCapture: (e: React.PointerEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

export function useClickDetection(options: UseClickDetectionOptions): ClickDetectionHandlers {
  const primaryPointerStartRef = useRef<PointerStart | null>(null);
  const secondaryGestureRef = useRef<AbortController | null>(null);
  const latestRef = useRef(options);
  latestRef.current = options;

  useEffect(() => {
    return () => {
      primaryPointerStartRef.current = null;
      secondaryGestureRef.current?.abort();
    };
  }, []);

  const onPointerDownCapture = useCallback((e: React.PointerEvent) => {
    recordClickDetectionDiagnostic('pointerdown', e, latestRef.current);
    if (e.button === 2 && isCanvasTarget(e.target)) {
      secondaryGestureRef.current?.abort();
      secondaryGestureRef.current = trackRightClick(e, (position) =>
        latestRef.current.onRightClick?.(position)
      );
      return;
    }

    if (e.button === 0 && isCanvasTarget(e.target)) {
      primaryPointerStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() };
    }
  }, []);

  const onPointerUpCapture = useCallback((e: React.PointerEvent) => {
    const start = primaryPointerStartRef.current;
    if (e.button === 0) primaryPointerStartRef.current = null;
    const targetIsCanvas = isCanvasTarget(e.target);
    recordClickDetectionDiagnostic('pointerup', e, latestRef.current);

    if (e.button === 0 && targetIsCanvas && start) {
      const isClick = isClickEvent(start, e.clientX, e.clientY);
      const hasModifier = Boolean(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
      recordClickDetectionDiagnostic('left-canvas-pointerup-classified', e, latestRef.current, {
        isClick,
        hasModifier,
      });

      if (isClick && !hasModifier) {
        const classification =
          latestRef.current.classifyPrimaryCanvasClick?.({
            target: e.target,
            clientX: e.clientX,
            clientY: e.clientY,
          }) ?? 'unknown';
        const shouldCallBlankPrimaryCanvasClick = classification === 'empty';
        recordClickDetectionDiagnostic(
          'primary-canvas-click-preserve-selection',
          e,
          latestRef.current,
          {
            isClick: true,
            hasModifier,
            primaryCanvasClassification: classification,
            calledBlankPrimaryCanvasClick: shouldCallBlankPrimaryCanvasClick,
          }
        );
        if (shouldCallBlankPrimaryCanvasClick) {
          latestRef.current.onBlankPrimaryCanvasClick?.();
        }
      }
    }
  }, []);

  const onPointerCancelCapture = useCallback((e: React.PointerEvent) => {
    if (e.button === 0) primaryPointerStartRef.current = null;
  }, []);

  const onContextMenu = useCallback((e: React.MouseEvent) => {
    if (isCanvasTarget(e.target)) {
      e.preventDefault();
    }
  }, []);

  return {
    onPointerDownCapture,
    onPointerUpCapture,
    onPointerCancelCapture,
    onContextMenu,
  };
}

import { useMemo, useRef } from 'react';
import type { RenderedCutSite } from '../restriction-enzymes/drawCutSites';
import type {
  DeletedRange,
  InsertedRange,
  LayoutSnapshot2D,
  PrimerDisplay,
  RenderedGGProductLabel,
  Selection,
} from '../types';

export function useCanvasInteractionTestState(height: number) {
  return {
    selectionCanvasRef: useRef<HTMLCanvasElement | null>(null),
    viewportRef: useRef({ scrollTop: 0, height }),
    drawFnRef: useRef<(() => void) | null>(null),
    drawRafRef: useRef<number | null>(null),
    canvasRectRef: useRef<DOMRect | null>(null),
    hoverCursorRef: useRef<{ x: number; lineIdx: number } | null>(null),
    drawSelectionAndCursorRef: useRef(() => {}),
    isSelectingRef: useRef(false),
    selectionAnchorRef: useRef<number | null>(null),
    liveSelectionRef: useRef<Selection | null>(null),
    editLastDragPositionRef: useRef<number | null>(null),
    editCumulativeDragDeltaRef: useRef(0),
    isHighlightingRef: useRef(false),
    highlightAnchorRef: useRef<number | null>(null),
    lastDragPositionRef: useRef<number | null>(null),
    cumulativeDragDeltaRef: useRef(0),
    highlightedRangeRef: useRef<Selection | null>(null),
    isDraggingHandleRef: useRef<'start' | 'end' | null>(null),
    handleDragAnchorRef: useRef<number | null>(null),
    mouseDownPosRef: useRef<{ x: number; y: number } | null>(null),
    cursorRef: useRef<number | undefined>(undefined),
    cursorVisibleRef: useRef(true),
    insertedRangesRef: useRef<InsertedRange[]>([]),
    deletedRangesRef: useRef<DeletedRange[]>([]),
    renderedPrimersRef: useRef<
      Array<{ primer: PrimerDisplay; x: number; y: number; width: number; height: number }>
    >([]),
    renderedGGLabelsRef: useRef<RenderedGGProductLabel[]>([]),
    renderedCutSitesRef: useRef<RenderedCutSite[]>([]),
    shiftPreviewRef: useRef<{
      hoverPosition: number;
      anchorPosition: number;
      isOptionHeld: boolean;
    } | null>(null),
    linePrimerFlagsMap: useMemo(
      () =>
        new Map<
          LayoutSnapshot2D['lines'][0],
          { hasForwardPrimers: boolean; hasReversePrimers: boolean }
        >(),
      []
    ),
  };
}

import { describe, it, expect } from 'vitest';
import {
  SELECTION_TEST_CASES,
  SEQUENCE_LENGTH,
  scroll,
  getSelectionLength,
  type SelectionState,
  type ScrollState,
} from './selection-edge-cases';

import {
  calculateShiftClickSelection,
  createDirectionalSelection,
  getShiftClickDirection,
} from '../selection-model';

function calculateAnnotationShiftSelection(
  currentSel: SelectionState | null,
  annStart: number,
  annEnd: number,
  seqLen: number,
  scrollState: ScrollState,
  viewCursor: number | null
): SelectionState {
  if (!currentSel) {
    if (viewCursor !== null) {
      return {
        start: Math.min(viewCursor, annStart),
        end: Math.max(viewCursor, annEnd),
      };
    }
    return { start: annStart, end: annEnd };
  }

  if (!currentSel.wraps) {
    const annInsideSelection = annStart >= currentSel.start && annEnd <= currentSel.end;
    if (annInsideSelection) {
      return currentSel;
    }

    const annOverlapsSelection = annStart < currentSel.end && annEnd > currentSel.start;

    if (annOverlapsSelection) {
      return {
        start: Math.min(currentSel.start, annStart),
        end: Math.max(currentSel.end, annEnd),
      };
    }
  }

  const annMid = Math.floor((annStart + annEnd) / 2);
  const { direction, anchor } = getShiftClickDirection(annMid, currentSel, seqLen, scrollState);
  const useForward = direction === 'forward';
  const clickPos = useForward ? annEnd : annStart;
  const edgeDirection = getShiftClickDirection(clickPos, currentSel, seqLen, scrollState).direction;
  const baseRange = createDirectionalSelection(anchor, clickPos, edgeDirection, seqLen);

  if (!baseRange.wraps) {
    return {
      start: Math.min(baseRange.start, annStart),
      end: Math.max(baseRange.end, annEnd),
    };
  } else {
    if (useForward) {
      return {
        start: baseRange.start,
        end: Math.max(baseRange.end, annEnd),
        wraps: true,
      };
    } else {
      return {
        start: Math.min(baseRange.start, annStart),
        end: baseRange.end,
        wraps: true,
      };
    }
  }
}

function calculateHandleDrag(
  currentSel: SelectionState,
  edge: 'start' | 'end',
  newPosition: number,
  _seqLen: number
): SelectionState {
  const anchor = edge === 'start' ? currentSel.end : currentSel.start;

  let newSel: SelectionState;
  if (edge === 'start') {
    newSel = { start: newPosition, end: anchor };
  } else {
    newSel = { start: anchor, end: newPosition };
  }

  if (newSel.start > newSel.end) {
    newSel = { ...newSel, wraps: true };
  }

  return newSel;
}

describe('Selection Direction Logic', () => {
  describe('Simple Extensions (no scroll)', () => {
    it('should extend right with shorter arc', () => {
      const result = getShiftClickDirection(
        6000,
        { start: 5000, end: 5500 },
        SEQUENCE_LENGTH,
        scroll(0)
      );
      expect(result.direction).toBe('forward');
      expect(result.anchor).toBe(5000);
    });

    it('should extend left with shorter arc', () => {
      const result = getShiftClickDirection(
        4500,
        { start: 5000, end: 5500 },
        SEQUENCE_LENGTH,
        scroll(0)
      );
      expect(result.direction).toBe('backward');
      expect(result.anchor).toBe(5500);
    });
  });

  describe('Long Arc WITHOUT Origin Crossing', () => {
    it('should use direct forward path when scrolled forward', () => {
      const result = getShiftClickDirection(
        8000,
        { start: 1000, end: 2000 },
        SEQUENCE_LENGTH,
        scroll(5000)
      );
      expect(result.direction).toBe('forward');
      expect(result.anchor).toBe(1000);
    });

    it('should use direct backward path when scrolled backward', () => {
      const result = getShiftClickDirection(
        2000,
        { start: 8000, end: 9000 },
        SEQUENCE_LENGTH,
        scroll(-6000)
      );
      expect(result.direction).toBe('backward');
      expect(result.anchor).toBe(9000);
    });
  });

  describe('Origin Crossing', () => {
    it('should extend forward through origin when crossed', () => {
      const result = getShiftClickDirection(
        200,
        { start: 9500, end: 9800 },
        SEQUENCE_LENGTH,
        scroll(1000, 'forward')
      );
      expect(result.direction).toBe('forward');
      expect(result.anchor).toBe(9500);
    });

    it('should extend backward through origin when crossed', () => {
      const result = getShiftClickDirection(
        9500,
        { start: 100, end: 200 },
        SEQUENCE_LENGTH,
        scroll(-2000, 'backward')
      );
      expect(result.direction).toBe('backward');
      expect(result.anchor).toBe(200);
    });
  });

  describe('Contradictory Scroll', () => {
    it('should fallback to shorter arc when scroll contradicts position', () => {
      const result = getShiftClickDirection(
        3000,
        { start: 5000, end: 5500 },
        SEQUENCE_LENGTH,
        scroll(3000)
      );
      expect(result.direction).toBe('backward');
      expect(result.anchor).toBe(5500);
    });
  });
});

describe('Handle Drag', () => {
  it('should preserve wrapping when dragging wrapping selection', () => {
    const result = calculateHandleDrag(
      { start: 9000, end: 500, wraps: true },
      'end',
      1000,
      SEQUENCE_LENGTH
    );
    expect(result.start).toBe(9000);
    expect(result.end).toBe(1000);
    expect(result.wraps).toBe(true);
  });

  it('should create wrapping selection when dragging past origin', () => {
    const result = calculateHandleDrag({ start: 9000, end: 9500 }, 'end', 500, SEQUENCE_LENGTH);
    expect(result.start).toBe(9000);
    expect(result.end).toBe(500);
    expect(result.wraps).toBe(true);
  });

  it('should unwrap selection when start crosses end', () => {
    const result = calculateHandleDrag(
      { start: 9500, end: 500, wraps: true },
      'start',
      200,
      SEQUENCE_LENGTH
    );
    expect(result.start).toBe(200);
    expect(result.end).toBe(500);
    expect(result.wraps).toBeUndefined();
  });
});

describe('Annotation Shift-Click', () => {
  it('should include full annotation in simple extension', () => {
    const result = calculateAnnotationShiftSelection(
      { start: 1000, end: 2000 },
      3000,
      3500,
      SEQUENCE_LENGTH,
      scroll(0),
      null
    );
    expect(result.start).toBe(1000);
    expect(result.end).toBe(3500);
  });

  it('should NOT create >100% selection when crossing origin', () => {
    const result = calculateAnnotationShiftSelection(
      { start: 500, end: 1000 },
      9500,
      9700,
      SEQUENCE_LENGTH,
      scroll(-2000, 'backward'),
      null
    );

    const length = getSelectionLength(result, SEQUENCE_LENGTH);
    expect(length).toBeLessThanOrEqual(SEQUENCE_LENGTH);

    expect(result.wraps).toBe(true);
    expect(result.start).toBeLessThanOrEqual(9500);
  });
});

describe('All Edge Cases', () => {
  for (const testCase of SELECTION_TEST_CASES) {
    it(`${testCase.id}: ${testCase.description}`, () => {
      let result: SelectionState;

      switch (testCase.action.type) {
        case 'shift-click': {
          if (!testCase.initialSelection) {
            const cursor = testCase.viewCursor ?? testCase.action.position;
            result = {
              start: Math.min(cursor, testCase.action.position),
              end: Math.max(cursor, testCase.action.position),
            };
          } else {
            result = calculateShiftClickSelection(
              testCase.action.position,
              testCase.initialSelection,
              SEQUENCE_LENGTH,
              testCase.scrollState
            );
          }
          break;
        }
        case 'shift-click-annotation': {
          result = calculateAnnotationShiftSelection(
            testCase.initialSelection,
            testCase.action.annStart,
            testCase.action.annEnd,
            SEQUENCE_LENGTH,
            testCase.scrollState,
            testCase.viewCursor ?? null
          );
          break;
        }
        case 'handle-drag': {
          result = calculateHandleDrag(
            testCase.initialSelection!,
            testCase.action.edge,
            testCase.action.newPosition,
            SEQUENCE_LENGTH
          );
          break;
        }
      }

      expect(result.start).toBe(testCase.expected.start);
      expect(result.end).toBe(testCase.expected.end);
      expect(result.wraps ?? false).toBe(testCase.expected.wraps ?? false);
      expect(getSelectionLength(result, SEQUENCE_LENGTH)).toBeLessThanOrEqual(SEQUENCE_LENGTH);
    });
  }
});

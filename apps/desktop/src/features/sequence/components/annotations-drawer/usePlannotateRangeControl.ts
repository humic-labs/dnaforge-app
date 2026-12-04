import { useCallback, useEffect, useState } from 'react';
import type { AnnotationRange } from './helpers';
import { displayRangeToWire, type WireRange } from './plannotate-range';

export interface PlannotateRangeControl {
  enabled: boolean;
  startText: string;
  endText: string;
  wraps: boolean;
  hasSelection: boolean;
  setEnabled: (value: boolean) => void;
  setStartText: (value: string) => void;
  setEndText: (value: string) => void;
  range: WireRange | null;
}

export function usePlannotateRangeControl(
  currentSelectionRange: AnnotationRange | null | undefined,
  selectionWraps: boolean,
  sequenceLength: number,
  previousRange?: WireRange | null,
  requireScope = false
): PlannotateRangeControl {
  const [enabled, setEnabled] = useState(Boolean(previousRange) || requireScope);
  const [startText, setStartTextState] = useState(
    previousRange ? String(previousRange.start + 1) : ''
  );
  const [endText, setEndTextState] = useState(previousRange ? String(previousRange.end) : '');
  const [dirty, setDirty] = useState(Boolean(previousRange) || requireScope);

  const selStart = currentSelectionRange?.start;
  const selEnd = currentSelectionRange?.end;
  const hasSelection = !selectionWraps && selStart != null && selEnd != null;

  useEffect(() => {
    if (dirty) return;
    if (selectionWraps || selStart == null || selEnd == null) {
      setStartTextState('');
      setEndTextState('');
      return;
    }
    setStartTextState(String(selStart));
    setEndTextState(String(selEnd));
  }, [dirty, selectionWraps, selStart, selEnd]);

  const setStartText = useCallback(
    (value: string) => {
      setDirty(!(value === '' && endText === ''));
      setStartTextState(value);
    },
    [endText]
  );

  const setEndText = useCallback(
    (value: string) => {
      setDirty(!(value === '' && startText === ''));
      setEndTextState(value);
    },
    [startText]
  );

  return {
    enabled,
    startText,
    endText,
    wraps: selectionWraps,
    hasSelection,
    setEnabled,
    setStartText,
    setEndText,
    range: displayRangeToWire(startText, endText, sequenceLength),
  };
}

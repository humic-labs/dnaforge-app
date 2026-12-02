/**
 * @vitest-environment jsdom
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Annotation } from '@waypoint/sequence-utils';
import { useEditorState } from './useEditorState';

describe('useEditorState external annotation synchronization', () => {
  it('syncs external annotation updates even when initialSequence is unchanged', () => {
    const initialAnnotations: Annotation[] = [
      { name: 'feat-1', type: 'gene', start: 1, end: 4, direction: 1 },
    ];
    const updatedAnnotations: Annotation[] = [
      ...initialAnnotations,
      { name: 'feat-2', type: 'promoter', start: 5, end: 8, direction: 1 },
    ];
    const onAnnotationsChange = vi.fn();

    const { result, rerender } = renderHook(
      ({ seq, anns }: { seq: string; anns: Annotation[] }) =>
        useEditorState(seq, anns, undefined, onAnnotationsChange),
      { initialProps: { seq: 'ATGCATGC', anns: initialAnnotations } }
    );

    expect(result.current.state.annotations).toEqual(initialAnnotations);

    rerender({ seq: 'ATGCATGC', anns: updatedAnnotations });

    expect(result.current.state.annotations).toEqual(updatedAnnotations);
    expect(result.current.state.isDirty).toBe(false);
    expect(onAnnotationsChange).not.toHaveBeenCalled();
  });
});

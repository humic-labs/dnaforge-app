// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSequenceMinimapSizing } from './useSequenceMinimapSizing';

describe('alignment pane space during window resize', () => {
  it('shares a compressed stacked viewport without overwriting the saved pane size', () => {
    const patchSeqView = vi.fn();
    const { result, rerender } = renderHook(
      ({ availableHeight }) =>
        useSequenceMinimapSizing({
          sequenceViewportScopeKey: 'saved-read',
          seqView: { minimapHeight: 352, minimapGeometryHeight: 280, webglMorph: 0 },
          patchSeqView,
          stackedPanes: { availableHeight, minimumSequenceHeight: 280, sharedReadViewer: true },
        }),
      { initialProps: { availableHeight: 194 } }
    );
    expect(result.current.minimapHeight).toBe(75);
    expect(result.current.minMinimapHeight).toBe(75);
    expect(result.current.minimapGeometryHeight).toBe(280);
    rerender({ availableHeight: 700 });
    expect(result.current.minimapHeight).toBe(352);
    expect(result.current.minMinimapHeight).toBe(180);
    expect(patchSeqView).not.toHaveBeenCalled();
  });

  it('caps the displayed map without replacing its saved size', () => {
    const patchSeqView = vi.fn();
    const { result, rerender } = renderHook(
      ({ availableHeight }) =>
        useSequenceMinimapSizing({
          sequenceViewportScopeKey: 'existing-gallery',
          seqView: { minimapHeight: 352, minimapGeometryHeight: 280, webglMorph: 0 },
          patchSeqView,
          stackedPanes: { availableHeight, minimumSequenceHeight: 280, sharedReadViewer: true },
        }),
      { initialProps: { availableHeight: 577 } }
    );
    expect(result.current.minimapHeight).toBe(297);
    expect(result.current.minimapGeometryHeight).toBe(280);
    expect(patchSeqView).not.toHaveBeenCalled();
    rerender({ availableHeight: 684 });
    expect(result.current.minimapHeight).toBe(352);
    expect(patchSeqView).not.toHaveBeenCalled();
  });
});

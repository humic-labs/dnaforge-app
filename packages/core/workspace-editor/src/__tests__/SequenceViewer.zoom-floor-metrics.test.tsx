/** @vitest-environment jsdom */
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SequenceViewer } from '../SequenceViewer';
import { shortSequence } from '../testing/short-wrapped-zoom';

describe('wrapped fit boundary during zoom-dependent metric changes', () => {
  it('retains its minimum when zooming in changes glyph sizes and visible detail tracks', () => {
    const onMinZoomChange = vi.fn();
    const sequence = { ...shortSequence, circular: true };
    const view = (zoom: number) => (
      <SequenceViewer
        sequence={sequence}
        zoomLevel={zoom}
        onMinZoomChange={onMinZoomChange}
        config={{
          charWidth: (8 * zoom) / 100,
          rowHeight: (20 * zoom) / 100,
          fontSize: (11 * zoom) / 100,
          showReverseComplement: zoom > 30,
          showPrimers: zoom > 30,
          showResidueNumbers: zoom > 30,
        }}
      />
    );
    const { rerender } = render(view(20));
    expect(onMinZoomChange).toHaveBeenLastCalledWith(20);
    rerender(view(40));
    expect(onMinZoomChange).toHaveBeenLastCalledWith(20);
    rerender(view(20));
    expect(onMinZoomChange).toHaveBeenLastCalledWith(20);
  });
});

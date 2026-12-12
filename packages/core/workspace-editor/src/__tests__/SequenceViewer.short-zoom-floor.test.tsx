/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SequenceViewer } from '../SequenceViewer';
import { shortSequence } from '../testing/short-wrapped-zoom';

describe('short wrapped sequence zoom boundary', () => {
  it.each([false, true])(
    'does not automatically zoom in an already-fitting sequence (circular=%s)',
    (circular) => {
      const onZoomLevelChange = vi.fn();
      render(
        <SequenceViewer
          sequence={{ ...shortSequence, circular }}
          zoomLevel={20}
          onZoomLevelChange={onZoomLevelChange}
        />
      );
      expect(onZoomLevelChange).not.toHaveBeenCalled();
    }
  );

  it('stops repeated zoom-out requests at one boundary without ratcheting upward', () => {
    const reported: number[] = [];
    const sequence = { ...shortSequence, circular: true };
    function Controlled() {
      const [zoom, setZoom] = useState(20);
      return (
        <>
          <output data-testid="current-zoom">{zoom}</output>
          <button onClick={() => setZoom((current) => current / 2)}>Zoom out request</button>
          <SequenceViewer
            sequence={sequence}
            zoomLevel={zoom}
            onZoomLevelChange={(next) => {
              reported.push(next);
              setZoom(next);
            }}
          />
        </>
      );
    }
    render(<Controlled />);
    expect(screen.getByTestId('current-zoom').textContent).toBe('20');
    for (let attempt = 0; attempt < 5; attempt++) {
      fireEvent.click(screen.getByRole('button', { name: 'Zoom out request' }));
      expect(screen.getByTestId('current-zoom').textContent).toBe('20');
    }
    expect(reported.every((zoom) => zoom <= 20)).toBe(true);
  });
});

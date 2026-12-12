/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { testSequenceRecord } from '@waypoint/sequence-utils/test-support';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { advanceFrames, latestDraw } from '../testing/wrapped-zoom-frames';
import { SequenceViewer } from '../SequenceViewer';

it('keeps the finite wrapped origin at the top-left during off-center zoom and release', () => {
  const sequence = testSequenceRecord({
    id: 'pinned-origin',
    name: 'pinned-origin',
    sequence: 'ACGT'.repeat(1000),
  });
  function Viewer() {
    const [zoom, setZoom] = useState(100);
    return (
      <SequenceViewer
        sequence={sequence}
        zoomLevel={zoom}
        config={{ charWidth: (8 * zoom) / 100, rowHeight: (20 * zoom) / 100 }}
        onZoomLevelChange={setZoom}
      />
    );
  }
  render(<Viewer />);
  const origin = () => {
    const { layout } = latestDraw();
    const first = layout.lines.find((row) => row.startPos === 0)!;
    return {
      topBp: layout.summary!.topBp,
      x: first.xOffset ?? 0,
      topSpace: layout.viewportOriginOffset ?? 0,
    };
  };
  expect(origin()).toEqual({ topBp: 0, x: 0, topSpace: 0 });
  fireEvent.wheel(screen.getByTestId('sequence-scroll-container'), {
    deltaY: 60,
    ctrlKey: true,
    clientX: 431,
    clientY: 48,
  });
  advanceFrames(30, () => expect(origin()).toEqual({ topBp: 0, x: 0, topSpace: 0 }));
  expect(latestDraw().config.charWidth).toBeLessThan(8);
});

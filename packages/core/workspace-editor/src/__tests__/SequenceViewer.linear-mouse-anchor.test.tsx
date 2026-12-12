/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { testSequenceRecord } from '@waypoint/sequence-utils/test-support';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { advanceFrames, latestDraw } from '../testing/wrapped-zoom-frames';
import { SequenceViewer } from '../SequenceViewer';
import { bpAtCursorForZoom } from '../zoom-hit-testing';
import { computeLineTrackPositions } from '../line-track-layout';

function renderLinearViewer() {
  const sequence = testSequenceRecord({
    id: 'linear-mouse-anchor',
    name: 'linear-mouse-anchor',
    sequence: 'ACGTTGCAAC'.repeat(400),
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
  return screen.getByTestId('sequence-scroll-container');
}

function pinnedOrigin() {
  const { layout } = latestDraw();
  const first = layout.lines.find((row) => row.lineIndex === 0);
  return {
    firstStart: first ? first.startPos : 0,
    firstX: first?.xOffset ?? 0,
    topSpace: layout.viewportOriginOffset ?? 0,
  };
}

it.each([
  ['in', -6],
  ['out', 6],
])('keeps the base under an off-center pointer while zooming %s a linear wrap', (_, deltaY) => {
  const container = renderLinearViewer();
  container.scrollTop = 1200;
  fireEvent.scroll(container);
  advanceFrames(4, () => undefined);
  const { layout, config } = latestDraw();
  const row = layout.lines.find((line) => line.startPos <= 1550 && line.endPos > 1550)!;
  const tracks = computeLineTrackPositions(row, config);
  const point = {
    clientX:
      config.marginLeft + (row.xOffset ?? 0) + (1550 - row.startPos + 0.2) * config.charWidth,
    clientY: tracks.sequenceY + config.rowHeight / 2 - container.scrollTop,
  };
  const baseAt = () =>
    bpAtCursorForZoom(
      latestDraw().layout,
      latestDraw().config,
      container,
      point.clientX,
      point.clientY
    );
  const anchored = baseAt();
  expect(anchored).toBe(1550);
  const startWidth = latestDraw().config.charWidth;
  const pinned = () => expect(pinnedOrigin()).toEqual({ firstStart: 0, firstX: 0, topSpace: 0 });
  for (let step = 0; step < 6; step++) {
    fireEvent.wheel(container, { deltaY, ctrlKey: true, ...point });
    advanceFrames(12, pinned);
    expect(baseAt()).toBe(anchored);
  }
  advanceFrames(30, pinned);
  expect(baseAt()).toBe(anchored);
  expect(latestDraw().config.charWidth).not.toBeCloseTo(startWidth, 3);
});

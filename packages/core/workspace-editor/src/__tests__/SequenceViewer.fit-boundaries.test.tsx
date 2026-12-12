/** @vitest-environment jsdom */
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { SequenceViewer } from '../SequenceViewer';
import { DEFAULT_EDITOR_CONFIG } from '../types';
import { deriveSequenceLodLevel, MIN_ZOOM } from '../zoom-math';
import { setMeasuredViewport } from './short-wrapped-zoom';

const fixtures = join(__dirname, '../../../../../test-fixtures/sequences');
const plasmid = 'circular/pUC19.gb';
const chromosome = 'circular/ecoli-mg1655-complete.gb';
const medium = 'circular/perf-medium-synthetic.gb';
const region = 'linear/ecoli-mg1655-region.gb';
const shortLinear = 'linear/mg1655-thrL-multi-xref-synthetic.gb';

function openSequence(file: string, initialZoom: number) {
  const sequence = parseGenBankFull(readFileSync(join(fixtures, file), 'utf8'));
  const minimum = vi.fn<(zoom: number) => void>();
  const correction = vi.fn<(zoom: number) => void>();
  const viewer = (zoom: number) => {
    const scale = zoom / 100;
    const metrics = {
      charWidth: DEFAULT_EDITOR_CONFIG.charWidth * scale,
      rowHeight: DEFAULT_EDITOR_CONFIG.rowHeight * scale,
      fontSize: DEFAULT_EDITOR_CONFIG.fontSize * scale,
    };
    return (
      <SequenceViewer
        sequence={sequence}
        zoomLevel={zoom}
        config={{ ...metrics, lodLevel: deriveSequenceLodLevel(metrics) }}
        onMinZoomChange={minimum}
        onZoomLevelChange={correction}
      />
    );
  };
  const { rerender } = render(viewer(initialZoom));
  return { minimum, correction, changeZoom: (zoom: number) => rerender(viewer(zoom)) };
}

it.each([
  [plasmid, 1200, 600, 1, 1],
  [plasmid, 1200, 600, MIN_ZOOM, MIN_ZOOM],
  [plasmid, 1200, 300, 1, 1],
  [plasmid, 1200, 1200, 1, 1],
  [medium, 1200, 600, MIN_ZOOM, MIN_ZOOM],
  [chromosome, 1800, 800, 2.5, MIN_ZOOM],
  [region, 1200, 600, MIN_ZOOM, MIN_ZOOM],
  [region, 1200, 300, 50, MIN_ZOOM],
  [shortLinear, 1200, 600, 1, MIN_ZOOM],
  [shortLinear, 1200, 100, MIN_ZOOM, MIN_ZOOM],
] as const)(
  '%s at %i×%i and %s%% reports %s%% as its minimum',
  (file, width, height, zoom, expected) => {
    setMeasuredViewport(width, height);
    const { minimum, correction } = openSequence(file, zoom);
    expect(minimum).toHaveBeenLastCalledWith(expected);
    expect(correction).not.toHaveBeenCalled();
  }
);

it.each([
  [region, 600, [100, 80, 50, 25, 10, 5, 1, MIN_ZOOM]],
  [medium, 100, [100, 50]],
  [chromosome, 600, [100, 80, 50, 25, 10, 5, 1, MIN_ZOOM]],
] as const)(
  '%s retains each requested zoom while its content fills the viewport',
  (file, height, targets) => {
    setMeasuredViewport(1200, height);
    const { minimum, correction, changeZoom } = openSequence(file, targets[0]);
    for (const zoom of targets) {
      changeZoom(zoom);
      expect(correction).not.toHaveBeenCalled();
      expect(minimum.mock.lastCall?.[0]).toBeLessThanOrEqual(zoom);
    }
  }
);

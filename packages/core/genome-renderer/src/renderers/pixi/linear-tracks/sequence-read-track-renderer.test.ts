// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Graphics, Text } from 'pixi.js';
import type { SequenceReadTrackData } from './sequence-read-track-renderer';
import type { TrackPaintArgs } from './types';
import { SEQUENCE_FONT_FAMILY, webglThemeForMode } from '../shared/theme';

let ReadRenderer: typeof import('./sequence-read-track-renderer').PixiSequenceReadTrackRenderer;
beforeAll(async () => {
  vi.stubGlobal('CanvasRenderingContext2D', class {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((type) =>
    type === '2d'
      ? ({
          measureText: (text: string) => ({ width: text.length * 6 }),
          scale() {},
          fillText() {},
          clearRect() {},
        } as unknown as CanvasRenderingContext2D)
      : null
  );
  ReadRenderer = (await import('./sequence-read-track-renderer')).PixiSequenceReadTrackRenderer;
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const chromosome = { id: 'ref', displayName: 'ref', cytobands: [], length: 10 };
const theme = webglThemeForMode('light');
const read: Extract<SequenceReadTrackData, { kind: 'sanger' }> = {
  kind: 'sanger',
  label: 'read',
  sequence: 'aC',
  trace: {
    channels: { A: [10, 100], C: [5, 0], G: [0, 0], T: [0, 100] },
    peakPositions: [0, 1],
    maxValue: 100,
    baseOrder: 'ACGT',
  },
  quality: [40, 40],
  baseToColumn: [0, 1],
  mutationColumns: [],
  deletionColumns: [],
  mixedCalls: new Map([[0, 'M']]),
};

function draw(
  data: SequenceReadTrackData,
  scale: number,
  offset = 0,
  selectionSegments?: TrackPaintArgs['selectionSegments'],
  labelPlacement: 'gutter' | 'canvas' = 'canvas',
  height = 138
) {
  const renderer = new ReadRenderer('chromatogram', labelPlacement);
  const container = renderer.mount({ theme, chromosome });
  const background = container.children[0] as Graphics;
  const backgroundRect = vi.spyOn(background, 'rect');
  const backgroundFill = vi.spyOn(background, 'fill');
  const marks = container.children[1] as Graphics;
  const markRect = vi.spyOn(marks, 'rect');
  const markMove = vi.spyOn(marks, 'moveTo');
  const markLine = vi.spyOn(marks, 'lineTo');
  const curves = container.children[2] as Graphics;
  const moveTo = vi.spyOn(curves, 'moveTo');
  const lineTo = vi.spyOn(curves, 'lineTo');
  const rect = vi.spyOn(curves, 'rect');
  renderer.paint({
    container,
    chromosome,
    theme,
    data,
    selectionSegments,
    pathMapper: {
      pixelsPerBp: scale,
      sequenceFontSize: 11,
      rowHeight: 14,
      sequenceOpacity: 1,
      sequenceVisible: scale >= 4,
      bpLeftX: (column: number) => column * scale + offset,
    },
    viewportWidthPx: scale * chromosome.length,
    layoutEntry: { height },
    viewportBpRange: { start: 0, end: chromosome.length },
  } as TrackPaintArgs<SequenceReadTrackData>);
  return {
    container,
    moveTo,
    lineTo,
    rect,
    markRect,
    markMove,
    markLine,
    backgroundRect,
    backgroundFill,
    diagnostics: renderer.getDiagnostics(container),
  };
}

it('paints the selected columns in the background beneath the called letters, quality and peaks', () => {
  const painted = draw(read, 8, 0, [[1, 2]]);
  expect(painted.backgroundRect.mock.calls).not.toContainEqual([0, 0, 80, 138]);
  expect(painted.backgroundRect.mock.calls).toContainEqual([8, 0, 8, 138]);
  expect(painted.backgroundFill).toHaveBeenCalledWith({
    color: theme.selectionFill,
    alpha: theme.selectionFillAlpha,
  });
  expect(painted.lineTo.mock.calls.length).toBeGreaterThan(0);
  expect(painted.diagnostics).toMatchObject({ baseGlyphs: 2, qualityBars: 2 });
});

it('uses the full read band when its name is in the gutter', () => {
  const trace = draw(read, 8, 0, [[1, 2]], 'gutter', 126);
  const labels = (container: typeof trace.container) =>
    container.children.filter((child): child is Text => 'text' in child && child.visible);
  expect(labels(trace.container).map((glyph) => glyph.text)).not.toContain(read.label);
  expect(trace.lineTo.mock.calls).toContainEqual([12, 2]);
  expect(trace.backgroundRect.mock.calls).toContainEqual([8, 0, 8, 126]);
  const alignment = {
    kind: 'alignment' as const,
    label: 'read name',
    alignedReference: 'A',
    alignedQuery: 'T',
  };
  const row = draw(alignment, 8, 0, undefined, 'gutter', 32);
  expect(labels(row.container).map((glyph) => [glyph.text, glyph.y])).toEqual([['T', 16]]);
  expect(row.markRect.mock.calls).toContainEqual([0, 6, 8, 19]);
  const named = draw(alignment, 8, 0, undefined, 'canvas', 42);
  expect(labels(named.container).map((glyph) => [glyph.text, glyph.y])).toEqual([
    ['read name', 3],
    ['T', 29],
  ]);
});

it('amplifies weak peaks and clips the strongest peaks inside their own band', () => {
  const normal = draw(read, 8);
  const amplified = draw({ ...read, gain: 8 }, 8);
  expect(normal.lineTo.mock.calls).toContainEqual([4, expect.closeTo(88.7, 6)]);
  expect(amplified.lineTo.mock.calls).toContainEqual([4, expect.closeTo(30.6, 6)]);
  expect(amplified.lineTo.mock.calls).toContainEqual([12, 14]);
  expect(amplified.diagnostics).toMatchObject({ qualityBars: 2, baseGlyphs: 2, mixedCalls: 1 });
  expect(read.trace.channels.A).toEqual([10, 100]);
});

it('keeps quality below the waveform and samples tied to the read during fractional pans', () => {
  const panned = draw({ ...read, quality: [20, 40] }, 8, 0.375);
  expect(panned.markRect.mock.calls).toContainEqual([0.375, 109, 8, 11]);
  expect(panned.markRect.mock.calls).toContainEqual([8.375, 98, 8, 22]);
  const original = draw(read, 8);
  expect(panned.lineTo.mock.calls).toEqual(
    original.lineTo.mock.calls.map(([x, y]) => [x + 0.375, y])
  );
  expect(panned.lineTo.mock.calls).toContainEqual([5.375, expect.closeTo(79.3625, 6)]);
});

it('starts a separate curve after a deletion instead of drawing through its column', () => {
  const gap = draw({ ...read, baseToColumn: [0, 2], deletionColumns: [1] }, 8);
  expect(gap.moveTo.mock.calls.filter(([x]) => x === 16)).toHaveLength(4);
  expect(gap.lineTo.mock.calls.some(([x]) => x > 8 && x < 16)).toBe(false);
});

it('paints internal aligned gaps without creating quality, peaks or letters beyond coverage', () => {
  const data = { ...read, gapped: true, baseToColumn: [2, 5], deletionColumns: [3] };
  const result = draw(data, 8);
  const gaps = result.container.children.filter((child) => 'text' in child && child.text === '-');
  expect(gaps.map((glyph) => glyph.x)).toEqual([28, 36]);
  expect(result.diagnostics).toMatchObject({ baseGlyphs: 4, qualityBars: 2, deletionColumns: 1 });
  expect(result.lineTo.mock.calls.some(([x]) => x > 24 && x < 40)).toBe(false);
  expect(draw({ ...data, gapped: false }, 8).diagnostics?.baseGlyphs).toBe(2);
});

it('draws both covered portions of a circular overview and leaves the intervening span empty', () => {
  const wrapped = draw({ ...read, baseToColumn: [8, 11], cycleLength: 10 }, 1);
  expect(wrapped.rect).not.toHaveBeenCalled();
  expect(wrapped.diagnostics).toMatchObject({ channelStrokes: 4, baseGlyphs: 0 });
  expect(wrapped.moveTo.mock.calls.map(([x]) => x)).toEqual([8, 1, 8, 1, 8, 1, 8, 1]);
  expect(wrapped.lineTo.mock.calls.every(([x]) => x <= 2 || x >= 8)).toBe(true);
  expect(new Set(wrapped.lineTo.mock.calls.map(([, y]) => y)).size).toBeGreaterThan(1);
});

it('retains a visible called-base glyph as the first displayed column changes', () => {
  const renderer = new ReadRenderer();
  const container = renderer.mount({ theme, chromosome });
  const paintWindow = (start: number, end: number) =>
    renderer.paint({
      container,
      chromosome,
      theme,
      data: read,
      pathMapper: {
        pixelsPerBp: 8,
        sequenceFontSize: 11,
        rowHeight: 14,
        sequenceOpacity: 1,
        sequenceVisible: true,
        bpLeftX: (column: number) => (column - start) * 8,
      },
      viewportWidthPx: (end - start) * 8,
      layoutEntry: { height: 138 },
      viewportBpRange: { start, end },
    } as TrackPaintArgs<SequenceReadTrackData>);
  paintWindow(0, 2);
  const letter = (value: string) =>
    container.children.find((child) => 'text' in child && child.text === value) as Text;
  const second = letter('C');
  const mixed = letter('a');
  expect(mixed.style.fontFamily).toBe(SEQUENCE_FONT_FAMILY);
  expect(mixed.tint).toBe(0xb45309);
  expect(mixed.anchor.x).toBe(0.5);
  expect(mixed.x).toBe(4);
  const firstX = second.x;
  paintWindow(1, 2);
  expect(letter('C')).toBe(second);
  expect(second.visible).toBe(true);
  expect(second.x).toBe(firstX - 8);
  expect(mixed.visible).toBe(false);
  paintWindow(0, 2);
  expect(letter('a')).toBe(mixed);
  expect(mixed.visible).toBe(true);
});

it('draws only covered consensus columns at base and overview zoom', () => {
  const data: SequenceReadTrackData = {
    kind: 'alignment',
    label: 'Consensus',
    alignedReference: 'AACCGGTTAA',
    alignedQuery: '---T-G----',
    coveredColumns: [{ start: 3, end: 6 }],
  };
  const bases = draw(data, 8);
  expect(bases.diagnostics).toMatchObject({ baseGlyphs: 3, mutationColumns: 2 });
  const overview = draw(data, 1);
  expect(overview.markRect).not.toHaveBeenCalled();
  expect(overview.markMove.mock.calls).toEqual([
    [3, 29],
    [3.5, 26.5],
    [4.5, 26.5],
  ]);
  expect(overview.markLine.mock.calls).toEqual([
    [6, 29],
    [3.5, 31.5],
    [4.5, 31.5],
  ]);
});

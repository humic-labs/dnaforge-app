import { describe, expect, it } from 'vitest';
import type { AnnotatedSequence } from '@waypoint/sequence-utils';
import { computeSequenceLayoutImpl } from '../useSequenceLayout';
import { circularBufferResizeScrollTop } from '../circular-buffer-rows';
import { bpForAbsoluteRowIndex, absoluteRowIndexForY, yForAbsoluteRowIndex } from '../layout-utils';
import { DEFAULT_EDITOR_CONFIG, type SequenceLayoutSummary } from '../types';

const VIEWPORT_HEIGHT = 688;
const cpr = 48;
const sequence: AnnotatedSequence = {
  id: 'circular-buffer-resize',
  name: 'circular-buffer-resize',
  sequence: 'ACGT'.repeat(1200),
  length: 4800,
  circular: true,
  annotations: [
    { id: 'a', name: 'a', type: 'gene', start: 100, end: 400, direction: 1 },
    { id: 'b', name: 'b', type: 'gene', start: 2300, end: 2900, direction: -1 },
    { id: 'c', name: 'c', type: 'CDS', start: 4600, end: 4790, direction: 1 },
  ],
};

function layoutWithBuffer(virtualRows: number, topBp = 2400) {
  return computeSequenceLayoutImpl(
    sequence,
    { ...DEFAULT_EDITOR_CONFIG, charsPerLine: cpr },
    0,
    virtualRows,
    [],
    false,
    [],
    topBp
  ).summary!;
}

function visibleRows(summary: SequenceLayoutSummary, scrollTop: number) {
  const rows: Array<{ copy: number; bp: number; y: number }> = [];
  for (
    let row = absoluteRowIndexForY(scrollTop, summary);
    row < summary.totalRows && yForAbsoluteRowIndex(row, summary) < scrollTop + VIEWPORT_HEIGHT;
    row++
  ) {
    rows.push({
      copy: Math.floor((row - summary.topBufferCount) / summary.realRowCount),
      bp: bpForAbsoluteRowIndex(row, summary),
      y: yForAbsoluteRowIndex(row, summary) - scrollTop,
    });
  }
  return rows;
}

describe('circular buffer resize keeps the presented rows in place', () => {
  const small = layoutWithBuffer(30);
  const large = layoutWithBuffer(33);

  it('uses layouts whose rows differ in height, so a uniform pitch cannot pass', () => {
    expect(new Set(Array.from(small.rowHeights)).size).toBeGreaterThan(1);
    expect(large.topBufferCount - small.topBufferCount).toBe(3);
  });

  for (const [from, to, label] of [
    [small, large, 'grows'],
    [large, small, 'shrinks'],
  ] as const) {
    it(`keeps every visible row at its screen offset when the top buffer ${label}`, () => {
      const firstReal = yForAbsoluteRowIndex(from.topBufferCount, from);
      const origin = yForAbsoluteRowIndex(from.topBufferCount + Math.ceil(2400 / cpr), from);
      for (const scrollTop of [firstReal - 500.5, firstReal + 37, origin - 300, origin + 12.25]) {
        expect(visibleRows(to, scrollTop)).not.toEqual(visibleRows(from, scrollTop));
        const next = circularBufferResizeScrollTop(from, to, scrollTop);
        expect(next).not.toBeNull();
        expect(visibleRows(to, next!)).toEqual(visibleRows(from, scrollTop));
      }
    });
  }

  it('leaves layouts with a different origin, row width or unchanged buffer to other owners', () => {
    expect(circularBufferResizeScrollTop(small, small, 4000)).toBeNull();
    expect(circularBufferResizeScrollTop(small, layoutWithBuffer(33, 2448), 4000)).toBeNull();
    const narrower = computeSequenceLayoutImpl(
      sequence,
      { ...DEFAULT_EDITOR_CONFIG, charsPerLine: 40 },
      0,
      33,
      [],
      false,
      [],
      2400
    ).summary!;
    expect(circularBufferResizeScrollTop(small, narrower, 4000)).toBeNull();
    expect(circularBufferResizeScrollTop(undefined, large, 4000)).toBeNull();
  });
});

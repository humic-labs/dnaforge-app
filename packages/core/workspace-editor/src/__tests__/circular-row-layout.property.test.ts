import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AnnotatedSequence, Annotation } from '@waypoint/sequence-utils';
import { computeSequenceLayoutImpl } from '../useSequenceLayout';
import {
  computeCircularVirtualRowCount,
  estimateCircularBufferRowPitch,
} from '../circular-buffer-rows';
import {
  absoluteRowIndexForBp,
  absoluteRowIndexForY,
  approximateAbsoluteRowIndexForY,
  approximateYForAbsoluteRowIndex,
  bpForAbsoluteRowIndex,
  bpForY,
  calculateVisibleRange,
  continuousCircularScrollY,
  findLineByAbsoluteIndex,
  getScrollYForSequencePosition,
  getSequencePositionAtScrollY,
  hasCircularScrollBuffers,
  rowPitchPx,
  yForAbsoluteRowIndex,
  yForBp,
} from '../layout-utils';
import {
  DEFAULT_EDITOR_CONFIG,
  type LayoutSnapshot2D,
  type SequenceLayoutSummary,
  type WorkspaceEditorConfig,
} from '../types';

interface CircularScenario {
  length: number;
  cpr: number;
  origin: number;
  annotations: Annotation[];
}

const mod = (value: number, n: number) => ((value % n) + n) % n;

const circularScenario: fc.Arbitrary<CircularScenario> = fc
  .record({
    length: fc.integer({ min: 24, max: 2400 }),
    cpr: fc.integer({ min: 12, max: 120 }),
  })
  .chain(({ length, cpr }) =>
    fc.record({
      length: fc.constant(length),
      cpr: fc.constant(cpr),
      origin: fc.integer({ min: 0, max: length - 1 }),
      annotations: fc.array(
        fc
          .record({
            start: fc.integer({ min: 1, max: length }),
            span: fc.integer({ min: 0, max: Math.max(0, Math.floor(length / 2)) }),
            type: fc.constantFrom('gene', 'CDS', 'misc_feature', 'promoter'),
            direction: fc.constantFrom(1 as const, -1 as const),
          })
          .map(({ start, span, type, direction }) => ({
            id: 'feature',
            name: 'feature',
            type,
            start,
            end: Math.min(length, start + span),
            direction,
          })),
        { maxLength: 5 }
      ),
    })
  );

function sequenceFor(scenario: CircularScenario): AnnotatedSequence {
  return {
    id: 'circular-property',
    name: 'circular-property',
    sequence: 'ACGTTGCA'.repeat(Math.ceil(scenario.length / 8)).slice(0, scenario.length),
    length: scenario.length,
    circular: true,
    annotations: scenario.annotations.map((annotation, index) => ({
      ...annotation,
      id: `feature-${index}`,
      name: `feature-${index}`,
    })),
  };
}

function layoutFor(scenario: CircularScenario, virtualRows: number): LayoutSnapshot2D {
  return computeSequenceLayoutImpl(
    sequenceFor(scenario),
    { ...DEFAULT_EDITOR_CONFIG, charsPerLine: scenario.cpr },
    0,
    virtualRows,
    [],
    false,
    [],
    scenario.origin
  );
}

function presentedRows(summary: SequenceLayoutSummary, scrollTop: number, height: number) {
  const rows: Array<{ bp: number; height: number; screenY: number }> = [];
  for (let row = absoluteRowIndexForY(scrollTop, summary); row < summary.totalRows; row++) {
    const top = yForAbsoluteRowIndex(row, summary);
    if (top >= scrollTop + height - 1e-6) break;
    if (top + summary.rowHeights[row] <= scrollTop + 1e-6) continue;
    rows.push({
      bp: bpForAbsoluteRowIndex(row, summary),
      height: summary.rowHeights[row],
      screenY: top - scrollTop,
    });
  }
  return rows;
}

function expectSameRows(
  actual: ReturnType<typeof presentedRows>,
  expected: ReturnType<typeof presentedRows>
) {
  expect(actual.map(({ bp, height }) => ({ bp, height }))).toEqual(
    expected.map(({ bp, height }) => ({ bp, height }))
  );
  expect(
    actual.filter((row, index) => Math.abs(row.screenY - expected[index].screenY) > 1e-6)
  ).toEqual([]);
}

const virtualRows = fc.integer({ min: 30, max: 90 });

const indices = (count: number) => Array.from({ length: count }, (_, index) => index);

describe('circular row layout properties', () => {
  it('starts every row a whole number of rows from the origin and keeps its drawn line in step', () => {
    fc.assert(
      fc.property(circularScenario, virtualRows, (scenario, buffer) => {
        const layout = layoutFor(scenario, buffer);
        const summary = layout.summary!;
        expect(summary.topBp).toBe(scenario.origin);
        expect(summary.topBufferCount).toBe(buffer);
        expect(summary.bottomBufferCount).toBe(buffer);
        expect(summary.realRowCount).toBe(Math.ceil(scenario.length / scenario.cpr));
        expect(summary.totalRows).toBe(2 * buffer + summary.realRowCount);
        expect(hasCircularScrollBuffers(layout)).toBe(true);
        expect(layout.firstRealRowIndex).toBe(buffer);
        expect(layout.firstBottomBufferIndex).toBe(buffer + summary.realRowCount);
        expect(layout.lines).toHaveLength(summary.totalRows);
        const rows = indices(summary.totalRows);
        const starts = rows.map((row) =>
          mod(scenario.origin + (row - summary.topBufferCount) * scenario.cpr, scenario.length)
        );
        expect(rows.map((row) => bpForAbsoluteRowIndex(row, summary))).toEqual(starts);
        expect(layout.lines.map((line) => [line.lineIndex, line.startPos, line.y])).toEqual(
          rows.map((row) => [row, starts[row], yForAbsoluteRowIndex(row, summary)])
        );
        expect(bpForAbsoluteRowIndex(-1, summary)).toBe(-1);
        expect(bpForAbsoluteRowIndex(summary.totalRows, summary)).toBe(-1);
      })
    );
  });

  it('places every base in exactly the real row whose window contains it', () => {
    fc.assert(
      fc.property(circularScenario, virtualRows, (scenario, buffer) => {
        const summary = layoutFor(scenario, buffer).summary!;
        const bases = indices(scenario.length);
        const rows = bases.map(
          (bp) =>
            summary.topBufferCount +
            Math.floor(mod(bp - scenario.origin, scenario.length) / scenario.cpr)
        );
        expect(bases.map((bp) => absoluteRowIndexForBp(bp, summary))).toEqual(rows);
        expect(bases.map((bp) => absoluteRowIndexForBp(bp + scenario.length, summary))).toEqual(
          rows
        );
        expect(bases.map((bp) => absoluteRowIndexForBp(bp - scenario.length, summary))).toEqual(
          rows
        );
        expect(bases.map((bp) => yForBp(bp, summary))).toEqual(
          rows.map((row) => yForAbsoluteRowIndex(row, summary))
        );
      })
    );
  });

  it('maps every scroll offset to the row drawn there and back', () => {
    fc.assert(
      fc.property(
        circularScenario,
        virtualRows,
        fc.double({ min: 0, max: 1, noNaN: true }),
        (scenario, buffer, fraction) => {
          const summary = layoutFor(scenario, buffer).summary!;
          const rows = indices(summary.totalRows);
          const tops = rows.map((row) => yForAbsoluteRowIndex(row, summary));
          const bottoms = rows.map((row) => yForAbsoluteRowIndex(row + 1, summary));
          expect(rows.filter((row) => !(bottoms[row] > tops[row]))).toEqual([]);
          expect(tops.map((top) => absoluteRowIndexForY(top, summary))).toEqual(rows);
          expect(
            rows.map((row) => absoluteRowIndexForY((tops[row] + bottoms[row]) / 2, summary))
          ).toEqual(rows);
          const first = yForAbsoluteRowIndex(0, summary);
          const end = yForAbsoluteRowIndex(summary.totalRows, summary);
          const y = first + fraction * (end - first);
          const row = absoluteRowIndexForY(y, summary);
          expect(yForAbsoluteRowIndex(row, summary)).toBeLessThanOrEqual(y);
          if (row < summary.totalRows - 1) {
            expect(yForAbsoluteRowIndex(row + 1, summary)).toBeGreaterThan(y);
          }
          expect(bpForY(y, summary)).toBe(bpForAbsoluteRowIndex(row, summary));
          expect(absoluteRowIndexForY(first - 1, summary)).toBe(0);
          expect(absoluteRowIndexForY(end + 1, summary)).toBe(summary.totalRows - 1);
        }
      )
    );
  });

  it('scrolls to a base inside the row that holds it and reads row starts back exactly', () => {
    fc.assert(
      fc.property(
        circularScenario,
        virtualRows,
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        (scenario, buffer, fraction) => {
          const layout = layoutFor(scenario, buffer);
          const summary = layout.summary!;
          const bp = Math.floor(fraction * scenario.length);
          fc.pre(scenario.cpr < scenario.length);
          const y = getScrollYForSequencePosition(bp, layout, true)!;
          const row = absoluteRowIndexForBp(bp, summary);
          expect(y).toBeGreaterThanOrEqual(yForAbsoluteRowIndex(row, summary));
          expect(y).toBeLessThan(yForAbsoluteRowIndex(row + 1, summary));
          const rows = indices(summary.totalRows);
          expect(
            rows.map((r) => getSequencePositionAtScrollY(yForAbsoluteRowIndex(r, summary), layout))
          ).toEqual(rows.map((r) => bpForAbsoluteRowIndex(r, summary)));
          const continuous = continuousCircularScrollY(bp, layout)!;
          expect(continuous).toBeGreaterThanOrEqual(layout.realRowsStartY!);
          expect(continuous).toBeLessThan(layout.bottomBufferStartY!);
          expect(continuousCircularScrollY(scenario.origin, layout)).toBe(layout.realRowsStartY);
        }
      )
    );
  });

  it('shifts every row by the padding difference when only the padding changes', () => {
    fc.assert(
      fc.property(
        circularScenario,
        virtualRows,
        virtualRows,
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: 120, max: 1600 }),
        (scenario, before, after, fraction, viewportHeight) => {
          const previous = layoutFor(scenario, before).summary!;
          const next = layoutFor(scenario, after).summary!;
          const shift = next.topBufferCount - previous.topBufferCount;
          expect(shift).toBe(after - before);
          const aligned = indices(previous.totalRows).filter(
            (row) => row + shift >= 0 && row + shift < next.totalRows
          );
          expect(
            aligned.map((row) => [
              bpForAbsoluteRowIndex(row + shift, next),
              next.rowHeights[row + shift],
            ])
          ).toEqual(
            aligned.map((row) => [bpForAbsoluteRowIndex(row, previous), previous.rowHeights[row]])
          );
          const scrollRange = yForAbsoluteRowIndex(previous.totalRows, previous) - viewportHeight;
          const scrollTop = fraction * Math.max(0, scrollRange);
          const anchor = absoluteRowIndexForY(scrollTop, previous);
          const moved = anchor + shift;
          const lastShown = absoluteRowIndexForY(scrollTop + viewportHeight, previous);
          fc.pre(moved >= 0 && lastShown + shift < next.totalRows);
          const kept =
            yForAbsoluteRowIndex(moved, next) + scrollTop - yForAbsoluteRowIndex(anchor, previous);
          const shown = presentedRows(previous, scrollTop, viewportHeight);
          const presented = presentedRows(next, kept, viewportHeight);
          fc.pre(shown.length > 0);
          const common = Math.min(shown.length, presented.length);
          expect(common).toBeGreaterThan(0);
          expectSameRows(presented.slice(0, common), shown.slice(0, common));
        }
      )
    );
  });
});

describe('circular padding size properties', () => {
  const displayConfig: fc.Arbitrary<WorkspaceEditorConfig> = fc
    .record({
      rowHeight: fc.double({ min: 0, max: 80, noNaN: true }),
      lodLevel: fc.constantFrom('detail' as const, 'feature' as const, 'density' as const),
      overviewLod: fc.boolean(),
    })
    .map((overrides) => ({ ...DEFAULT_EDITOR_CONFIG, ...overrides }));

  it('pads at least three viewports of estimated rows and never fewer than thirty', () => {
    fc.assert(
      fc.property(
        displayConfig,
        fc.double({ min: 0, max: 12000, noNaN: true }),
        (config, height) => {
          const rows = computeCircularVirtualRowCount(config, height);
          if (config.overviewLod || config.lodLevel === 'density') {
            expect(rows).toBe(0);
            return;
          }
          const pitch = estimateCircularBufferRowPitch(config);
          expect(pitch).toBeGreaterThanOrEqual(60);
          expect(pitch).toBeGreaterThanOrEqual(2 * config.rowHeight);
          expect(Number.isInteger(rows)).toBe(true);
          expect(rows).toBeGreaterThanOrEqual(30);
          expect(rows * pitch).toBeGreaterThanOrEqual(3 * height);
          expect(rows * pitch).toBeLessThanOrEqual(Math.max(30 * pitch, 3 * (height + pitch)));
        }
      )
    );
  });

  it('never shrinks the padding when the viewport grows', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -20, max: 80, noNaN: true }),
        fc.double({ min: -100, max: 5000, noNaN: true }),
        fc.double({ min: -100, max: 5000, noNaN: true }),
        (rowHeight, a, b) => {
          const config = { ...DEFAULT_EDITOR_CONFIG, rowHeight };
          const [low, high] = a <= b ? [a, b] : [b, a];
          expect(computeCircularVirtualRowCount(config, high)).toBeGreaterThanOrEqual(
            computeCircularVirtualRowCount(config, low)
          );
          if (low <= 0) {
            expect(computeCircularVirtualRowCount(config, low)).toBe(30);
          }
        }
      )
    );
  });
});

describe('linear, zero-buffer circular, and sparse viewport row layout properties', () => {
  const linearScenario = fc
    .record({
      length: fc.integer({ min: 24, max: 2000 }),
      cpr: fc.integer({ min: 12, max: 120 }),
    })
    .chain(({ length, cpr }) =>
      fc.record({
        length: fc.constant(length),
        cpr: fc.constant(cpr),
        annotations: fc.array(
          fc
            .record({
              start: fc.integer({ min: 1, max: length }),
              span: fc.integer({ min: 0, max: Math.max(0, Math.floor(length / 3)) }),
              type: fc.constantFrom('gene', 'CDS', 'misc_feature'),
              direction: fc.constantFrom(1 as const, -1 as const),
            })
            .map(({ start, span, type, direction }, index) => ({
              id: `lin-${index}`,
              name: `lin-${index}`,
              type,
              start,
              end: Math.min(length, start + span),
              direction,
            })),
          { maxLength: 4 }
        ),
      })
    );

  function linearSequenceFor(scenario: {
    length: number;
    annotations: Annotation[];
  }): AnnotatedSequence {
    return {
      id: 'linear-property',
      name: 'linear-property',
      sequence: 'ACGTTGCA'.repeat(Math.ceil(scenario.length / 8)).slice(0, scenario.length),
      length: scenario.length,
      circular: false,
      annotations: scenario.annotations,
    };
  }

  it('keeps linear layout summary, bounds rejection, and approximate Y helpers consistent', () => {
    fc.assert(
      fc.property(linearScenario, (scenario) => {
        const layout = computeSequenceLayoutImpl(linearSequenceFor(scenario), {
          ...DEFAULT_EDITOR_CONFIG,
          charsPerLine: scenario.cpr,
        });
        const summary = layout.summary!;
        expect(summary.isCircular).toBe(false);
        expect(summary.topBufferCount).toBe(0);
        expect(summary.bottomBufferCount).toBe(0);
        expect(summary.realRowCount).toBe(Math.ceil(scenario.length / scenario.cpr));
        expect(summary.totalRows).toBe(summary.realRowCount);
        expect(layout.lines).toHaveLength(summary.totalRows);
        expect(hasCircularScrollBuffers(layout)).toBe(false);
        expect(hasCircularScrollBuffers(null)).toBe(false);
        expect(continuousCircularScrollY(0, layout)).toBeNull();

        for (let row = 0; row < summary.totalRows; row++) {
          const line = layout.lines[row];
          expect(bpForAbsoluteRowIndex(row, summary)).toBe(line.startPos);
          expect(absoluteRowIndexForBp(line.startPos, summary)).toBe(row);
          expect(yForBp(line.startPos, summary)).toBe(yForAbsoluteRowIndex(row, summary));
          expect(findLineByAbsoluteIndex(layout.lines, row)).toBe(line);
        }

        expect(absoluteRowIndexForBp(-1, summary)).toBe(-1);
        expect(absoluteRowIndexForBp(scenario.length, summary)).toBe(-1);
        expect(absoluteRowIndexForBp(scenario.length + 50, summary)).toBe(-1);
        expect(yForBp(-1, summary)).toBeNull();
        expect(yForBp(scenario.length, summary)).toBeNull();
        expect(bpForAbsoluteRowIndex(-1, summary)).toBe(-1);
        expect(bpForAbsoluteRowIndex(summary.totalRows, summary)).toBe(-1);

        let prevApproxY = approximateYForAbsoluteRowIndex(0, summary);
        const perRow = summary.avgRowHeight + summary.rowGapPx;
        expect(prevApproxY).toBe(summary.topPaddingPx);
        expect(approximateYForAbsoluteRowIndex(-1, summary)).toBe(summary.topPaddingPx);
        expect(approximateAbsoluteRowIndexForY(summary.topPaddingPx - 10, summary)).toBe(0);
        expect(approximateAbsoluteRowIndexForY(summary.topPaddingPx, summary)).toBe(0);
        expect(
          approximateAbsoluteRowIndexForY(summary.topPaddingPx + 50, {
            ...summary,
            avgRowHeight: 0,
            rowGapPx: 0,
          })
        ).toBe(0);
        for (let row = 0; row < summary.totalRows; row++) {
          const approxY = approximateYForAbsoluteRowIndex(row, summary);
          expect(approxY).toBeCloseTo(summary.topPaddingPx + row * perRow, 6);
          if (row > 0) expect(approxY).toBeGreaterThan(prevApproxY);
          prevApproxY = approxY;
          expect(approximateAbsoluteRowIndexForY(approxY + perRow * 0.5, summary)).toBe(row);
        }
        expect(
          approximateAbsoluteRowIndexForY(
            approximateYForAbsoluteRowIndex(summary.totalRows + 5, summary),
            summary
          )
        ).toBe(summary.totalRows - 1);
        expect(getSequencePositionAtScrollY(0, null)).toBeNull();
        expect(getScrollYForSequencePosition(0, null)).toBeNull();
        expect(calculateVisibleRange(0, 200, [], scenario.length, false, summary)).toBeNull();
      })
    );
  });

  it('disables circular scroll buffers when virtualRowCount is zero while preserving real rows', () => {
    fc.assert(
      fc.property(circularScenario, (scenario) => {
        const layout = layoutFor(scenario, 0);
        const summary = layout.summary!;
        expect(summary.isCircular).toBe(true);
        expect(summary.topBufferCount).toBe(0);
        expect(summary.bottomBufferCount).toBe(0);
        expect(summary.totalRows).toBe(summary.realRowCount);
        expect(layout.firstRealRowIndex).toBe(0);
        expect(layout.firstBottomBufferIndex).toBe(layout.lines.length);
        expect(hasCircularScrollBuffers(layout)).toBe(false);
        expect(continuousCircularScrollY(scenario.origin, layout)).toBeNull();
        for (let row = 0; row < summary.totalRows; row++) {
          expect(bpForAbsoluteRowIndex(row, summary)).toBe(layout.lines[row].startPos);
          expect(absoluteRowIndexForBp(layout.lines[row].startPos, summary)).toBe(row);
        }
      })
    );
  });

  it('resolves visible range, scroll position, and bp scroll targets from summary geometry when emitOnlyViewportLines is true', () => {
    const sparseScenario = fc
      .record({
        length: fc.integer({ min: 400, max: 2400 }),
        cpr: fc.integer({ min: 20, max: 100 }),
        circular: fc.boolean(),
        viewportHeight: fc.integer({ min: 100, max: 600 }),
      })
      .filter(({ length, cpr }) => Math.ceil(length / cpr) >= 6)
      .chain(({ length, cpr, circular, viewportHeight }) => {
        const virtualRowCount = circular ? 10 : 0;
        const totalRows = Math.ceil(length / cpr) + 2 * virtualRowCount;
        return fc.record({
          length: fc.constant(length),
          cpr: fc.constant(cpr),
          circular: fc.constant(circular),
          virtualRowCount: fc.constant(virtualRowCount),
          viewportHeight: fc.constant(viewportHeight),
          origin: circular ? fc.integer({ min: 0, max: length - 1 }) : fc.constant(0),
          firstRow: fc.integer({ min: 1, max: Math.max(1, totalRows - 4) }),
          windowSpan: fc.integer({ min: 1, max: 3 }),
          probeFraction: fc.double({ min: 0, max: 0.99, noNaN: true }),
        });
      });

    fc.assert(
      fc.property(
        sparseScenario,
        ({
          length,
          cpr,
          circular,
          virtualRowCount,
          viewportHeight,
          origin,
          firstRow,
          windowSpan,
          probeFraction,
        }) => {
          const seq: AnnotatedSequence = {
            id: 'sparse-property',
            name: 'sparse-property',
            sequence: 'ACGTTGCA'.repeat(Math.ceil(length / 8)).slice(0, length),
            length,
            circular,
            annotations: [],
          };
          const config = { ...DEFAULT_EDITOR_CONFIG, charsPerLine: cpr };
          const full = computeSequenceLayoutImpl(
            seq,
            config,
            0,
            virtualRowCount,
            [],
            false,
            [],
            origin
          );
          const totalRows = full.summary!.totalRows;
          const lastRow = Math.min(totalRows - 2, firstRow + windowSpan);
          fc.pre(lastRow >= firstRow && lastRow < totalRows - 1);

          const scoped = computeSequenceLayoutImpl(
            seq,
            config,
            0,
            virtualRowCount,
            [],
            false,
            [],
            origin,
            { firstRowIndex: firstRow, lastRowIndex: lastRow, emitOnlyViewportLines: true }
          );
          const summary = scoped.summary!;
          expect(scoped.lines.map((line) => line.lineIndex)).toEqual(
            Array.from({ length: lastRow - firstRow + 1 }, (_, i) => firstRow + i)
          );
          expect(findLineByAbsoluteIndex(scoped.lines, firstRow)?.lineIndex).toBe(firstRow);
          expect(findLineByAbsoluteIndex(scoped.lines, lastRow + 1)).toBeUndefined();

          const probeRows = [0, firstRow, lastRow, lastRow + 1, totalRows - 1];
          for (const row of probeRows) {
            const topY = yForAbsoluteRowIndex(row, summary);
            const midY = topY + probeFraction * rowPitchPx(row, summary);
            expect(getSequencePositionAtScrollY(topY, scoped)).toBe(
              getSequencePositionAtScrollY(topY, full)
            );
            expect(getSequencePositionAtScrollY(midY, scoped)).toBe(
              getSequencePositionAtScrollY(midY, full)
            );
            const scopedRange = calculateVisibleRange(
              topY,
              viewportHeight,
              scoped.lines,
              length,
              circular,
              summary
            );
            const fullRange = calculateVisibleRange(
              topY,
              viewportHeight,
              full.lines,
              length,
              circular,
              full.summary
            );
            expect(scopedRange).toEqual(fullRange);
            expect(scopedRange?.startPos).toBe(bpForAbsoluteRowIndex(row, summary));
            const midRange = calculateVisibleRange(
              midY,
              viewportHeight,
              scoped.lines,
              length,
              circular,
              summary
            );
            const expectedRowStart = bpForAbsoluteRowIndex(row, summary);
            const expectedChars = circular ? cpr : Math.max(1, Math.min(cpr, length - expectedRowStart));
            expect(midRange?.startPos).toBe(
              (expectedRowStart + Math.floor(probeFraction * expectedChars)) % length
            );
          }

          const omittedRow = totalRows - 1;
          const bpInOmitted = bpForAbsoluteRowIndex(omittedRow, summary);
          const targetRow = absoluteRowIndexForBp(bpInOmitted, summary);
          const scrollY = getScrollYForSequencePosition(bpInOmitted, scoped, true)!;
          expect(scrollY).toBeGreaterThanOrEqual(yForAbsoluteRowIndex(targetRow, summary));
          expect(scrollY).toBeLessThan(yForAbsoluteRowIndex(targetRow + 1, summary));
          const realRowStartBp = bpForAbsoluteRowIndex(targetRow, summary);
          expect(getScrollYForSequencePosition(realRowStartBp, scoped, true)).toBe(
            yForAbsoluteRowIndex(targetRow, summary)
          );
        }
      )
    );
  });
});

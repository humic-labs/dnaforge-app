import { describe, expect, it } from 'vitest';
import {
  computeColumnOffsets,
  computeRowDomTop,
  computeRowGutterWidth,
  computeVirtualScrollMetrics,
  computeVisibleColumnRange,
  computeVisibleRowRange,
  domTopToVirtualTop,
  MAX_DOM_SCROLL_HEIGHT,
  VIRTUAL_ROW_HEIGHT,
  virtualTopToDomTop,
} from './virtual-tabular-scroll';

describe('virtual-tabular-scroll', () => {
  it('handles 0 rows cleanly', () => {
    const metrics = computeVirtualScrollMetrics(0, 600);
    expect(metrics).toEqual({
      actualHeight: 0,
      domHeight: 0,
      maxVirtualTop: 0,
      maxDomTop: 0,
      isScaled: false,
      scale: 1,
    });
    expect(domTopToVirtualTop(50, metrics)).toBe(0);
    expect(virtualTopToDomTop(50, metrics)).toBe(0);
    expect(computeVisibleRowRange(0, 600, 0)).toEqual({ startRow: 0, endRow: 0 });
  });

  it('uses 1:1 native scrolling for 12,025 and 385,740 rows', () => {
    for (const totalRows of [12_025, 385_740]) {
      const metrics = computeVirtualScrollMetrics(totalRows, 600);
      expect(metrics.isScaled).toBe(false);
      expect(metrics.scale).toBe(1);
      expect(metrics.domHeight).toBe(totalRows * VIRTUAL_ROW_HEIGHT);
      expect(metrics.actualHeight).toBe(totalRows * VIRTUAL_ROW_HEIGHT);
      expect(domTopToVirtualTop(123_456, metrics)).toBe(123_456);
      expect(virtualTopToDomTop(123_456, metrics)).toBe(123_456);
      expect(computeRowDomTop(500, 10_000, 10_000, metrics)).toBe(500 * VIRTUAL_ROW_HEIGHT);
    }
  });

  it('switches to scaled virtual scrolling for 1,000,000 rows without exceeding MAX_DOM_SCROLL_HEIGHT', () => {
    const metrics = computeVirtualScrollMetrics(1_000_000, 600);
    expect(metrics.isScaled).toBe(true);
    expect(metrics.domHeight).toBe(MAX_DOM_SCROLL_HEIGHT);
    expect(metrics.actualHeight).toBe(1_000_000 * VIRTUAL_ROW_HEIGHT);
    expect(metrics.scale).toBeGreaterThan(1);

    const midVirtual = metrics.maxVirtualTop / 2;
    const midDom = virtualTopToDomTop(midVirtual, metrics);
    expect(domTopToVirtualTop(midDom, metrics)).toBeCloseTo(midVirtual, 3);
  });

  it('round-trips 100,000,000 rows at top, middle, and bottom with exact last row visible', () => {
    const totalRows = 100_000_000;
    const viewportHeight = 560;
    const metrics = computeVirtualScrollMetrics(totalRows, viewportHeight);
    expect(metrics.isScaled).toBe(true);
    expect(metrics.domHeight).toBe(MAX_DOM_SCROLL_HEIGHT);

    expect(virtualTopToDomTop(0, metrics)).toBe(0);
    expect(domTopToVirtualTop(0, metrics)).toBe(0);

    const midVirtual = Math.floor(metrics.maxVirtualTop / 2);
    const midDom = virtualTopToDomTop(midVirtual, metrics);
    expect(domTopToVirtualTop(midDom, metrics)).toBeCloseTo(midVirtual, 2);

    const bottomDom = virtualTopToDomTop(metrics.maxVirtualTop, metrics);
    expect(bottomDom).toBe(metrics.maxDomTop);
    expect(domTopToVirtualTop(bottomDom, metrics)).toBe(metrics.maxVirtualTop);

    const bottomRange = computeVisibleRowRange(metrics.maxVirtualTop, viewportHeight, totalRows, 8);
    expect(bottomRange.endRow).toBe(totalRows);
    expect(bottomRange.startRow).toBeLessThan(totalRows - 1);

    const lastRowDomTop = computeRowDomTop(
      totalRows - 1,
      metrics.maxVirtualTop,
      bottomDom,
      metrics
    );
    expect(lastRowDomTop).toBe(metrics.domHeight - VIRTUAL_ROW_HEIGHT);
    expect(lastRowDomTop + VIRTUAL_ROW_HEIGHT).toBe(metrics.domHeight);
  });

  it('handles degenerate scaled metrics when maxDomTop is 0', () => {
    const metrics = computeVirtualScrollMetrics(1_000_000, MAX_DOM_SCROLL_HEIGHT + 100);
    expect(metrics.isScaled).toBe(true);
    expect(metrics.maxDomTop).toBe(0);
    expect(domTopToVirtualTop(100, metrics)).toBe(0);
  });

  it('binary-searches visible column ranges across 5,000 columns', () => {
    const totalCols = 5_000;
    const { offsets, totalWidth } = computeColumnOffsets(totalCols, (col) =>
      col % 3 === 0 ? 120 : 80
    );
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBe(120);
    expect(offsets[2]).toBe(200);
    expect(totalWidth).toBeGreaterThan(totalCols * 80);

    const startRange = computeVisibleColumnRange(0, 800, offsets, totalCols, 4);
    expect(startRange.startCol).toBe(0);
    expect(startRange.endCol).toBeGreaterThan(8);
    expect(startRange.endCol).toBeLessThan(20);

    const targetCol = 2_500;
    const midScrollLeft = offsets[targetCol] + 10;
    const midRange = computeVisibleColumnRange(midScrollLeft, 600, offsets, totalCols, 4);
    expect(midRange.startCol).toBe(targetCol - 4);
    expect(midRange.endCol).toBeGreaterThan(targetCol + 5);
    expect(midRange.endCol).toBeLessThan(targetCol + 20);

    const endRange = computeVisibleColumnRange(totalWidth - 200, 600, offsets, totalCols, 4);
    expect(endRange.endCol).toBe(totalCols);
    expect(endRange.startCol).toBeGreaterThan(totalCols - 15);
  });

  it('computes row gutter width tiers accurately', () => {
    expect(computeRowGutterWidth(1)).toBe(40);
    expect(computeRowGutterWidth(999)).toBe(40);
    expect(computeRowGutterWidth(1_000)).toBe(52);
    expect(computeRowGutterWidth(99_999)).toBe(52);
    expect(computeRowGutterWidth(100_000)).toBe(64);
    expect(computeRowGutterWidth(9_999_999)).toBe(64);
    expect(computeRowGutterWidth(10_000_000)).toBe(76);
    expect(computeRowGutterWidth(1_000_000_000)).toBe(76);
  });
});

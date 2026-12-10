export const VIRTUAL_ROW_HEIGHT = 28;
export const MAX_DOM_SCROLL_HEIGHT = 16_000_000;

export interface VirtualScrollMetrics {
  readonly actualHeight: number;
  readonly domHeight: number;
  readonly maxVirtualTop: number;
  readonly maxDomTop: number;
  readonly isScaled: boolean;
  readonly scale: number;
}

export interface VisibleRowRange {
  readonly startRow: number;
  readonly endRow: number;
}

export interface ColumnOffsetsResult {
  readonly offsets: Float64Array;
  readonly totalWidth: number;
}

export interface VisibleColumnRange {
  readonly startCol: number;
  readonly endCol: number;
}

function clamp(value: number, min: number, max: number): number {
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

export function computeVirtualScrollMetrics(
  totalRows: number,
  viewportHeight: number,
  rowHeight = VIRTUAL_ROW_HEIGHT
): VirtualScrollMetrics {
  const safeRows = Math.max(0, Math.floor(totalRows));
  const safeViewport = Math.max(0, viewportHeight);
  const safeRowHeight = Math.max(1, rowHeight);
  const actualHeight = safeRows * safeRowHeight;
  const isScaled = actualHeight > MAX_DOM_SCROLL_HEIGHT;
  const domHeight = isScaled ? MAX_DOM_SCROLL_HEIGHT : actualHeight;
  const maxVirtualTop = Math.max(0, actualHeight - safeViewport);
  const maxDomTop = Math.max(0, domHeight - safeViewport);
  const scale = isScaled && maxDomTop > 0 ? maxVirtualTop / maxDomTop : 1;
  return {
    actualHeight,
    domHeight,
    maxVirtualTop,
    maxDomTop,
    isScaled,
    scale,
  };
}

export function domTopToVirtualTop(domTop: number, metrics: VirtualScrollMetrics): number {
  if (!metrics.isScaled) {
    return clamp(domTop, 0, metrics.maxVirtualTop);
  }
  if (metrics.maxDomTop <= 0) return 0;
  const clampedDom = clamp(domTop, 0, metrics.maxDomTop);
  return clamp((clampedDom / metrics.maxDomTop) * metrics.maxVirtualTop, 0, metrics.maxVirtualTop);
}

export function virtualTopToDomTop(virtualTop: number, metrics: VirtualScrollMetrics): number {
  if (!metrics.isScaled) {
    return clamp(virtualTop, 0, metrics.maxDomTop);
  }
  if (metrics.maxVirtualTop <= 0) return 0;
  const clampedVirtual = clamp(virtualTop, 0, metrics.maxVirtualTop);
  return clamp((clampedVirtual / metrics.maxVirtualTop) * metrics.maxDomTop, 0, metrics.maxDomTop);
}

export function computeVisibleRowRange(
  virtualTop: number,
  viewportHeight: number,
  totalRows: number,
  overscan = 16,
  rowHeight = VIRTUAL_ROW_HEIGHT
): VisibleRowRange {
  const safeRows = Math.max(0, Math.floor(totalRows));
  if (safeRows === 0) return { startRow: 0, endRow: 0 };
  const safeRowHeight = Math.max(1, rowHeight);
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const safeTop = Math.max(0, virtualTop);
  const safeViewport = Math.max(0, viewportHeight);
  const firstVisible = Math.floor(safeTop / safeRowHeight);
  const lastVisible = Math.ceil((safeTop + safeViewport) / safeRowHeight);
  const startRow = clamp(firstVisible - safeOverscan, 0, safeRows);
  const endRow = clamp(lastVisible + safeOverscan, startRow, safeRows);
  return { startRow, endRow };
}

export function computeRowDomTop(
  rowIndex: number,
  virtualTop: number,
  domTop: number,
  metrics: VirtualScrollMetrics,
  rowHeight = VIRTUAL_ROW_HEIGHT
): number {
  if (!metrics.isScaled) {
    return rowIndex * rowHeight;
  }
  return domTop + (rowIndex * rowHeight - virtualTop);
}

export function computeColumnOffsets(
  totalCols: number,
  getColWidth: (colIndex: number) => number
): ColumnOffsetsResult {
  const safeCols = Math.max(0, Math.floor(totalCols));
  const offsets = new Float64Array(safeCols);
  let x = 0;
  for (let c = 0; c < safeCols; c++) {
    offsets[c] = x;
    x += Math.max(0, getColWidth(c));
  }
  return { offsets, totalWidth: x };
}

export function computeVisibleColumnRange(
  scrollLeft: number,
  viewportWidth: number,
  offsets: Float64Array,
  totalCols: number,
  overscan = 4
): VisibleColumnRange {
  const safeCols = Math.max(0, Math.min(Math.floor(totalCols), offsets.length));
  if (safeCols === 0) return { startCol: 0, endCol: 0 };
  const safeScrollLeft = Math.max(0, scrollLeft);
  const safeViewportWidth = Math.max(0, viewportWidth);
  const safeOverscan = Math.max(0, Math.floor(overscan));

  let lo = 0;
  let hi = safeCols - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid] <= safeScrollLeft) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const firstVisible = lo;

  const rightEdge = safeScrollLeft + safeViewportWidth;
  let rLo = firstVisible;
  let rHi = safeCols;
  while (rLo < rHi) {
    const mid = (rLo + rHi) >>> 1;
    if (offsets[mid] < rightEdge) {
      rLo = mid + 1;
    } else {
      rHi = mid;
    }
  }
  const lastExclusive = Math.max(firstVisible + 1, rLo);

  const startCol = Math.max(0, firstVisible - safeOverscan);
  const endCol = Math.min(safeCols, lastExclusive + safeOverscan);
  return { startCol, endCol };
}

export function computeRowGutterWidth(maxDisplayRowNumber: number): number {
  if (maxDisplayRowNumber <= 999) return 40;
  if (maxDisplayRowNumber <= 99_999) return 52;
  if (maxDisplayRowNumber <= 9_999_999) return 64;
  return 76;
}

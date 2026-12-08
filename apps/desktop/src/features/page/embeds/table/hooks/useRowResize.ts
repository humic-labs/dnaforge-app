import { useTableResize, type CommitSize } from './useTableResize';

export const MIN_ROW_HEIGHT = 20;
const row = { coordinate: 'clientY', minimum: MIN_ROW_HEIGHT, defaultSize: undefined } as const;

export function useRowResize({
  rowHeights,
  onRowResize,
}: {
  rowHeights: Record<number, number>;
  onRowResize?: CommitSize;
}) {
  const { getSize, start, resizingIndex } = useTableResize(row, rowHeights, onRowResize);
  return { getRowHeight: getSize, resizingRow: resizingIndex, handleRowResizeStart: start };
}

export interface AutoFitOptions {
  padding?: number;
  minWidth: number;
  maxWidth?: number;
}

export function autoFitWidthFromMeasurements(
  values: string[],
  measure: (text: string) => number,
  opts: AutoFitOptions
): number {
  const { padding = 24, minWidth, maxWidth = 600 } = opts;
  let widest = 0;
  for (const value of values) {
    for (const line of String(value ?? '').split('\n')) {
      const w = measure(line);
      if (w > widest) widest = w;
    }
  }
  return Math.min(maxWidth, Math.max(minWidth, Math.ceil(widest) + padding));
}

let _measureCanvas: HTMLCanvasElement | null = null;
export function autoFitColumnWidth(
  values: string[],
  opts: AutoFitOptions & { font?: string }
): number {
  const { font = '13px system-ui, sans-serif' } = opts;
  if (typeof document === 'undefined') return opts.minWidth;
  if (!_measureCanvas) _measureCanvas = document.createElement('canvas');
  const ctx = _measureCanvas.getContext('2d');
  if (!ctx) return opts.minWidth;
  ctx.font = font;
  return autoFitWidthFromMeasurements(values, (t) => ctx.measureText(t).width, opts);
}

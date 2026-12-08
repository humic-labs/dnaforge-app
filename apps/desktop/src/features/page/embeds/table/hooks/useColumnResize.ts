import { useTableResize, type CommitSize } from './useTableResize';

export const DEFAULT_COL_WIDTH = 80;
export const MIN_COL_WIDTH = 40;

const column = {
  coordinate: 'clientX',
  minimum: MIN_COL_WIDTH,
  defaultSize: DEFAULT_COL_WIDTH,
} as const;

export function useColumnResize({
  columnWidths,
  onColumnResize,
}: {
  columnWidths: Record<number, number>;
  onColumnResize?: CommitSize;
}) {
  const { getSize, start, resizingIndex } = useTableResize(column, columnWidths, onColumnResize);
  return { getColWidth: getSize, resizingCol: resizingIndex, handleResizeStart: start };
}

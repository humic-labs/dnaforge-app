import { padRow } from './tabular-file';
import { columnIndexToLetter } from './spreadsheet-column';
import type { Cell, TableData } from './table-document-types';

export interface TabularGrid {
  tableData: TableData;
  firstRowAsHeader: boolean;
  headerRowValues: string[];
}

export function tabularGridRows(cells: Cell[][], headers?: string[]): string[][] {
  const rows = cells.map((row) => row.map((cell) => cell.value));
  if (headers) rows.unshift(headers);
  return rows;
}

export function tabularGrid(
  rows: string[][],
  columns: number,
  firstRowAsHeader: boolean,
  source: 'native' | { name: string }
): TabularGrid {
  const native = source === 'native';
  const headerRowValues = firstRowAsHeader
    ? [
        ...padRow(
          rows[0] ?? Array.from({ length: columns }, (_, index) => columnIndexToLetter(index)),
          columns
        ),
      ]
    : [];
  const body = firstRowAsHeader ? rows.slice(1) : rows;
  const cells = body.map((row) =>
    padRow(row, columns).map(
      (value): Cell => ({ value, type: native && value.startsWith('=') ? 'formula' : 'text' })
    )
  );
  return {
    firstRowAsHeader,
    headerRowValues,
    tableData: {
      cells,
      rows: cells.length,
      cols: columns,
      ...(native
        ? { columnLabels: firstRowAsHeader ? headerRowValues : undefined }
        : { name: source.name }),
    },
  };
}

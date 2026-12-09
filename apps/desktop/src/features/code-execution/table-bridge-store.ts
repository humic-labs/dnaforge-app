import { create } from 'zustand';
import { normalizePathForBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import type { Cell } from '../../shared/table-document-types';
import { tableCellValue } from '../../shared/notebook-model/table/utils/cell-value';

export interface TableBridgeRowFilter {
  readonly filterColumn?: string;
  readonly values?: readonly string[];
  readonly searchQuery?: string;
  readonly label?: string;
  readonly requestId?: string;
}

export interface TableBridgeFilterStoreState {
  readonly filtersByPath: Readonly<Record<string, TableBridgeRowFilter>>;
  readonly setFilter: (filePath: string, filter: TableBridgeRowFilter) => void;
  readonly clearFilter: (filePath: string) => void;
  readonly clearAll: () => void;
}

export function normalizeTableBridgePath(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  const normalized = normalizePathForBoundary(trimmed);
  return normalized.startsWith('//')
    ? `//${normalized.slice(2).replace(/\/+/gu, '/')}`
    : normalized.replace(/\/+/gu, '/');
}

export const useTableBridgeFilterStore = create<TableBridgeFilterStoreState>((set) => ({
  filtersByPath: {},
  setFilter: (filePath, filter) => {
    const key = normalizeTableBridgePath(filePath);
    if (!key) return;
    set((state) => ({
      filtersByPath: {
        ...state.filtersByPath,
        [key]: filter,
      },
    }));
  },
  clearFilter: (filePath) => {
    const key = normalizeTableBridgePath(filePath);
    if (!key) return;
    set((state) => {
      if (!(key in state.filtersByPath)) return state;
      const { [key]: _removed, ...rest } = state.filtersByPath;
      return { filtersByPath: rest };
    });
  },
  clearAll: () => set({ filtersByPath: {} }),
}));

function resolveFilterColumnIndex(
  filterColumn: string | undefined,
  columnLabels: readonly string[]
): number | null {
  if (filterColumn === undefined) return null;
  const trimmed = filterColumn.trim();
  if (!trimmed) return null;
  const targetLower = trimmed.toLowerCase();
  const labelIndex = columnLabels.findIndex((label) => label.trim().toLowerCase() === targetLower);
  if (labelIndex !== -1) return labelIndex;
  if (/^\d+$/u.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
  }
  return -1;
}

function cellDisplayText(cell: Cell | undefined): string {
  return String(tableCellValue(cell));
}

export function matchTabularRows(
  rows: readonly (readonly Cell[])[],
  columnLabels: readonly string[],
  filter: TableBridgeRowFilter
): readonly number[] {
  const valueSet =
    filter.values && filter.values.length > 0
      ? new Set(filter.values.map((value) => value.trim().toLowerCase()))
      : null;
  const searchLower = filter.searchQuery?.trim().toLowerCase() || null;
  const columnIndex = resolveFilterColumnIndex(filter.filterColumn, columnLabels);

  if (columnIndex === -1 && (valueSet !== null || searchLower !== null)) {
    return [];
  }

  const matched: number[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? [];
    if (valueSet !== null) {
      const valueMatched =
        columnIndex !== null
          ? valueSet.has(cellDisplayText(row[columnIndex]).trim().toLowerCase())
          : row.some((cell) => valueSet.has(cellDisplayText(cell).trim().toLowerCase()));
      if (!valueMatched) continue;
    }
    if (searchLower !== null) {
      const searchMatched =
        columnIndex !== null && valueSet === null
          ? cellDisplayText(row[columnIndex]).toLowerCase().includes(searchLower)
          : row.some((cell) => cellDisplayText(cell).toLowerCase().includes(searchLower));
      if (!searchMatched) continue;
    }
    matched.push(rowIndex);
  }
  return matched;
}

export function formatTableBridgeFilterSummary(filter: TableBridgeRowFilter): string {
  const trimmedLabel = filter.label?.trim();
  if (trimmedLabel) return trimmedLabel;
  const parts: string[] = [];
  if (filter.values && filter.values.length > 0) {
    const preview = filter.values.slice(0, 3).join(', ');
    const suffix = filter.values.length > 3 ? `, +${filter.values.length - 3}` : '';
    parts.push(
      filter.filterColumn?.trim()
        ? `${filter.filterColumn.trim()} = ${preview}${suffix}`
        : `${preview}${suffix}`
    );
  }
  if (filter.searchQuery?.trim()) {
    parts.push(`"${filter.searchQuery.trim()}"`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'plot selection';
}

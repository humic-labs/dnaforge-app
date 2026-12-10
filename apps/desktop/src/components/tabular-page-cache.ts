import type { TabularFileRowSlice } from '../shared/ipc/tabular-files.contract';

export const TABULAR_PAGE_SIZE = 256;
export const TABULAR_MAX_CACHED_PAGES = 32;

export class TabularRowPageCache {
  readonly pageSize: number;
  readonly maxPages: number;
  private readonly pages = new Map<number, readonly TabularFileRowSlice[]>();
  private seededRows: readonly TabularFileRowSlice[] = [];

  constructor(pageSize = TABULAR_PAGE_SIZE, maxPages = TABULAR_MAX_CACHED_PAGES) {
    this.pageSize = Math.max(1, Math.floor(pageSize));
    this.maxPages = Math.max(1, Math.floor(maxPages));
  }

  get size(): number {
    return this.pages.size;
  }

  hasPage(pageIndex: number, minRowCount?: number): boolean {
    const page = this.pages.get(pageIndex);
    if (!page) return false;
    if (minRowCount !== undefined) {
      return page.length >= minRowCount;
    }
    return true;
  }

  getRow(rowIndex: number): TabularFileRowSlice | undefined {
    if (rowIndex < 0) return undefined;
    const pageIndex = Math.floor(rowIndex / this.pageSize);
    const page = this.pages.get(pageIndex);
    if (page) {
      this.pages.delete(pageIndex);
      this.pages.set(pageIndex, page);
      return page[rowIndex - pageIndex * this.pageSize];
    }
    if (rowIndex < this.seededRows.length) {
      return this.seededRows[rowIndex];
    }
    return undefined;
  }

  setPage(pageIndex: number, rows: readonly TabularFileRowSlice[]): void {
    if (pageIndex < 0) return;
    if (this.pages.has(pageIndex)) {
      this.pages.delete(pageIndex);
    }
    this.pages.set(pageIndex, rows);
    while (this.pages.size > this.maxPages) {
      const oldestKey = this.pages.keys().next().value;
      if (oldestKey === undefined) break;
      this.pages.delete(oldestKey);
    }
  }

  seedInitialRows(
    sourceRows: ReadonlyArray<readonly string[]>,
    firstRowAsHeader: boolean,
    totalSourceRows?: number
  ): void {
    const offset = firstRowAsHeader ? 1 : 0;
    const count = Math.max(0, sourceRows.length - offset);
    const slices: TabularFileRowSlice[] = new Array(count);
    for (let i = 0; i < count; i++) {
      slices[i] = {
        sourceRow: i + offset,
        dataRow: i,
        cells: sourceRows[i + offset],
      };
    }
    this.seededRows = slices;

    const fullPages = Math.floor(slices.length / this.pageSize);
    for (let page = 0; page < fullPages; page++) {
      const start = page * this.pageSize;
      this.setPage(page, slices.slice(start, start + this.pageSize));
    }

    const remainderStart = fullPages * this.pageSize;
    const hasCompleteTail =
      totalSourceRows !== undefined &&
      sourceRows.length >= totalSourceRows &&
      count > remainderStart;
    if (hasCompleteTail) {
      this.setPage(fullPages, slices.slice(remainderStart));
    }
  }

  clear(): void {
    this.pages.clear();
    this.seededRows = [];
  }
}

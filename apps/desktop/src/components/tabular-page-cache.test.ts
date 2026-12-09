import { describe, expect, it } from 'vitest';
import type { TabularFileRowSlice } from '../shared/ipc/tabular-files.contract';
import {
  TABULAR_MAX_CACHED_PAGES,
  TABULAR_PAGE_SIZE,
  TabularRowPageCache,
} from './tabular-page-cache';

function makePage(pageIndex: number, pageSize = TABULAR_PAGE_SIZE): TabularFileRowSlice[] {
  const start = pageIndex * pageSize;
  return Array.from({ length: pageSize }, (_, offset) => ({
    sourceRow: start + offset,
    dataRow: start + offset,
    cells: [`row-${start + offset}`, `val-${start + offset}`],
  }));
}

describe('TabularRowPageCache', () => {
  it('bounds cached pages to maxPages and evicts least-recently-used pages', () => {
    const cache = new TabularRowPageCache(TABULAR_PAGE_SIZE, TABULAR_MAX_CACHED_PAGES);
    for (let page = 0; page < TABULAR_MAX_CACHED_PAGES; page++) {
      cache.setPage(page, makePage(page));
    }
    expect(cache.size).toBe(TABULAR_MAX_CACHED_PAGES);

    expect(cache.getRow(0)?.cells[0]).toBe('row-0');

    cache.setPage(TABULAR_MAX_CACHED_PAGES, makePage(TABULAR_MAX_CACHED_PAGES));
    expect(cache.size).toBe(TABULAR_MAX_CACHED_PAGES);
    expect(cache.hasPage(0)).toBe(true);
    expect(cache.hasPage(1)).toBe(false);
    expect(cache.hasPage(TABULAR_MAX_CACHED_PAGES)).toBe(true);
  });

  it('tracks minRowCount on partial pages as streaming indexing grows', () => {
    const cache = new TabularRowPageCache(4, 8);
    cache.setPage(1, makePage(1, 2));
    expect(cache.hasPage(1)).toBe(true);
    expect(cache.hasPage(1, 2)).toBe(true);
    expect(cache.hasPage(1, 4)).toBe(false);
  });

  it('re-seeds cleanly when firstRowAsHeader toggles', () => {
    const sourceRows = [
      ['gene', 'score'],
      ['TP53', '0.99'],
      ['BRCA1', '0.87'],
      ['EGFR', '0.75'],
    ];
    const cache = new TabularRowPageCache(2, 4);

    cache.seedInitialRows(sourceRows, true, sourceRows.length);
    expect(cache.getRow(0)).toEqual({ sourceRow: 1, dataRow: 0, cells: ['TP53', '0.99'] });
    expect(cache.getRow(2)).toEqual({ sourceRow: 3, dataRow: 2, cells: ['EGFR', '0.75'] });
    expect(cache.getRow(3)).toBeUndefined();
    expect(cache.hasPage(0, 2)).toBe(true);
    expect(cache.hasPage(1, 1)).toBe(true);

    cache.clear();
    cache.seedInitialRows(sourceRows, false, sourceRows.length);
    expect(cache.getRow(0)).toEqual({ sourceRow: 0, dataRow: 0, cells: ['gene', 'score'] });
    expect(cache.getRow(1)).toEqual({ sourceRow: 1, dataRow: 1, cells: ['TP53', '0.99'] });
    expect(cache.getRow(3)).toEqual({ sourceRow: 3, dataRow: 3, cells: ['EGFR', '0.75'] });
  });

  it('serves partial initial seed immediately while still reporting incomplete page for refetch', () => {
    const sourceRows = Array.from({ length: 10 }, (_, i) => [`r${i}`, `c${i}`]);
    const cache = new TabularRowPageCache(256, 32);

    cache.seedInitialRows(sourceRows, true, 12_025);
    expect(cache.getRow(0)?.cells).toEqual(['r1', 'c1']);
    expect(cache.getRow(8)?.cells).toEqual(['r9', 'c9']);
    expect(cache.hasPage(0, 256)).toBe(false);
  });
});

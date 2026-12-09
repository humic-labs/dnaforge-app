// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import type { Cell } from '../../shared/table-document-types';
import {
  formatTableBridgeFilterSummary,
  matchTabularRows,
  normalizeTableBridgePath,
  useTableBridgeFilterStore,
} from './table-bridge-store';

function row(...values: string[]): Cell[] {
  return values.map((value) => ({ value, type: 'text' }));
}

describe('table-bridge-store', () => {
  beforeEach(() => {
    useTableBridgeFilterStore.getState().clearAll();
  });

  it('stores, normalizes, and clears filters keyed by absolute file path', () => {
    const store = useTableBridgeFilterStore.getState();
    store.setFilter('/ws/project//results/scores.csv', {
      filterColumn: 'gene',
      values: ['TP53', 'BRCA1'],
      label: 'Cluster A',
      requestId: 'req-1',
    });

    const normalizedKey = normalizeTableBridgePath('/ws/project/results/scores.csv');
    expect(useTableBridgeFilterStore.getState().filtersByPath[normalizedKey]).toEqual({
      filterColumn: 'gene',
      values: ['TP53', 'BRCA1'],
      label: 'Cluster A',
      requestId: 'req-1',
    });

    useTableBridgeFilterStore.getState().clearFilter('/ws/project/results/scores.csv');
    expect(useTableBridgeFilterStore.getState().filtersByPath[normalizedKey]).toBeUndefined();
  });

  it('matches rows case-insensitively by column header label and 0-based column index', () => {
    const headers = ['Gene', 'Residue', 'Score', 'Cluster'];
    const rows: Cell[][] = [
      row('TP53', '175', '-2.4', 'LoF'),
      row('BRCA1', '61', '-1.8', 'LoF'),
      row('EGFR', '858', '1.9', 'GoF'),
      row('tp53', '248', '-3.1', 'LoF'),
    ];

    expect(
      matchTabularRows(rows, headers, {
        filterColumn: 'gene',
        values: ['TP53'],
      })
    ).toEqual([0, 3]);

    expect(
      matchTabularRows(rows, headers, {
        filterColumn: '3',
        values: ['gof'],
      })
    ).toEqual([2]);

    expect(
      matchTabularRows(rows, headers, {
        filterColumn: 'nonexistent',
        values: ['TP53'],
      })
    ).toEqual([]);
  });

  it('supports substring searchQuery, columnless values, and combined filters', () => {
    const headers = ['Gene', 'Mutation', 'Notes'];
    const rows: Cell[][] = [
      row('TP53', 'R175H', 'hotspot zinc binding'),
      row('TP53', 'R248Q', 'DNA contact'),
      row('EGFR', 'L858R', 'kinase activation'),
    ];

    expect(matchTabularRows(rows, headers, { searchQuery: 'hotspot' })).toEqual([0]);
    expect(matchTabularRows(rows, headers, { values: ['L858R', 'R248Q'] })).toEqual([1, 2]);
    expect(
      matchTabularRows(rows, headers, {
        filterColumn: 'Gene',
        values: ['TP53'],
        searchQuery: 'DNA',
      })
    ).toEqual([1]);
    expect(matchTabularRows(rows, headers, {})).toEqual([0, 1, 2]);
  });

  it('formats concise filter summaries', () => {
    expect(
      formatTableBridgeFilterSummary({
        filterColumn: 'gene',
        values: ['A', 'B', 'C', 'D'],
        label: 'Top hits',
      })
    ).toBe('Top hits');
    expect(
      formatTableBridgeFilterSummary({
        filterColumn: 'gene',
        values: ['A', 'B', 'C', 'D'],
      })
    ).toBe('gene = A, B, C, +1');
    expect(formatTableBridgeFilterSummary({ searchQuery: 'kinase' })).toBe('"kinase"');
  });
});

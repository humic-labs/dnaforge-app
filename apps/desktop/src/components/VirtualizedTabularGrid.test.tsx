// @vitest-environment jsdom

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { TabularFileReadRowsResponse } from '../shared/ipc/tabular-files.contract';
import { VirtualizedTabularGrid, type VirtualizedTabularGridProps } from './VirtualizedTabularGrid';
import { VIRTUAL_ROW_HEIGHT } from './virtual-tabular-scroll';

function createMockReadRows(totalDataRows: number, totalColumns = 3) {
  return vi.fn<VirtualizedTabularGridProps['readRows']>(
    async ({ startRow, count, firstRowAsHeader }) => {
      const end = Math.min(totalDataRows, startRow + count);
      const rows = [];
      for (let dataRow = startRow; dataRow < end; dataRow++) {
        rows.push({
          sourceRow: dataRow + (firstRowAsHeader ? 1 : 0),
          dataRow,
          cells: Array.from({ length: totalColumns }, (_, c) =>
            c === 0
              ? `gene-${dataRow}`
              : c === 1
                ? `chr${(dataRow % 22) + 1}`
                : `val-${dataRow}-${c}`
          ),
        });
      }
      return {
        rows,
        totalRows: totalDataRows,
        totalSourceRows: totalDataRows + (firstRowAsHeader ? 1 : 0),
        totalColumns,
        indexingComplete: true,
      };
    }
  );
}

function makeInitialSourceRows(count: number, totalColumns = 3): string[][] {
  const header = Array.from({ length: totalColumns }, (_, c) =>
    c === 0 ? 'symbol' : c === 1 ? 'chrom' : `col_${c}`
  );
  const rows: string[][] = [header];
  for (let dataRow = 0; dataRow < count; dataRow++) {
    rows.push(
      Array.from({ length: totalColumns }, (_, c) =>
        c === 0 ? `gene-${dataRow}` : c === 1 ? `chr${(dataRow % 22) + 1}` : `val-${dataRow}-${c}`
      )
    );
  }
  return rows;
}

function closedSearch(totalRows: number) {
  return {
    searchActive: false,
    searchQuery: '',
    searchMatchCount: 0,
    searchTotalVisibleCount: totalRows,
    searchId: null,
    searchComplete: true,
    isFindOpen: false,
    onOpenFind: vi.fn(),
    onCloseFind: vi.fn(),
    onSearchQueryChange: vi.fn(),
  };
}

function mockClipboardWrite() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

describe('VirtualizedTabularGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('PointerEvent', MouseEvent);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          font: '',
          measureText: (text: string) => ({ width: text.length * 8 }),
        }) as CanvasRenderingContext2D
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mounts only a bounded window of DOM rows for a 100,000-row table and fetches row 50,000 on scroll', async () => {
    const totalRows = 100_000;
    const readRows = createMockReadRows(totalRows);
    const initialSourceRows = makeInitialSourceRows(256);

    render(
      <VirtualizedTabularGrid
        sessionId="sess-100k"
        totalRows={totalRows}
        totalColumns={3}
        firstRowAsHeader={true}
        columnLabels={['symbol', 'chrom', 'col_2']}
        initialSourceRows={initialSourceRows}
        {...closedSearch(totalRows)}
        readRows={readRows}
      />
    );

    const grid = screen.getByTestId('table-grid');
    expect(grid).toHaveAttribute('data-virtualized', 'true');
    expect(grid).toHaveAttribute('data-read-only', 'true');
    expect(screen.getByText('gene-0')).toBeInTheDocument();

    const mountedRows = document.querySelectorAll('[data-virtual-row]');
    expect(mountedRows.length).toBeGreaterThan(15);
    expect(mountedRows.length).toBeLessThan(70);

    const scrollEl = screen.getByTestId('table-grid-scroll');
    act(() => {
      Object.defineProperty(scrollEl, 'scrollTop', {
        configurable: true,
        writable: true,
        value: 50_000 * VIRTUAL_ROW_HEIGHT,
      });
      fireEvent.scroll(scrollEl);
    });

    await waitFor(() => {
      expect(screen.getByText('gene-50000')).toBeInTheDocument();
    });
    expect(readRows).toHaveBeenCalledWith(
      expect.objectContaining({
        startRow: Math.floor(50_000 / 256) * 256,
        count: 256,
        firstRowAsHeader: true,
      })
    );

    const mountedRowsAfterScroll = document.querySelectorAll('[data-virtual-row]');
    expect(mountedRowsAfterScroll.length).toBeLessThan(70);
  });

  it('opens Find overlay on Cmd+F and displays original data row numbers during streaming search', async () => {
    const onSearchQueryChange = vi.fn();
    const readRows = vi.fn<VirtualizedTabularGridProps['readRows']>(async ({ searchId }) => {
      if (searchId === 'search-1') {
        return {
          rows: [{ sourceRow: 50_000, dataRow: 49_999, cells: ['TP53', 'chr17', 'hit'] }],
          totalRows: 1,
          totalSourceRows: 100_001,
          totalColumns: 3,
          indexingComplete: true,
        };
      }
      return {
        rows: [],
        totalRows: 100_000,
        totalSourceRows: 100_001,
        totalColumns: 3,
        indexingComplete: true,
      };
    });

    function Wrapper() {
      const [isFindOpen, setIsFindOpen] = useState(false);
      const [query, setQuery] = useState('');
      const searchActive = isFindOpen && query.trim().length > 0;
      return (
        <VirtualizedTabularGrid
          sessionId="sess-search"
          totalRows={searchActive ? 1 : 100_000}
          totalColumns={3}
          firstRowAsHeader={true}
          columnLabels={['symbol', 'chrom', 'col_2']}
          initialSourceRows={makeInitialSourceRows(10)}
          searchActive={searchActive}
          searchQuery={query}
          searchMatchCount={searchActive ? 1 : 0}
          searchTotalVisibleCount={100_000}
          searchId={searchActive ? 'search-1' : null}
          searchComplete={true}
          isFindOpen={isFindOpen}
          onOpenFind={() => setIsFindOpen(true)}
          onCloseFind={() => {
            setIsFindOpen(false);
            setQuery('');
          }}
          onSearchQueryChange={(next) => {
            onSearchQueryChange(next);
            setQuery(next);
          }}
          readRows={readRows}
        />
      );
    }

    render(<Wrapper />);

    expect(screen.queryByTestId('table-search-input')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('table-grid'), { key: 'f', metaKey: true });

    const searchInput = screen.getByTestId('table-search-input');
    fireEvent.change(searchInput, { target: { value: 'TP53' } });

    expect(onSearchQueryChange).toHaveBeenCalledWith('TP53');
    expect(await screen.findByText('TP53')).toBeInTheDocument();
    expect(screen.getByTestId('table-search-count')).toHaveTextContent('1/100,000');
    expect(screen.getByText('Showing 1 of 100000 rows')).toBeInTheDocument();
    expect(document.querySelector('[data-table-row-header="0"]')).toHaveTextContent('50000');
  });

  it('supports ArrowDown, PageDown, End, and Escape keyboard navigation', async () => {
    const totalRows = 500;
    const readRows = createMockReadRows(totalRows, 4);

    render(
      <VirtualizedTabularGrid
        sessionId="sess-nav"
        totalRows={totalRows}
        totalColumns={4}
        firstRowAsHeader={true}
        columnLabels={['symbol', 'chrom', 'col_2', 'col_3']}
        initialSourceRows={makeInitialSourceRows(256, 4)}
        {...closedSearch(totalRows)}
        readRows={readRows}
      />
    );

    const cell00 = document.querySelector('[data-cell-position="0,0"]') as HTMLElement;
    fireEvent.mouseDown(cell00, { button: 0 });
    fireEvent.mouseUp(document);

    const focusedPosition = () =>
      document
        .querySelector('[data-testid="cell-focus-ring"]')
        ?.closest('[data-cell-position]')
        ?.getAttribute('data-cell-position') ?? null;

    expect(focusedPosition()).toBe('0,0');

    const sink = screen.getByLabelText('Table keyboard navigation');
    fireEvent.keyDown(sink, { key: 'ArrowDown' });
    expect(focusedPosition()).toBe('1,0');

    fireEvent.keyDown(sink, { key: 'PageDown' });
    const afterPageDown = focusedPosition();
    expect(afterPageDown).not.toBeNull();
    expect(Number(afterPageDown!.split(',')[0])).toBeGreaterThan(10);

    fireEvent.keyDown(sink, { key: 'End', ctrlKey: true });
    await waitFor(() => {
      expect(focusedPosition()).toBe(`${totalRows - 1},3`);
    });
    expect(await screen.findByText(`gene-${totalRows - 1}`)).toBeInTheDocument();

    fireEvent.keyDown(sink, { key: 'Escape' });
    expect(focusedPosition()).toBeNull();
  });

  it('copies selected cells as TSV via Cmd+C', async () => {
    const writeText = mockClipboardWrite();
    const readRows = createMockReadRows(50, 3);
    render(
      <VirtualizedTabularGrid
        sessionId="sess-copy"
        totalRows={50}
        totalColumns={3}
        firstRowAsHeader={true}
        columnLabels={['symbol', 'chrom', 'col_2']}
        initialSourceRows={makeInitialSourceRows(50, 3)}
        {...closedSearch(50)}
        readRows={readRows}
      />
    );

    const startCell = document.querySelector('[data-cell-position="0,0"]') as HTMLElement;
    const endCell = document.querySelector('[data-cell-position="1,1"]') as HTMLElement;
    fireEvent.mouseDown(startCell, { button: 0 });
    fireEvent.mouseUp(document);
    fireEvent.mouseDown(endCell, { button: 0, shiftKey: true });
    fireEvent.mouseUp(document);

    const sink = screen.getByLabelText('Table keyboard navigation');
    fireEvent.keyDown(sink, { key: 'c', metaKey: true });

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('gene-0\tchr1\ngene-1\tchr2');
    });
  });

  it('copies from the selected file when another file opens during the row read', async () => {
    const writeText = mockClipboardWrite();
    const readRows = createMockReadRows(3, 1);
    const props = {
      ...closedSearch(3),
      totalRows: 3,
      totalColumns: 1,
      firstRowAsHeader: true,
      readRows,
    };
    const view = render(
      <VirtualizedTabularGrid
        {...props}
        sessionId="first"
        initialSourceRows={[['title'], ['gene-0']]}
      />
    );
    fireEvent.mouseDown(screen.getByTestId('table-column-header-A'), { button: 0 });
    fireEvent.keyDown(screen.getByLabelText('Table keyboard navigation'), {
      key: 'c',
      ctrlKey: true,
    });
    expect(readRows).toHaveBeenCalledWith({ startRow: 0, count: 3, firstRowAsHeader: true });
    view.rerender(
      <VirtualizedTabularGrid
        {...props}
        sessionId="second"
        initialSourceRows={[['title'], ['one'], ['two'], ['three']]}
      />
    );
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('gene-0\ngene-1\ngene-2'));
  });

  it('drags to resize columns and double-clicks to auto-fit column width', async () => {
    const initialSourceRows = [
      ['name', 'sequence'],
      ['primer-1', 'ACGTACGTACGTACGTACGTACGTACGTACGT'],
    ];
    const readRows = vi.fn<VirtualizedTabularGridProps['readRows']>(
      async (): Promise<TabularFileReadRowsResponse> => ({
        rows: [{ sourceRow: 1, dataRow: 0, cells: initialSourceRows[1] }],
        totalRows: 1,
        totalSourceRows: 2,
        totalColumns: 2,
        indexingComplete: true,
      })
    );

    render(
      <VirtualizedTabularGrid
        sessionId="sess-resize"
        totalRows={1}
        totalColumns={2}
        firstRowAsHeader={true}
        columnLabels={['name', 'sequence']}
        initialSourceRows={initialSourceRows}
        {...closedSearch(1)}
        readRows={readRows}
      />
    );

    const headerB = screen.getByTestId('table-column-header-B');
    const handle = headerB.querySelector('[data-column-resize-handle="true"]') as HTMLElement;
    expect(handle).not.toBeNull();
    expect(headerB).toHaveStyle({ width: '80px' });

    fireEvent.pointerDown(handle, { clientX: 80 });
    fireEvent.pointerMove(document, { clientX: 160 });
    fireEvent.pointerUp(document);
    expect(headerB).toHaveStyle({ width: '160px' });

    fireEvent.doubleClick(handle);
    expect(parseInt(headerB.style.width, 10)).toBeGreaterThan(160);
    expect(
      within(screen.getByTestId('table-column-labels-row')).getByText('sequence')
    ).toBeVisible();
  });
});

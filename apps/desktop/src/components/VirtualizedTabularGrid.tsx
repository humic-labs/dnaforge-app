import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TabularFileReadRowsResponse } from '../shared/ipc/tabular-files.contract';
import { columnIndexToLetter } from '../shared/spreadsheet-column';
import { safeFocus } from '../shared/utils/safeFocus';
import {
  TableGridFilterStatus,
  TableGridFindOverlay,
} from '../features/page/embeds/table/components/TableGridChrome';
import {
  MIN_COL_WIDTH,
  useColumnResize,
} from '../features/page/embeds/table/hooks/useColumnResize';
import { autoFitColumnWidth } from '../features/page/embeds/table/hooks/useRowResize';
import {
  TABULAR_MAX_CACHED_PAGES,
  TABULAR_PAGE_SIZE,
  TabularRowPageCache,
} from './tabular-page-cache';
import {
  computeColumnOffsets,
  computeRowDomTop,
  computeRowGutterWidth,
  computeVirtualScrollMetrics,
  computeVisibleColumnRange,
  computeVisibleRowRange,
  domTopToVirtualTop,
  VIRTUAL_ROW_HEIGHT,
  virtualTopToDomTop,
} from './virtual-tabular-scroll';

export interface VirtualizedTabularGridProps {
  sessionId: string;
  totalRows: number;
  totalColumns: number;
  firstRowAsHeader: boolean;
  columnLabels?: readonly string[];
  initialSourceRows: ReadonlyArray<readonly string[]>;
  searchActive: boolean;
  searchQuery: string;
  searchMatchCount: number;
  searchTotalVisibleCount: number;
  searchId: string | null;
  searchComplete: boolean;
  isFindOpen: boolean;
  onOpenFind: () => void;
  onCloseFind: () => void;
  onSearchQueryChange: (query: string) => void;
  readRows: (request: {
    startRow: number;
    count: number;
    firstRowAsHeader: boolean;
    searchId?: string;
  }) => Promise<TabularFileReadRowsResponse>;
  onVisibleBoundsChange?: (bounds: { startRow: number; endRow: number }) => void;
}

interface CellCoord {
  readonly row: number;
  readonly col: number;
}

interface GridRange {
  readonly startRow: number;
  readonly startCol: number;
  readonly endRow: number;
  readonly endCol: number;
}

type SelectionKind = 'cells' | 'column-letters' | 'row-numbers';

const DEFAULT_VIEWPORT_WIDTH = 800;
const DEFAULT_VIEWPORT_HEIGHT = 600;
const ROW_OVERSCAN = 16;
const COL_OVERSCAN = 4;
const HEADER_ROW_HEIGHT = 20;
const MAX_COPY_CELLS = 50_000;
const MAX_COPY_FETCH_ROWS = 2_000;

function clamp(value: number, min: number, max: number): number {
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function normalizeSelectionRange(anchor: CellCoord, end: CellCoord): GridRange {
  return {
    startRow: Math.min(anchor.row, end.row),
    startCol: Math.min(anchor.col, end.col),
    endRow: Math.max(anchor.row, end.row),
    endCol: Math.max(anchor.col, end.col),
  };
}

function parseCellPosition(element: Element | null, root: HTMLElement | null): CellCoord | null {
  if (!element || !root || !root.contains(element)) return null;
  const cellEl = element.closest('[data-cell-position]');
  if (!cellEl || !root.contains(cellEl)) return null;
  const attr = cellEl.getAttribute('data-cell-position');
  if (!attr) return null;
  const [rowStr, colStr] = attr.split(',');
  const row = Number(rowStr);
  const col = Number(colStr);
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return null;
  return { row, col };
}

export function VirtualizedTabularGrid({
  sessionId,
  totalRows,
  totalColumns,
  firstRowAsHeader,
  columnLabels,
  initialSourceRows,
  searchActive,
  searchQuery,
  searchMatchCount,
  searchTotalVisibleCount,
  searchId,
  searchComplete,
  isFindOpen,
  onOpenFind,
  onCloseFind,
  onSearchQueryChange,
  readRows,
  onVisibleBoundsChange,
}: VirtualizedTabularGridProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusSinkRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const [viewportSize, setViewportSize] = useState({
    width: DEFAULT_VIEWPORT_WIDTH,
    height: DEFAULT_VIEWPORT_HEIGHT,
  });
  const [scrollState, setScrollState] = useState({
    virtualTop: 0,
    domTop: 0,
    scrollLeft: 0,
  });
  const [columnWidths, setColumnWidths] = useState<Record<number, number>>({});
  const [focusedCell, setFocusedCell] = useState<CellCoord | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<CellCoord | null>(null);
  const [selectionEnd, setSelectionEnd] = useState<CellCoord | null>(null);
  const [selectionKind, setSelectionKind] = useState<SelectionKind>('cells');
  const [, setCacheVersion] = useState(0);

  const displayRowCount = Math.max(0, searchActive ? searchMatchCount : totalRows);
  const maxDisplayRowNumber = Math.max(1, searchActive ? searchTotalVisibleCount : totalRows);
  const gutterWidth = computeRowGutterWidth(maxDisplayRowNumber);
  const headerHeight = firstRowAsHeader ? HEADER_ROW_HEIGHT * 2 : HEADER_ROW_HEIGHT;
  const bodyViewportHeight = Math.max(VIRTUAL_ROW_HEIGHT, viewportSize.height - headerHeight);
  const bodyViewportWidth = Math.max(100, viewportSize.width - gutterWidth);

  const handleColumnResize = useCallback((colIndex: number, width: number) => {
    setColumnWidths((prev) => (prev[colIndex] === width ? prev : { ...prev, [colIndex]: width }));
  }, []);

  const { getColWidth, handleResizeStart } = useColumnResize({
    columnWidths,
    onColumnResize: handleColumnResize,
  });

  const { offsets: columnOffsets, totalWidth: totalColsWidth } = useMemo(
    () => computeColumnOffsets(totalColumns, getColWidth),
    [totalColumns, getColWidth]
  );

  const totalGridWidth = gutterWidth + totalColsWidth;

  const metrics = useMemo(
    () => computeVirtualScrollMetrics(displayRowCount, bodyViewportHeight, VIRTUAL_ROW_HEIGHT),
    [displayRowCount, bodyViewportHeight]
  );

  const virtualTopRef = useRef(0);
  const domTopRef = useRef(0);
  const expectedDomTopRef = useRef<number | null>(null);
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  const bodyViewportHeightRef = useRef(bodyViewportHeight);
  bodyViewportHeightRef.current = bodyViewportHeight;

  const cacheRef = useRef<TabularRowPageCache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = new TabularRowPageCache(TABULAR_PAGE_SIZE, TABULAR_MAX_CACHED_PAGES);
  }
  const cacheKey = `${sessionId}|${firstRowAsHeader ? '1' : '0'}|${searchActive ? (searchId ?? 'pending') : ''}`;
  const cacheKeyRef = useRef<string | null>(null);
  const initialRowsRef = useRef<ReadonlyArray<readonly string[]>>(initialSourceRows);
  const epochRef = useRef(0);
  const inFlightPagesRef = useRef<Set<number>>(new Set());

  if (
    cacheKeyRef.current !== cacheKey ||
    (!searchActive && initialRowsRef.current !== initialSourceRows)
  ) {
    cacheKeyRef.current = cacheKey;
    initialRowsRef.current = initialSourceRows;
    epochRef.current += 1;
    inFlightPagesRef.current.clear();
    cacheRef.current.clear();
    if (!searchActive && initialSourceRows.length > 0) {
      cacheRef.current.seedInitialRows(
        initialSourceRows,
        firstRowAsHeader,
        totalRows + (firstRowAsHeader ? 1 : 0)
      );
    }
  }

  const prevSessionRef = useRef(sessionId);
  const prevSearchKeyRef = useRef(searchActive ? (searchId ?? 'pending') : '');
  useEffect(() => {
    const sessionChanged = prevSessionRef.current !== sessionId;
    const nextSearchKey = searchActive ? (searchId ?? 'pending') : '';
    const searchChanged = prevSearchKeyRef.current !== nextSearchKey;
    prevSessionRef.current = sessionId;
    prevSearchKeyRef.current = nextSearchKey;

    if (sessionChanged) {
      setColumnWidths({});
      setFocusedCell(null);
      setSelectionAnchor(null);
      setSelectionEnd(null);
      setSelectionKind('cells');
    }
    if (sessionChanged || searchChanged) {
      virtualTopRef.current = 0;
      domTopRef.current = 0;
      expectedDomTopRef.current = null;
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        if (sessionChanged) {
          scrollRef.current.scrollLeft = 0;
        }
      }
      setScrollState((prev) => ({
        virtualTop: 0,
        domTop: 0,
        scrollLeft: sessionChanged ? 0 : prev.scrollLeft,
      }));
    }
  }, [sessionId, searchActive, searchId]);

  useEffect(() => {
    if (virtualTopRef.current <= metrics.maxVirtualTop) return;
    const clampedVirtual = metrics.maxVirtualTop;
    const clampedDom = virtualTopToDomTop(clampedVirtual, metrics);
    virtualTopRef.current = clampedVirtual;
    domTopRef.current = clampedDom;
    expectedDomTopRef.current = metrics.isScaled ? clampedDom : null;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = clampedDom;
    }
    setScrollState((prev) => ({
      ...prev,
      virtualTop: clampedVirtual,
      domTop: clampedDom,
    }));
  }, [metrics]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateSize = () => {
      const nextWidth = el.clientWidth > 0 ? el.clientWidth : DEFAULT_VIEWPORT_WIDTH;
      const nextHeight = el.clientHeight > 0 ? el.clientHeight : DEFAULT_VIEWPORT_HEIGHT;
      setViewportSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isFindOpen) return;
    safeFocus(findInputRef.current);
    findInputRef.current?.select();
  }, [isFindOpen]);

  const { startRow, endRow } = useMemo(
    () =>
      computeVisibleRowRange(
        scrollState.virtualTop,
        bodyViewportHeight,
        displayRowCount,
        ROW_OVERSCAN,
        VIRTUAL_ROW_HEIGHT
      ),
    [scrollState.virtualTop, bodyViewportHeight, displayRowCount]
  );

  const { startCol, endCol } = useMemo(
    () =>
      computeVisibleColumnRange(
        scrollState.scrollLeft,
        bodyViewportWidth,
        columnOffsets,
        totalColumns,
        COL_OVERSCAN
      ),
    [scrollState.scrollLeft, bodyViewportWidth, columnOffsets, totalColumns]
  );

  useEffect(() => {
    onVisibleBoundsChange?.({ startRow, endRow });
  }, [startRow, endRow, onVisibleBoundsChange]);

  useEffect(() => {
    const cache = cacheRef.current;
    if (!cache || displayRowCount <= 0 || endRow <= startRow) return;
    if (searchActive && !searchId) return;

    const firstPage = Math.floor(startRow / TABULAR_PAGE_SIZE);
    const lastPage = Math.floor((endRow - 1) / TABULAR_PAGE_SIZE);
    const maxPage = Math.floor((displayRowCount - 1) / TABULAR_PAGE_SIZE);
    const pagesToFetch: number[] = [];

    for (let page = firstPage; page <= lastPage; page++) {
      pagesToFetch.push(page);
    }
    if (firstPage > 0) pagesToFetch.push(firstPage - 1);
    if (lastPage < maxPage) pagesToFetch.push(lastPage + 1);

    const requestEpoch = epochRef.current;

    for (const page of pagesToFetch) {
      const pageStartRow = page * TABULAR_PAGE_SIZE;
      const expectedCount = Math.min(TABULAR_PAGE_SIZE, displayRowCount - pageStartRow);
      if (expectedCount <= 0) continue;
      if (cache.hasPage(page, expectedCount) || inFlightPagesRef.current.has(page)) continue;

      inFlightPagesRef.current.add(page);
      void readRows({
        startRow: pageStartRow,
        count: TABULAR_PAGE_SIZE,
        firstRowAsHeader,
        ...(searchActive && searchId ? { searchId } : {}),
      })
        .then((response) => {
          if (!mountedRef.current || epochRef.current !== requestEpoch) return;
          inFlightPagesRef.current.delete(page);
          cache.setPage(page, response.rows);
          setCacheVersion((version) => version + 1);
        })
        .catch(() => {
          if (epochRef.current === requestEpoch) {
            inFlightPagesRef.current.delete(page);
          }
        });
    }
  }, [
    startRow,
    endRow,
    displayRowCount,
    cacheKey,
    readRows,
    firstRowAsHeader,
    searchActive,
    searchId,
  ]);

  useEffect(() => {
    if (!metrics.isScaled) return;
    const el = scrollRef.current;
    if (!el) return;

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      const currentMetrics = metricsRef.current;
      if (!currentMetrics.isScaled) return;

      const deltaScale =
        event.deltaMode === 1
          ? VIRTUAL_ROW_HEIGHT
          : event.deltaMode === 2
            ? bodyViewportHeightRef.current
            : 1;
      const deltaY = event.deltaY * deltaScale;
      const deltaX = event.deltaX * deltaScale;

      event.preventDefault();

      const nextVirtualTop = clamp(virtualTopRef.current + deltaY, 0, currentMetrics.maxVirtualTop);
      const nextDomTop = virtualTopToDomTop(nextVirtualTop, currentMetrics);
      virtualTopRef.current = nextVirtualTop;
      domTopRef.current = nextDomTop;
      expectedDomTopRef.current = nextDomTop;
      el.scrollTop = nextDomTop;
      if (deltaX !== 0) {
        el.scrollLeft = Math.max(0, el.scrollLeft + deltaX);
      }
      const nextScrollLeft = el.scrollLeft;
      setScrollState((prev) =>
        prev.virtualTop === nextVirtualTop &&
        prev.domTop === nextDomTop &&
        prev.scrollLeft === nextScrollLeft
          ? prev
          : { virtualTop: nextVirtualTop, domTop: nextDomTop, scrollLeft: nextScrollLeft }
      );
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [metrics.isScaled]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nextScrollLeft = Math.max(0, el.scrollLeft);
    const currentMetrics = metricsRef.current;

    if (!currentMetrics.isScaled) {
      const nextTop = clamp(el.scrollTop, 0, currentMetrics.maxVirtualTop);
      virtualTopRef.current = nextTop;
      domTopRef.current = nextTop;
      expectedDomTopRef.current = null;
      setScrollState((prev) =>
        prev.virtualTop === nextTop && prev.domTop === nextTop && prev.scrollLeft === nextScrollLeft
          ? prev
          : { virtualTop: nextTop, domTop: nextTop, scrollLeft: nextScrollLeft }
      );
      return;
    }

    const nextDomTop = clamp(el.scrollTop, 0, currentMetrics.maxDomTop);
    if (
      expectedDomTopRef.current !== null &&
      Math.abs(nextDomTop - expectedDomTopRef.current) <= 1
    ) {
      setScrollState((prev) =>
        prev.scrollLeft === nextScrollLeft ? prev : { ...prev, scrollLeft: nextScrollLeft }
      );
      return;
    }

    expectedDomTopRef.current = null;
    const nextVirtualTop = domTopToVirtualTop(nextDomTop, currentMetrics);
    virtualTopRef.current = nextVirtualTop;
    domTopRef.current = nextDomTop;
    setScrollState((prev) =>
      prev.virtualTop === nextVirtualTop &&
      prev.domTop === nextDomTop &&
      prev.scrollLeft === nextScrollLeft
        ? prev
        : { virtualTop: nextVirtualTop, domTop: nextDomTop, scrollLeft: nextScrollLeft }
    );
  }, []);

  const scrollToCell = useCallback(
    (row: number, col: number) => {
      const el = scrollRef.current;
      const currentMetrics = metricsRef.current;
      const rowTop = row * VIRTUAL_ROW_HEIGHT;
      const rowBottom = rowTop + VIRTUAL_ROW_HEIGHT;
      let nextVirtualTop = virtualTopRef.current;

      if (rowTop < nextVirtualTop) {
        nextVirtualTop = rowTop;
      } else if (rowBottom > nextVirtualTop + bodyViewportHeight) {
        nextVirtualTop = rowBottom - bodyViewportHeight;
      }
      nextVirtualTop = clamp(nextVirtualTop, 0, currentMetrics.maxVirtualTop);
      const nextDomTop = virtualTopToDomTop(nextVirtualTop, currentMetrics);

      let nextScrollLeft = el ? el.scrollLeft : scrollState.scrollLeft;
      if (col >= 0 && col < columnOffsets.length) {
        const colLeft = columnOffsets[col];
        const colRight = colLeft + getColWidth(col);
        if (colLeft < nextScrollLeft) {
          nextScrollLeft = colLeft;
        } else if (colRight > nextScrollLeft + bodyViewportWidth) {
          nextScrollLeft = Math.max(0, colRight - bodyViewportWidth);
        }
      }

      virtualTopRef.current = nextVirtualTop;
      domTopRef.current = nextDomTop;
      expectedDomTopRef.current = currentMetrics.isScaled ? nextDomTop : null;
      if (el) {
        el.scrollTop = nextDomTop;
        el.scrollLeft = nextScrollLeft;
      }
      setScrollState((prev) =>
        prev.virtualTop === nextVirtualTop &&
        prev.domTop === nextDomTop &&
        prev.scrollLeft === nextScrollLeft
          ? prev
          : { virtualTop: nextVirtualTop, domTop: nextDomTop, scrollLeft: nextScrollLeft }
      );
    },
    [bodyViewportHeight, bodyViewportWidth, columnOffsets, getColWidth, scrollState.scrollLeft]
  );

  const selection = useMemo<GridRange | null>(() => {
    const end = selectionEnd ?? focusedCell;
    if (selectionAnchor && end) {
      return normalizeSelectionRange(selectionAnchor, end);
    }
    if (focusedCell) {
      return {
        startRow: focusedCell.row,
        startCol: focusedCell.col,
        endRow: focusedCell.row,
        endCol: focusedCell.col,
      };
    }
    return null;
  }, [focusedCell, selectionAnchor, selectionEnd]);

  const isCellInSelection = useCallback(
    (row: number, col: number): boolean => {
      if (!selection) return false;
      return (
        row >= selection.startRow &&
        row <= selection.endRow &&
        col >= selection.startCol &&
        col <= selection.endCol
      );
    },
    [selection]
  );

  const isColumnHeaderSelected = useCallback(
    (col: number): boolean => {
      if (selectionKind !== 'column-letters' || !selection || displayRowCount === 0) return false;
      return (
        selection.startCol <= col &&
        selection.endCol >= col &&
        selection.startRow === 0 &&
        selection.endRow === displayRowCount - 1
      );
    },
    [displayRowCount, selection, selectionKind]
  );

  const isRowHeaderSelected = useCallback(
    (row: number): boolean => {
      if (selectionKind !== 'row-numbers' || !selection || totalColumns === 0) return false;
      return (
        selection.startRow <= row &&
        selection.endRow >= row &&
        selection.startCol === 0 &&
        selection.endCol === totalColumns - 1
      );
    },
    [selection, selectionKind, totalColumns]
  );

  const getBoundedSelection = useCallback((): GridRange | null => {
    if (!selection || totalColumns === 0 || displayRowCount === 0) return null;
    const startRowBound = clamp(selection.startRow, 0, displayRowCount - 1);
    const endRowRaw = clamp(selection.endRow, startRowBound, displayRowCount - 1);
    const startColBound = clamp(selection.startCol, 0, totalColumns - 1);
    const endColBound = clamp(selection.endCol, startColBound, totalColumns - 1);
    const colCount = endColBound - startColBound + 1;
    const maxRowsByCellCap = Math.max(1, Math.floor(MAX_COPY_CELLS / Math.max(1, colCount)));
    const endRowBound = Math.min(endRowRaw, startRowBound + maxRowsByCellCap - 1);
    return {
      startRow: startRowBound,
      endRow: endRowBound,
      startCol: startColBound,
      endCol: endColBound,
    };
  }, [displayRowCount, selection, totalColumns]);

  const buildCachedTsv = useCallback((range: GridRange): { complete: boolean; tsv: string } => {
    const cache = cacheRef.current;
    if (!cache) return { complete: false, tsv: '' };
    let complete = true;
    const lines: string[] = [];
    for (let r = range.startRow; r <= range.endRow; r++) {
      const rowSlice = cache.getRow(r);
      if (!rowSlice) {
        complete = false;
        break;
      }
      const cols: string[] = [];
      for (let c = range.startCol; c <= range.endCol; c++) {
        cols.push(rowSlice.cells[c] ?? '');
      }
      lines.push(cols.join('\t'));
    }
    return { complete, tsv: lines.join('\n') };
  }, []);

  const copySelectionAsync = useCallback(async () => {
    const range = getBoundedSelection();
    if (!range) return;
    const cached = buildCachedTsv(range);
    if (cached.complete) {
      await navigator.clipboard?.writeText(cached.tsv).catch(() => {});
      return;
    }

    const rowCount = range.endRow - range.startRow + 1;
    const cache = cacheRef.current;
    const fetchedRows = new Map<number, readonly string[]>();
    if (rowCount <= MAX_COPY_FETCH_ROWS) {
      try {
        const response = await readRows({
          startRow: range.startRow,
          count: rowCount,
          firstRowAsHeader,
          ...(searchActive && searchId ? { searchId } : {}),
        });
        for (let i = 0; i < response.rows.length; i++) {
          fetchedRows.set(range.startRow + i, response.rows[i].cells);
        }
      } catch {
        return;
      }
    }

    const lines: string[] = [];
    for (let r = range.startRow; r <= range.endRow; r++) {
      const cells = cache?.getRow(r)?.cells ?? fetchedRows.get(r);
      const cols: string[] = [];
      for (let c = range.startCol; c <= range.endCol; c++) {
        cols.push(cells?.[c] ?? '');
      }
      lines.push(cols.join('\t'));
    }
    await navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
  }, [buildCachedTsv, firstRowAsHeader, getBoundedSelection, readRows, searchActive, searchId]);

  const handleCopyEvent = useCallback(
    (event: React.ClipboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        return;
      }
      const range = getBoundedSelection();
      if (!range) return;
      const cached = buildCachedTsv(range);
      event.preventDefault();
      if (cached.complete) {
        event.clipboardData.setData('text/plain', cached.tsv);
        return;
      }
      void copySelectionAsync();
    },
    [buildCachedTsv, copySelectionAsync, getBoundedSelection]
  );

  const handleCloseFind = useCallback(() => {
    onCloseFind();
    safeFocus(focusSinkRef.current);
  }, [onCloseFind]);

  const handleRootKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        onOpenFind();
      }
    },
    [onOpenFind]
  );

  const moveFocus = useCallback(
    (nextRow: number, nextCol: number, extend: boolean) => {
      if (displayRowCount <= 0 || totalColumns <= 0) return;
      const row = clamp(nextRow, 0, displayRowCount - 1);
      const col = clamp(nextCol, 0, totalColumns - 1);
      const nextCoord = { row, col };
      setSelectionKind('cells');
      setFocusedCell(nextCoord);
      if (extend && selectionAnchor) {
        setSelectionEnd(nextCoord);
      } else {
        setSelectionAnchor(nextCoord);
        setSelectionEnd(null);
      }
      scrollToCell(row, col);
    },
    [displayRowCount, scrollToCell, selectionAnchor, totalColumns]
  );

  const handleSinkKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        onOpenFind();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'c') {
        if (
          selection &&
          typeof navigator !== 'undefined' &&
          typeof navigator.clipboard?.writeText === 'function'
        ) {
          event.preventDefault();
          event.stopPropagation();
          void copySelectionAsync();
        }
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        if (isFindOpen) {
          handleCloseFind();
          return;
        }
        setFocusedCell(null);
        setSelectionAnchor(null);
        setSelectionEnd(null);
        setSelectionKind('cells');
        return;
      }

      if (displayRowCount <= 0 || totalColumns <= 0) return;

      const current = focusedCell ?? { row: 0, col: 0 };
      const extend = event.shiftKey;
      const jump = event.metaKey || event.ctrlKey;
      const pageStep = Math.max(1, Math.floor(bodyViewportHeight / VIRTUAL_ROW_HEIGHT));
      const maxRow = displayRowCount - 1;
      const maxCol = totalColumns - 1;

      switch (event.key) {
        case 'ArrowUp':
          event.preventDefault();
          moveFocus(jump ? 0 : current.row - 1, current.col, extend);
          break;
        case 'ArrowDown':
          event.preventDefault();
          moveFocus(jump ? maxRow : current.row + 1, current.col, extend);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          moveFocus(current.row, jump ? 0 : current.col - 1, extend);
          break;
        case 'ArrowRight':
          event.preventDefault();
          moveFocus(current.row, jump ? maxCol : current.col + 1, extend);
          break;
        case 'PageUp':
          event.preventDefault();
          moveFocus(current.row - pageStep, current.col, extend);
          break;
        case 'PageDown':
          event.preventDefault();
          moveFocus(current.row + pageStep, current.col, extend);
          break;
        case 'Home':
          event.preventDefault();
          moveFocus(jump ? 0 : current.row, 0, extend);
          break;
        case 'End':
          event.preventDefault();
          moveFocus(jump ? maxRow : current.row, maxCol, extend);
          break;
        case 'Tab':
          event.preventDefault();
          if (event.shiftKey) {
            if (current.col > 0) moveFocus(current.row, current.col - 1, false);
            else if (current.row > 0) moveFocus(current.row - 1, maxCol, false);
          } else {
            if (current.col < maxCol) moveFocus(current.row, current.col + 1, false);
            else if (current.row < maxRow) moveFocus(current.row + 1, 0, false);
          }
          break;
        case 'Enter':
          event.preventDefault();
          moveFocus(current.row + 1, current.col, false);
          break;
        default:
          break;
      }
    },
    [
      bodyViewportHeight,
      copySelectionAsync,
      displayRowCount,
      focusedCell,
      handleCloseFind,
      isFindOpen,
      moveFocus,
      onOpenFind,
      selection,
      totalColumns,
    ]
  );

  const handleSinkBlur = useCallback((event: React.FocusEvent) => {
    const relatedTarget = event.relatedTarget as HTMLElement | null;
    if (relatedTarget && rootRef.current?.contains(relatedTarget)) return;
  }, []);

  const handleCellMouseDown = useCallback(
    (row: number, col: number, event: React.MouseEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      dragCleanupRef.current?.();

      const coord = { row, col };
      setSelectionKind('cells');
      if (event.shiftKey && selectionAnchor) {
        setSelectionEnd(coord);
        setFocusedCell(coord);
      } else {
        setFocusedCell(coord);
        setSelectionAnchor(coord);
        setSelectionEnd(null);
      }
      safeFocus(focusSinkRef.current);

      const onMouseMove = (moveEvent: MouseEvent) => {
        if (typeof document.elementFromPoint !== 'function') return;
        const hit = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
        const target = parseCellPosition(hit, rootRef.current);
        if (!target) return;
        setSelectionEnd(target);
        setFocusedCell(target);
      };
      const cleanup = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', cleanup);
        dragCleanupRef.current = null;
      };
      dragCleanupRef.current = cleanup;
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', cleanup);
    },
    [selectionAnchor]
  );

  const handleColumnHeaderMouseDown = useCallback(
    (colIndex: number, event: React.MouseEvent) => {
      if (event.button !== 0 || displayRowCount <= 0 || totalColumns <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      const anchorCol =
        event.shiftKey && selectionKind === 'column-letters' && selectionAnchor
          ? selectionAnchor.col
          : colIndex;
      setSelectionKind('column-letters');
      setSelectionAnchor({ row: 0, col: anchorCol });
      setSelectionEnd({ row: displayRowCount - 1, col: colIndex });
      setFocusedCell({ row: 0, col: colIndex });
      safeFocus(focusSinkRef.current);
    },
    [displayRowCount, selectionAnchor, selectionKind, totalColumns]
  );

  const handleRowHeaderMouseDown = useCallback(
    (rowIndex: number, event: React.MouseEvent) => {
      if (event.button !== 0 || displayRowCount <= 0 || totalColumns <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      const anchorRow =
        event.shiftKey && selectionKind === 'row-numbers' && selectionAnchor
          ? selectionAnchor.row
          : rowIndex;
      setSelectionKind('row-numbers');
      setSelectionAnchor({ row: anchorRow, col: 0 });
      setSelectionEnd({ row: rowIndex, col: totalColumns - 1 });
      setFocusedCell({ row: rowIndex, col: 0 });
      safeFocus(focusSinkRef.current);
    },
    [displayRowCount, selectionAnchor, selectionKind, totalColumns]
  );

  const autoFitColumn = useCallback(
    (colIndex: number) => {
      if (colIndex < 0 || colIndex >= totalColumns) return;
      const cache = cacheRef.current;
      const values: string[] = [columnIndexToLetter(colIndex)];
      if (firstRowAsHeader && columnLabels?.[colIndex]) {
        values.push(columnLabels[colIndex]);
      }
      if (cache) {
        for (let r = startRow; r < endRow; r++) {
          const text = cache.getRow(r)?.cells[colIndex];
          if (text) values.push(text);
        }
      }
      handleColumnResize(colIndex, autoFitColumnWidth(values, { minWidth: MIN_COL_WIDTH }));
    },
    [columnLabels, endRow, firstRowAsHeader, handleColumnResize, startRow, totalColumns]
  );

  const leftSpacerWidth = startCol < columnOffsets.length ? columnOffsets[startCol] : 0;
  const visibleColIndices = useMemo(() => {
    const indices: number[] = [];
    for (let c = startCol; c < endCol; c++) indices.push(c);
    return indices;
  }, [startCol, endCol]);

  const visibleRowIndices = useMemo(() => {
    const indices: number[] = [];
    for (let r = startRow; r < endRow; r++) indices.push(r);
    return indices;
  }, [startRow, endRow]);

  const cache = cacheRef.current;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={handleRootKeyDown}
      onCopy={handleCopyEvent}
      data-ph-no-capture=""
      data-analytics-block="true"
      data-ph-mask="true"
      data-table-root="true"
      data-testid="table-grid"
      data-read-only="true"
      data-virtualized="true"
      className="ph-no-capture outline-none relative h-full flex flex-col"
    >
      <div
        ref={focusSinkRef}
        tabIndex={0}
        className="table-focus-sink sr-only"
        aria-hidden="true"
        aria-label="Table keyboard navigation"
        onKeyDown={handleSinkKeyDown}
        onBlur={handleSinkBlur}
      />

      <TableGridFindOverlay
        isFindOpen={isFindOpen}
        searchActive={searchActive}
        globalSearch={searchQuery}
        setGlobalSearch={onSearchQueryChange}
        closeFind={handleCloseFind}
        findInputRef={findInputRef}
        searchedCount={searchMatchCount}
        visibleCount={searchTotalVisibleCount}
      />

      <div
        ref={scrollRef}
        data-testid="table-grid-scroll"
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-auto relative bg-bg"
      >
        {totalColumns === 0 ? (
          <div className="p-4 text-center text-fg-muted text-sm">No table data</div>
        ) : (
          <>
            <div className="sticky top-0 z-20" style={{ width: totalGridWidth }}>
              <div
                data-testid="table-column-letters-row"
                className="h-5 bg-bg-subtle border-b border-border flex"
              >
                <div
                  className="sticky left-0 z-30 shrink-0 h-5 bg-bg-subtle border-r border-border"
                  style={{ width: gutterWidth }}
                />
                <div className="shrink-0" style={{ width: leftSpacerWidth }} />
                {visibleColIndices.map((colIndex) => {
                  const colWidth = getColWidth(colIndex);
                  const letter = columnIndexToLetter(colIndex);
                  const columnSelected = isColumnHeaderSelected(colIndex);
                  return (
                    <div
                      key={colIndex}
                      data-testid={`table-column-header-${letter}`}
                      data-table-header-col={colIndex}
                      data-table-header-kind="letters"
                      aria-selected={columnSelected ? true : undefined}
                      title={`Select column ${letter}`}
                      style={{ width: colWidth, minWidth: MIN_COL_WIDTH }}
                      onMouseDown={(event) => handleColumnHeaderMouseDown(colIndex, event)}
                      className={`relative shrink-0 h-5 flex items-center justify-center px-1.5 text-xs font-medium leading-none select-none cursor-pointer truncate ${
                        columnSelected
                          ? 'bg-accent/10 border-r border-accent/30 text-accent'
                          : 'bg-bg-subtle border-r border-border text-fg-muted'
                      }`}
                    >
                      <span className="truncate">{letter}</span>
                      <div
                        data-column-resize-handle="true"
                        title="Drag to resize · double-click to fit"
                        className="absolute top-0 right-[-2px] w-[5px] h-full cursor-col-resize z-30 hover:bg-accent/50"
                        onPointerDown={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          handleResizeStart(colIndex, event);
                        }}
                        onMouseDown={(event) => {
                          event.stopPropagation();
                        }}
                        onDoubleClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          autoFitColumn(colIndex);
                        }}
                      />
                    </div>
                  );
                })}
              </div>

              {firstRowAsHeader && (
                <div
                  data-testid="table-column-labels-row"
                  className="h-5 bg-bg border-b border-border flex"
                >
                  <div
                    className="sticky left-0 z-30 shrink-0 h-5 bg-bg border-r border-border"
                    style={{ width: gutterWidth }}
                  />
                  <div className="shrink-0" style={{ width: leftSpacerWidth }} />
                  {visibleColIndices.map((colIndex) => {
                    const colWidth = getColWidth(colIndex);
                    const label = columnLabels?.[colIndex]?.trim() ?? '';
                    return (
                      <div
                        key={colIndex}
                        data-testid={`table-column-label-cell-${colIndex}`}
                        data-table-header-col={colIndex}
                        data-table-header-kind="labels"
                        title={label || undefined}
                        style={{ width: colWidth, minWidth: MIN_COL_WIDTH }}
                        className="shrink-0 h-5 flex items-center px-1.5 text-xs font-medium leading-none text-fg bg-bg border-r border-border truncate select-none"
                      >
                        <span className="truncate" data-testid={`table-column-label-${colIndex}`}>
                          {label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div
              data-testid="virtualized-table-body"
              className="relative"
              style={{ height: metrics.domHeight, width: totalGridWidth }}
            >
              {visibleRowIndices.map((rowIndex) => {
                const rowSlice = cache.getRow(rowIndex);
                const isLoadingRow = rowSlice === undefined;
                const displayRowNumber = rowSlice ? rowSlice.dataRow + 1 : rowIndex + 1;
                const rowDomTop = computeRowDomTop(
                  rowIndex,
                  scrollState.virtualTop,
                  scrollState.domTop,
                  metrics,
                  VIRTUAL_ROW_HEIGHT
                );
                const rowSelected = isRowHeaderSelected(rowIndex);

                return (
                  <div
                    key={rowIndex}
                    data-virtual-row={rowIndex}
                    data-loading-row={isLoadingRow ? 'true' : undefined}
                    className="absolute top-0 left-0 flex border-b border-border"
                    style={{
                      height: VIRTUAL_ROW_HEIGHT,
                      width: totalGridWidth,
                      transform: `translate3d(0, ${rowDomTop}px, 0)`,
                    }}
                  >
                    <div
                      data-table-row-header={rowIndex}
                      aria-selected={rowSelected ? true : undefined}
                      title={`Select row ${displayRowNumber}`}
                      style={{ width: gutterWidth }}
                      onMouseDown={(event) => handleRowHeaderMouseDown(rowIndex, event)}
                      className={`sticky left-0 z-10 shrink-0 h-full flex items-center justify-center px-1 text-xs tabular-nums select-none cursor-pointer ${
                        rowSelected
                          ? 'bg-accent/10 border-r border-accent/30 text-accent'
                          : 'bg-bg-subtle border-r border-border text-fg-muted'
                      }`}
                    >
                      {displayRowNumber}
                    </div>
                    <div className="shrink-0" style={{ width: leftSpacerWidth }} />
                    {visibleColIndices.map((colIndex) => {
                      const cellText = rowSlice?.cells[colIndex] ?? '';
                      const isFocused =
                        focusedCell?.row === rowIndex && focusedCell?.col === colIndex;
                      const isSelected = isCellInSelection(rowIndex, colIndex);
                      return (
                        <div
                          key={colIndex}
                          data-cell-position={`${rowIndex},${colIndex}`}
                          data-table-selected={isSelected ? 'true' : undefined}
                          data-loading-row={isLoadingRow ? 'true' : undefined}
                          aria-label={`Cell row ${displayRowNumber}, column ${colIndex + 1}`}
                          title={cellText || undefined}
                          style={{ width: getColWidth(colIndex) }}
                          onMouseDown={(event) => handleCellMouseDown(rowIndex, colIndex, event)}
                          className="relative shrink-0 h-full border-r border-border text-xs px-1.5 flex items-center truncate select-none cursor-cell text-fg"
                        >
                          {isSelected && !isFocused && (
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 bg-fg/[0.08]"
                            />
                          )}
                          {isFocused && (
                            <div
                              aria-hidden="true"
                              data-testid="cell-focus-ring"
                              className="pointer-events-none absolute inset-0 border-2 border-accent"
                            />
                          )}
                          {isLoadingRow ? (
                            <span className="h-2.5 w-3/4 rounded bg-bg-muted animate-pulse" />
                          ) : (
                            <span className="truncate">{cellText}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {searchActive && displayRowCount === 0 && (
              <div className="p-4 text-center text-xs text-fg-muted">
                {searchComplete ? 'No matching rows' : 'Searching...'}
              </div>
            )}
          </>
        )}
      </div>

      <TableGridFilterStatus
        visible={searchActive}
        shown={searchMatchCount}
        total={searchTotalVisibleCount}
      />
    </div>
  );
}

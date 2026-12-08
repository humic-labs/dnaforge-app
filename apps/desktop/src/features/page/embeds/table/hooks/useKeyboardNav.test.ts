// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CellPosition } from '../types';
import { useKeyboardNav } from './useKeyboardNav';

function renderNavigation(rows: number, cols: number, onEscape?: () => boolean) {
  const { result } = renderHook(() => useKeyboardNav({ rows, cols, onEscape }));
  const input = { current: document.createElement('input') };
  function focus(cell: CellPosition | null) {
    act(() => result.current.setFocusedCell(cell));
  }
  function press(key: string, shiftKey = false) {
    const event = new KeyboardEvent('keydown', { key, shiftKey, cancelable: true });
    act(() => result.current.handleKeyDown(event as unknown as ReactKeyboardEvent, input));
    return event.defaultPrevented;
  }
  return { result, focus, press };
}

describe('useKeyboardNav', () => {
  it('starts unfocused, leaves unclaimed keys alone and supports setting and clearing focus', () => {
    const { result, focus, press } = renderNavigation(3, 3);
    expect(result.current.focusedCell).toBeNull();
    expect(press('ArrowDown')).toBe(false);
    focus({ row: 1, col: 2 });
    expect(result.current.focusedCell).toEqual({ row: 1, col: 2 });
    focus(null);
    expect(result.current.focusedCell).toBeNull();
  });

  it('assigns distinct ref callbacks to different cells', () => {
    const { result } = renderNavigation(2, 2);
    const first = result.current.getCellRef(0, 0);
    expect(typeof first).toBe('function');
    expect(result.current.getCellRef(0, 1)).not.toBe(first);
  });

  it.each([
    [1, 1],
    [1, 4],
    [4, 1],
    [2, 2],
    [2, 3],
    [3, 2],
    [3, 3],
  ])('traverses the rows and columns of a %i × %i grid', (rows, cols) => {
    const { result, focus, press } = renderNavigation(rows, cols);
    const grid = Array.from({ length: rows }, (_, row) =>
      Array.from({ length: cols }, (_, col) => ({ row, col }))
    );
    function walk(path: CellPosition[], key: string, shift = false) {
      focus(path[0]);
      for (const cell of path.slice(1)) {
        expect(press(key, shift), key).toBe(true);
        expect(result.current.focusedCell, key).toEqual(cell);
      }
      expect(press(key, shift), key).toBe(key !== 'Enter');
      expect(result.current.focusedCell, key).toEqual(path.at(-1));
    }

    for (const row of grid) {
      walk(row, 'ArrowRight');
      walk([...row].reverse(), 'ArrowLeft');
    }
    for (const { col } of grid[0]) {
      const column = grid.map((row) => row[col]);
      walk(column, 'ArrowDown');
      walk(column, 'Enter');
      walk(column.reverse(), 'ArrowUp');
    }
    const cells = grid.flat();
    walk(cells, 'Tab');
    walk(cells.reverse(), 'Tab', true);
  });

  it.each([false, true])(
    'clears focus unless an Escape handler consumes the key (%s)',
    (handled) => {
      const onEscape = handled ? vi.fn(() => true) : undefined;
      const { result, focus, press } = renderNavigation(3, 3, onEscape);
      const cell = { row: 0, col: 0 };
      focus(cell);
      expect(press('Escape')).toBe(true);
      if (onEscape) expect(onEscape).toHaveBeenCalledOnce();
      expect(result.current.focusedCell).toEqual(handled ? cell : null);
    }
  );
});

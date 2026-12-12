import { expect, type Locator, type Page } from '@playwright/test';

type ElementPaint = {
  key: string;
  backgroundColor: string;
  hovered: boolean;
  transitionProperty: string;
  activeAnimationCount: number;
};

export type SpreadsheetHoverSnapshot = {
  finalPosition: string;
  changedCells: string[];
  changedRows: string[];
  hoveredCells: string[];
  finalTransitionProperty: string;
  transitionedCells: string[];
  animatedCells: string[];
};

async function readPaint(grid: Locator): Promise<{ cells: ElementPaint[]; rows: ElementPaint[] }> {
  return grid.evaluate((element) => {
    const read = (target: Element, key: string): ElementPaint => {
      const style = getComputedStyle(target);
      return {
        key,
        backgroundColor: style.backgroundColor,
        hovered: target.matches(':hover'),
        transitionProperty: style.transitionProperty,
        activeAnimationCount: target
          .getAnimations()
          .filter(
            (animation) => animation.playState === 'pending' || animation.playState === 'running'
          ).length,
      };
    };

    return {
      cells: Array.from(element.querySelectorAll('tbody [data-cell-position]')).map((cell) =>
        read(cell, cell.getAttribute('data-cell-position') ?? '')
      ),
      rows: Array.from(element.querySelectorAll('tbody tr')).map((row, index) =>
        read(row, String(index))
      ),
    };
  });
}

export async function sweepSpreadsheetHover(
  page: Page,
  grid: Locator,
  positions: readonly string[] = ['0,0', '0,1', '1,2', '1,0', '0,2']
): Promise<SpreadsheetHoverSnapshot> {
  const gridBox = await grid.boundingBox();
  if (!gridBox) throw new Error('Spreadsheet grid has no visible bounds');

  await page.mouse.move(Math.max(1, gridBox.x - 8), Math.max(1, gridBox.y - 8));
  const resting = await readPaint(grid);

  for (const position of positions) {
    const cell = grid.locator(`[data-cell-position="${position}"]`);
    const box = await cell.boundingBox();
    if (!box) throw new Error(`Spreadsheet cell ${position} has no visible bounds`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }

  const active = await readPaint(grid);
  const restingCellBackground = new Map(
    resting.cells.map((cell) => [cell.key, cell.backgroundColor] as const)
  );
  const restingRowBackground = new Map(
    resting.rows.map((row) => [row.key, row.backgroundColor] as const)
  );
  const finalPosition = positions.at(-1);
  if (!finalPosition) throw new Error('Spreadsheet hover sweep needs at least one position');
  const finalCell = active.cells.find((cell) => cell.key === finalPosition);
  if (!finalCell) throw new Error(`Spreadsheet cell ${finalPosition} disappeared during the sweep`);

  return {
    finalPosition,
    changedCells: active.cells
      .filter((cell) => restingCellBackground.get(cell.key) !== cell.backgroundColor)
      .map((cell) => cell.key),
    changedRows: active.rows
      .filter((row) => restingRowBackground.get(row.key) !== row.backgroundColor)
      .map((row) => row.key),
    hoveredCells: active.cells.filter((cell) => cell.hovered).map((cell) => cell.key),
    finalTransitionProperty: finalCell.transitionProperty,
    transitionedCells: active.cells
      .filter((cell) => cell.transitionProperty !== 'none')
      .map((cell) => cell.key),
    animatedCells: active.cells
      .filter((cell) => cell.activeAnimationCount > 0)
      .map((cell) => cell.key),
  };
}

export async function expectSingleSpreadsheetHover(page: Page) {
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible({ timeout: 15_000 });

  const snapshot = await sweepSpreadsheetHover(page, grid);

  expect(snapshot.changedCells).toEqual([snapshot.finalPosition]);
  expect(snapshot.changedRows).toEqual([]);
  expect(snapshot.hoveredCells).toEqual([snapshot.finalPosition]);
  expect(snapshot.finalTransitionProperty).toBe('none');
  expect(snapshot.transitionedCells).toEqual([]);
  expect(snapshot.animatedCells).toEqual([]);

  const finalCell = grid.locator(`[data-cell-position="${snapshot.finalPosition}"]`);
  await finalCell.click();
  await expect(finalCell).toHaveAttribute('data-table-selected', 'true');
}

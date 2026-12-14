import { expect, type Page } from '@playwright/test';

export async function openTableFind(page: Page) {
  const grid = page.getByTestId('table-grid');
  await expect(page.getByTestId('table-search-input')).toHaveCount(0);
  await grid.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+F');
  await expect(page.getByTestId('table-search-popover')).toBeVisible();
  return page.getByTestId('table-search-input');
}

async function dragFromCenterToCenter(
  page: Page,
  start: ReturnType<Page['locator']>,
  end: ReturnType<Page['locator']>
) {
  const startBox = await start.boundingBox();
  const endBox = await end.boundingBox();
  expect(startBox).not.toBeNull();
  expect(endBox).not.toBeNull();

  await page.mouse.move((startBox?.x ?? 0) + 6, (startBox?.y ?? 0) + (startBox?.height ?? 0) / 2);
  await page.mouse.down();
  await page.mouse.move(
    (endBox?.x ?? 0) + (endBox?.width ?? 0) - 6,
    (endBox?.y ?? 0) + (endBox?.height ?? 0) / 2,
    { steps: 8 }
  );
  await page.mouse.up();
}

async function copyActiveTableSelection(page: Page): Promise<string> {
  await expect(page.locator('.table-focus-sink')).toBeFocused();
  return page.evaluate(() => {
    const target = document.activeElement;
    if (!target) throw new Error('No active element for table copy');
    const clipboardData = new DataTransfer();
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copyEvent, 'clipboardData', { value: clipboardData });
    target.dispatchEvent(copyEvent);
    return clipboardData.getData('text/plain');
  });
}

async function expectPromotedLabelsSelectedWithoutLetters(page: Page) {
  const grid = page.getByTestId('table-grid');
  await expect(grid.getByTestId('table-column-label-cell-0')).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-label-cell-1')).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-label-cell-2')).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-header-A')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-header-B')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-header-C')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-label-selection-0')).toHaveCount(0);
  await expect(grid.getByTestId('table-column-label-selection-1')).toHaveCount(0);
  await expect(grid.getByTestId('table-column-label-selection-2')).toHaveCount(0);
}

export async function expectLabelHeadersSelectableWithoutLetters(page: Page) {
  const grid = page.getByTestId('table-grid');
  const firstLabel = grid.getByTestId('table-column-label-0');
  const thirdLabel = grid.getByTestId('table-column-label-2');
  const firstBodyCell = grid.locator('[data-cell-position="0,0"]');
  const thirdBodyCell = grid.locator('[data-cell-position="0,2"]');

  await dragFromCenterToCenter(page, firstLabel, thirdLabel);
  await expectPromotedLabelsSelectedWithoutLetters(page);

  const selectedRange = grid.getByTestId('table-promoted-row-selection-range');
  await expect(selectedRange).toHaveCount(1);
  const selectedRangeBox = await selectedRange.boundingBox();
  const firstBox = await firstLabel.boundingBox();
  const thirdBox = await thirdLabel.boundingBox();
  expect(selectedRangeBox).not.toBeNull();
  expect(firstBox).not.toBeNull();
  expect(thirdBox).not.toBeNull();
  const expectedLeft = firstBox?.x ?? 0;
  const expectedRight = (thirdBox?.x ?? 0) + (thirdBox?.width ?? 0);
  expect(Math.abs((selectedRangeBox?.x ?? 0) - expectedLeft)).toBeLessThanOrEqual(2);
  expect(
    Math.abs((selectedRangeBox?.x ?? 0) + (selectedRangeBox?.width ?? 0) - expectedRight)
  ).toBeLessThanOrEqual(2);
  const lettersBox = await grid.getByTestId('table-column-letters-row').boundingBox();
  expect(lettersBox).not.toBeNull();
  expect(selectedRangeBox?.y ?? 0).toBeGreaterThanOrEqual((lettersBox?.y ?? 0) + 16);
  expect(await copyActiveTableSelection(page)).toBe('sample\tcondition\tnotes');

  await firstBodyCell.click();
  await dragFromCenterToCenter(page, firstBodyCell, thirdLabel);
  await expectPromotedLabelsSelectedWithoutLetters(page);
  await expect(firstBodyCell).toHaveAttribute('data-table-selected', 'true');
  await expect(grid.locator('[data-cell-position="0,1"]')).toHaveAttribute(
    'data-table-selected',
    'true'
  );
  await expect(thirdBodyCell).toHaveAttribute('data-table-selected', 'true');
  expect(await copyActiveTableSelection(page)).toBe(
    'sample\tcondition\tnotes\nA1\tcontrol\talpha, beta'
  );

  await firstBodyCell.click();
  await dragFromCenterToCenter(page, firstLabel, thirdBodyCell);
  await expectPromotedLabelsSelectedWithoutLetters(page);
  await expect(firstBodyCell).toHaveAttribute('data-table-selected', 'true');
  await expect(grid.locator('[data-cell-position="0,1"]')).toHaveAttribute(
    'data-table-selected',
    'true'
  );
  await expect(thirdBodyCell).toHaveAttribute('data-table-selected', 'true');
  expect(await copyActiveTableSelection(page)).toBe(
    'sample\tcondition\tnotes\nA1\tcontrol\talpha, beta'
  );
}

export async function expectAllDataRowsBodyDragDoesNotSelectColumnLetters(page: Page) {
  const grid = page.getByTestId('table-grid');
  const bottomRightBodyCell = grid.locator('[data-cell-position="1,2"]');
  const topLeftBodyCell = grid.locator('[data-cell-position="0,0"]');

  await dragFromCenterToCenter(page, bottomRightBodyCell, topLeftBodyCell);

  await expect(grid.getByTestId('table-column-header-A')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-header-B')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(grid.getByTestId('table-column-header-C')).not.toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(topLeftBodyCell).toHaveAttribute('data-table-selected', 'true');
  await expect(grid.locator('[data-cell-position="0,1"]')).toHaveAttribute(
    'data-table-selected',
    'true'
  );
  await expect(grid.locator('[data-cell-position="0,2"]')).toHaveAttribute(
    'data-table-selected',
    'true'
  );
  await expect(grid.locator('[data-cell-position="1,0"]')).toHaveAttribute(
    'data-table-selected',
    'true'
  );
  await expect(grid.locator('[data-cell-position="1,1"]')).toHaveAttribute(
    'data-table-selected',
    'true'
  );
  await expect(bottomRightBodyCell).toHaveAttribute('data-table-selected', 'true');
  expect(await copyActiveTableSelection(page)).toBe(
    'A1\tcontrol\talpha, beta\nA2\ttreated\tline two'
  );
}

export async function expectCompactTableHeaderRows(page: Page) {
  const grid = page.getByTestId('table-grid');
  const lettersBox = await grid.getByTestId('table-column-letters-row').boundingBox();
  const labelsBox = await grid.getByTestId('table-column-labels-row').boundingBox();

  expect(lettersBox).not.toBeNull();
  expect(labelsBox).not.toBeNull();
  expect(lettersBox?.height ?? 0).toBeLessThanOrEqual(22);
  expect(labelsBox?.height ?? 0).toBeLessThanOrEqual(22);
}

export async function expectToolbarActionsAlignedToTitleRow(page: Page) {
  const titleBox = await page.getByTestId('tabular-file-title-row').boundingBox();
  const actionsBox = await page.getByTestId('tabular-file-actions').boundingBox();

  expect(titleBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  const titleCenter = (titleBox?.y ?? 0) + (titleBox?.height ?? 0) / 2;
  const actionsCenter = (actionsBox?.y ?? 0) + (actionsBox?.height ?? 0) / 2;
  expect(Math.abs(actionsCenter - titleCenter)).toBeLessThanOrEqual(3);
}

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
  for (const [index, letter] of ['A', 'B', 'C'].entries()) {
    await expect(grid.getByTestId(`table-column-label-cell-${index}`)).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(grid.getByTestId(`table-column-header-${letter}`)).not.toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(grid.getByTestId(`table-column-label-selection-${index}`)).toHaveCount(0);
  }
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

  for (const [start, end] of [
    [firstBodyCell, thirdLabel],
    [firstLabel, thirdBodyCell],
  ]) {
    await firstBodyCell.click();
    await dragFromCenterToCenter(page, start, end);
    await expectPromotedLabelsSelectedWithoutLetters(page);
    for (let column = 0; column < 3; column++) {
      await expect(grid.locator(`[data-cell-position="0,${column}"]`)).toHaveAttribute(
        'data-table-selected',
        'true'
      );
    }
    expect(await copyActiveTableSelection(page)).toBe(
      'sample\tcondition\tnotes\nA1\tcontrol\talpha, beta'
    );
  }
}

export async function expectAllDataRowsBodyDragDoesNotSelectColumnLetters(page: Page) {
  const grid = page.getByTestId('table-grid');
  const bottomRightBodyCell = grid.locator('[data-cell-position="1,2"]');
  const topLeftBodyCell = grid.locator('[data-cell-position="0,0"]');

  await dragFromCenterToCenter(page, bottomRightBodyCell, topLeftBodyCell);

  for (const letter of ['A', 'B', 'C']) {
    await expect(grid.getByTestId(`table-column-header-${letter}`)).not.toHaveAttribute(
      'aria-selected',
      'true'
    );
  }
  for (const row of [0, 1]) {
    for (const column of [0, 1, 2]) {
      await expect(grid.locator(`[data-cell-position="${row},${column}"]`)).toHaveAttribute(
        'data-table-selected',
        'true'
      );
    }
  }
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

export const editableCsv =
  'sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n';

export async function editAndSaveCsv(
  page: Page,
  readCsv: () => string | null | Promise<string | null>,
  editCell: 'keyboard' | 'double-click'
) {
  await expect(page.locator('[role="tab"][data-tab-type="table"]')).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByTestId('tabular-file-viewer')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('tabular-file-toolbar')).toHaveClass(/(^| )bg-bg( |$)/);
  await expect(page.getByTestId('tabular-file-toolbar')).not.toHaveClass(/(^| )bg-bg-subtle( |$)/);
  await expectToolbarActionsAlignedToTitleRow(page);
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible();
  const lettersRow = grid.getByTestId('table-column-letters-row');
  const labelsRow = grid.getByTestId('table-column-labels-row');
  const body = grid.locator('tbody');
  const firstRowHeadersToggle = page.getByRole('switch', { name: /first row/i });
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'true');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(lettersRow.getByText(/^B$/)).toBeVisible();
  await expect(labelsRow.getByText('sample')).toBeVisible();
  await expect(labelsRow.getByText('condition')).toBeVisible();
  await expectCompactTableHeaderRows(page);
  await expect(lettersRow.getByText('sample')).toHaveCount(0);
  await expect(body.getByText('sample')).toHaveCount(0);
  await expectLabelHeadersSelectableWithoutLetters(page);
  await expectAllDataRowsBodyDragDoesNotSelectColumnLetters(page);
  await grid.getByTestId('table-column-label-0').dblclick();
  const labelEditor = grid.getByTestId('table-column-label-input-0');
  await expect(labelEditor).toBeVisible();
  await labelEditor.fill('sample_id');
  await labelEditor.press('Enter');
  await expect(grid.getByTestId('table-column-labels-row').getByText('sample_id')).toBeVisible();
  await expect(
    page.getByTestId('tabular-file-title-row').getByText('unsaved', { exact: true })
  ).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toBeVisible();
  await page.getByRole('button', { name: /^Save$/ }).click();
  await expect(
    page.getByTestId('tabular-file-title-row').getByText('saved', { exact: true })
  ).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  await expect.poll(readCsv).toContain('sample_id,condition,notes');
  await expect(grid.getByText('alpha, beta')).toBeVisible();
  await expect(page.getByText('editable values')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Save$/ })).toBeDisabled();
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);

  const searchInput = await openTableFind(page);
  await searchInput.fill('treated');
  await expect(grid.getByText('treated')).toBeVisible();
  await expect(grid.getByText('control')).toHaveCount(0);
  await expect(page.getByTestId('table-search-count')).toContainText('1/2');
  await searchInput.fill('');
  await page.getByRole('button', { name: 'Close find' }).click();
  await expect(page.getByTestId('table-search-popover')).toHaveCount(0);

  await firstRowHeadersToggle.click();
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'false');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row')).toHaveCount(0);
  await expect(body.getByText('sample_id')).toBeVisible();
  await expect(page.getByText(/3 rows/)).toBeVisible();
  await expect(
    page.getByTestId('tabular-file-title-row').getByText('unsaved', { exact: true })
  ).toHaveCount(0);

  await firstRowHeadersToggle.click();
  await expect(firstRowHeadersToggle).toHaveAttribute('aria-checked', 'true');
  await expect(lettersRow.getByText(/^A$/)).toBeVisible();
  await expect(grid.getByTestId('table-column-labels-row').getByText('sample_id')).toBeVisible();
  await expect(body.getByText('sample_id')).toHaveCount(0);
  await expect(page.getByText(/2 data rows/)).toBeVisible();

  const conditionCell = grid.locator('[data-cell-position="0,1"]');
  await expect(conditionCell).toContainText('control');
  if (editCell === 'keyboard') {
    await conditionCell.click();
    await expect(page.locator('.table-focus-sink')).toBeFocused();
    await page.keyboard.press('Enter');
  } else {
    await conditionCell.dblclick();
  }
  const editor = page.locator(
    '[data-testid="tabular-file-grid"] input[type="text"]:not(.table-focus-sink)'
  );
  await expect(editor).toBeVisible();
  await editor.fill('edited');
  await editor.press('Enter');
  await expect(
    page.getByTestId('tabular-file-title-row').getByText('unsaved', { exact: true })
  ).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toBeVisible();
  await page.getByRole('button', { name: /^Save$/ }).click();
  await expect(
    page.getByTestId('tabular-file-title-row').getByText('saved', { exact: true })
  ).toBeVisible();
  await expect(page.locator('[data-tab-dirty="true"]')).toHaveCount(0);
  await expect.poll(readCsv).toContain('sample_id,condition,notes\nA1,edited,"alpha, beta"');
}

import { expect, ensureWorkspaceSelected, test } from './base-fixtures';
import { sweepSpreadsheetHover } from '../helpers/spreadsheet-hover';

const WORKSPACE = '/mock/test/workspace';

async function openSpreadsheet(page: Parameters<typeof sweepSpreadsheetHover>[0]) {
  await ensureWorkspaceSelected(page);
  await page.evaluate(
    ({ path, content }) => {
      window.__mockUtils?.setMockFileContent(path, content);
      window.__canvasStore?.setState({
        panels: {
          main: {
            id: 'main',
            tabs: [
              {
                id: 'e2e-2997-spreadsheet',
                type: 'table',
                entityId: path,
                label: 'hover-samples.csv',
                loadStatus: 'loaded',
              },
            ],
            activeTabId: 'e2e-2997-spreadsheet',
          },
        },
        layout: { type: 'panel', panelId: 'main' },
        focusedPanelId: 'main',
        oversizeScanComplete: true,
      });
    },
    {
      path: `${WORKSPACE}/hover-samples.csv`,
      content: 'sample,condition,notes\nA1,control,alpha\nA2,treated,beta\n',
    }
  );
}

test('@evidence rapid spreadsheet hover has one immediate paint owner', async ({ desktopPage }) => {
  const runtimeErrors: string[] = [];
  desktopPage.on('pageerror', (error) => runtimeErrors.push(`pageerror: ${error.message}`));
  desktopPage.on('console', (message) => {
    if (message.type() === 'error') runtimeErrors.push(`console: ${message.text()}`);
  });

  await openSpreadsheet(desktopPage);
  const grid = desktopPage.getByTestId('table-grid');
  await expect(grid).toBeVisible();

  const snapshot = await sweepSpreadsheetHover(desktopPage, grid);

  expect(snapshot.changedCells).toEqual([snapshot.finalPosition]);
  expect(snapshot.changedRows).toEqual([]);
  expect(snapshot.hoveredCells).toEqual([snapshot.finalPosition]);
  expect(snapshot.finalTransitionProperty).toBe('none');
  expect(snapshot.transitionedCells).toEqual([]);
  expect(snapshot.animatedCells).toEqual([]);
  expect(runtimeErrors).toEqual([]);

  const finalCell = grid.locator(`[data-cell-position="${snapshot.finalPosition}"]`);
  await finalCell.click();
  await expect(finalCell).toHaveAttribute('data-table-selected', 'true');
});

import { expectSingleSpreadsheetHover } from '../helpers/spreadsheet-hover';
import { test, expect } from './base-fixtures';
import { openBrowserTableFixture } from './helpers/browser-table-file';

test('@evidence rapid spreadsheet hover has one immediate paint owner', async ({ desktopPage }) => {
  const runtimeErrors: string[] = [];
  desktopPage.on('pageerror', (error) => runtimeErrors.push(`pageerror: ${error.message}`));
  desktopPage.on('console', (message) => {
    if (message.type() === 'error') runtimeErrors.push(`console: ${message.text()}`);
  });

  await openBrowserTableFixture(
    desktopPage,
    'hover-samples.csv',
    'sample,condition,notes\nA1,control,alpha\nA2,treated,beta\n'
  );
  await expectSingleSpreadsheetHover(desktopPage);
  expect(runtimeErrors).toEqual([]);
});

// @electron-lane linux
import { resolve } from 'node:path';
import { expect, test } from './electron-fixtures';

test('explicit file-open reveals a hidden product window', async ({ electronApp, page }) => {
  const fixture = resolve('test-fixtures/sequences/circular/pUC19.gb');
  const hidden = await electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.hide();
    return !window.isVisible();
  });
  expect(hidden).toBe(true);
  await electronApp.evaluate(({ app }, file) => {
    app.emit('open-file', { preventDefault() {} }, file);
  }, fixture);
  await expect
    .poll(() =>
      electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())
    )
    .toBe(true);
  await expect(page.getByTestId('files-button')).toBeVisible();
});

test('background MCP reconnections never request native window activation', async ({
  electronApp,
  page,
}) => {
  const result = await electronApp.evaluate(({ app, BrowserWindow }) => {
    const window =
      BrowserWindow.getAllWindows().find((candidate) => candidate.isVisible()) ??
      BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('Main window unavailable');
    const calls: string[] = [];
    const focus = window.focus;
    const restore = window.restore;
    window.focus = () => {
      calls.push('focus');
    };
    window.restore = () => {
      calls.push('restore');
    };
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        app.emit('second-instance', {}, ['dnaforge', '--launched-by=mcp'], process.cwd());
      }
      return calls;
    } finally {
      window.focus = focus;
      window.restore = restore;
    }
  });
  expect(result).toEqual([]);
  await expect(page.getByTestId('files-button')).toBeVisible();
});

test('Registry opens local records without the unavailable scope switcher', async ({ page }) => {
  await page.getByTestId('lims-button').click();
  await expect(page.getByTestId('lims-panel')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Registry scope', exact: true })).toHaveCount(0);
  await expect(
    page.getByText('This project is not available to your account right now.', { exact: true })
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
});

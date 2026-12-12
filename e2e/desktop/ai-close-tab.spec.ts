import type { AppDevTestWindow } from '../../apps/desktop/src/test/app-dev-bridge';
import { test, expect } from './helpers/canvas-tool-fixtures';

test.describe('AI Canvas Tools - close_tab', () => {
  test('AI can close active tab', async ({ openDocument, canvasTurn, canvas }) => {
    await openDocument('to-close');
    expect(await canvasTurn('close_tab', 'Close this tab')).toMatchObject({ closed: true });
    await expect(canvas.allTabs).toHaveCount(0);
  });

  test('close_tab returns closed: false when no tabs exist', async ({ canvasTurn, canvas }) => {
    expect(await canvasTurn('close_tab', 'Close the current tab')).toMatchObject({
      closed: false,
      message: 'No tab open to close',
    });
    await expect(canvas.allTabs).toHaveCount(0);
  });

  test('close_tab returns closed: false when no panel focused', async ({
    desktopPage,
    openDocument,
    canvasTurn,
    canvas,
  }) => {
    await openDocument('test');
    const output = await canvasTurn('close_tab', 'Close this tab', {}, async () => {
      await desktopPage.evaluate(() => {
        (window as unknown as AppDevTestWindow).__canvasStore!.setState({ focusedPanelId: null });
      });
    });
    expect(output).toMatchObject({ closed: false, message: 'No panel focused' });
    await expect(canvas.getTabByLabel('test')).toBeVisible();
  });

  test('close_tab only closes active tab when multiple tabs exist', async ({
    openDocument,
    canvasTurn,
    canvas,
  }) => {
    for (const name of ['file1', 'file2', 'file3']) await openDocument(name);
    await expect(canvas.allTabs).toHaveCount(3);
    expect(await canvasTurn('close_tab', 'Close the current tab')).toMatchObject({ closed: true });
    await expect(canvas.allTabs).toHaveCount(2);
    await expect(canvas.getTabByLabel('file1')).toBeVisible();
    await expect(canvas.getTabByLabel('file2')).toBeVisible();
    await expect(canvas.getTabByLabel('file3')).toHaveCount(0);
  });

  test('AI can close all tabs sequentially', async ({ openDocument, canvasTurn, canvas }) => {
    await openDocument('a');
    await openDocument('b');
    await expect(canvas.allTabs).toHaveCount(2);
    for (const remaining of [1, 0]) {
      expect(await canvasTurn('close_tab', 'Close the current tab')).toMatchObject({
        closed: true,
      });
      await expect(canvas.allTabs).toHaveCount(remaining);
    }
  });

  test('closing tab in split panel updates panel count correctly', async ({
    desktopPage,
    openDocument,
    canvasTurn,
    canvas,
  }) => {
    await openDocument('left');
    await openDocument('right');
    await canvas.getTabByLabel('right').click({ button: 'right' });
    await desktopPage.getByText('Split Right', { exact: true }).click();
    await expect(canvas.allTabs).toHaveCount(2);
    const separatePanes = await canvas.getPanelCount();
    expect(
      await canvasTurn('close_tab', 'Close the right tab', {}, () =>
        canvas.getTabByLabel('right').click()
      )
    ).toMatchObject({ closed: true });
    await expect(canvas.allTabs).toHaveCount(1);
    await expect(canvas.getTabByLabel('left')).toBeVisible();
    await expect(canvas.panels).toHaveCount(separatePanes - 1);
  });
});

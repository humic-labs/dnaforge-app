// @electron-lane linux
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

test('document Find cannot activate behind Settings, Home or Reference Genomes', async ({
  page,
  workspace,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const before = await page.evaluate(() => window.__test.getCanvasStore());
  for (const target of ['settings-button', 'home-button', 'reference-picker-open']) {
    await page.getByTestId(target).click();
    await expect(page.getByTestId('explorer-workspace-surface')).toHaveAttribute('inert');
    await info.attach(`${target}-before-find`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expect(page.getByTestId('findbar-shell')).toBeHidden();
    const after = await page.evaluate(() => window.__test.getCanvasStore());
    expect(after.focusedPanelId).toEqual(before.focusedPanelId);
    expect(
      Object.values(after.panels).flatMap((panel) => panel.tabs.map((tab) => tab.entityId))
    ).toEqual(
      Object.values(before.panels).flatMap((panel) => panel.tabs.map((tab) => tab.entityId))
    );
    await info.attach(`${target}-after-return`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  }
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  await expect(page.getByTestId('findbar-shell')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search pattern' })).toBeFocused();
  expect(errors).toEqual([]);
});

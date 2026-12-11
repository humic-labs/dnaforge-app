// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';
import { jsonAttachment } from '../helpers/test-attachments';

test('Electron app launches and shows window', async ({ page, electronApp }, testInfo) => {
  await page.waitForSelector('body', { timeout: 10000 });

  if (
    process.platform === 'darwin' &&
    (!process.env.CI || process.env.DNAFORGE_BACKGROUND_WINDOW === '1') &&
    process.env.WAYPOINT_E2E_FOREGROUND !== '1'
  ) {
    const readBackgroundState = () =>
      electronApp.evaluate(({ app, BrowserWindow }) => ({
        dockVisible: app.dock?.isVisible(),
        focused: BrowserWindow.getFocusedWindow() !== null,
        visibleWindows: BrowserWindow.getAllWindows()
          .filter((window) => window.isVisible())
          .map((window) => ({ focusable: window.isFocusable(), opacity: window.getOpacity() })),
        titles: BrowserWindow.getAllWindows().map((window) => window.getTitle()),
      }));
    await expect
      .poll(async () => (await readBackgroundState()).visibleWindows)
      .toContainEqual({
        focusable: true,
        opacity: 1,
      });
    const backgroundState = await readBackgroundState();
    expect(backgroundState.dockVisible).toBe(true);
    expect(backgroundState.focused).toBe(false);
    expect(backgroundState.titles.length).toBeGreaterThan(0);
    for (const title of backgroundState.titles) expect(title).toMatch(/^DNAForge · :/);
    expect(backgroundState.visibleWindows).toContainEqual({ focusable: true, opacity: 1 });
    await testInfo.attach('macos-background-window-state', jsonAttachment(backgroundState));
  }
});

test('test workspace files appear in file tree', async ({ page, workspace }) => {
  const fileName = basename(workspace.gbFile);

  const fileItem = fileTreeItemByName(page, fileName);

  await expect(fileItem).toBeVisible({ timeout: 15000 });
});

test('single-click selects a .gb file without opening it; double-click opens it', async ({
  page,
  workspace,
}) => {
  const fileName = basename(workspace.gbFile);
  const fileItem = fileTreeItemByName(page, fileName);

  await expect(page.locator('[data-testid="sequence-loaded"]')).toHaveCount(0);

  await fileItem.click();

  await expect(fileItem).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-testid="sequence-loaded"]')).toHaveCount(0);

  await fileItem.dblclick();

  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });
});

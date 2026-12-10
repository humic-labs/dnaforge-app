// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { updateIPC } from './helpers/update-ipc';
import { interceptDialog, restoreDialog, getDialogCallCount } from './helpers/dialog-intercept';

test('Restart approval cannot install a replacement download', async ({ electronApp, page }) => {
  try {
    await interceptDialog(electronApp, 1);
    await electronApp.evaluate(({ dialog, BrowserWindow }) => {
      const confirm = dialog.showMessageBox;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const response = await Reflect.apply(confirm, dialog, args);
        const bridge = (
          globalThis as typeof globalThis & {
            __waypointTest: { setUpdateDownloaded(value: boolean, version: string): void };
          }
        ).__waypointTest;
        bridge.setUpdateDownloaded(true, '2.2.0');
        BrowserWindow.getAllWindows()[0]?.webContents.send('update:downloaded', {
          version: '2.2.0',
        });
        return response;
      }) as typeof dialog.showMessageBox;
    });
    await page.evaluate(() => {
      window.electronAPI.app.reportDirtyState({ hasDirtyWork: true, details: '1 test page' });
    });
    await expect
      .poll(() =>
        electronApp.evaluate(() => {
          const { __waypointTest } = globalThis as typeof globalThis & {
            __waypointTest: { getDirtyState(): { hasDirtyWork: boolean; details: string } };
          };
          return __waypointTest.getDirtyState();
        })
      )
      .toMatchObject({ hasDirtyWork: true, details: '1 test page' });

    await updateIPC.sendDownloaded(electronApp, '2.1.0');
    const first = page.getByTestId('toast-info').filter({ hasText: /Update v2\.1\.0 ready/ });
    await first.getByRole('button', { name: 'Restart now' }).click();

    await expect(first).toBeHidden();
    const replacement = page.getByTestId('toast-info').filter({ hasText: /Update v2\.2\.0 ready/ });
    await expect(replacement.getByRole('button', { name: 'Restart now' })).toBeVisible();
    expect(await getDialogCallCount(electronApp)).toBe(1);
    expect(electronApp.process().exitCode).toBeNull();
  } finally {
    await restoreDialog(electronApp);
  }
});

// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { userMessage } from '../../packages/core/user-messages/src/index';

const faults = [
  {
    name: 'an unavailable internal capability',
    message: 'platform.trackViews.list is not available in the hosted browser runtime.',
  },
  {
    name: 'missing developer configuration',
    message:
      "UCSC tracks: VITE_API_URL is not set. Configure the renderer with the sidecar URL before issuing sidecar requests (tests: use vi.stubEnv('VITE_API_URL', ...)).",
  },
];

for (const fault of faults) {
  test(`the reference tool shows approved text for ${fault.name}`, async ({
    page,
    electronApp,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await testInfo.attach('before-opening-references', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await electronApp.evaluate(({ ipcMain }, message) => {
      ipcMain.removeHandler('trackViews:list');
      ipcMain.handle('trackViews:list', () => {
        throw new Error(message);
      });
    }, fault.message);
    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    await expect(library).toContainText(userMessage('tracks.loadFailed'));
    await expect(page.locator('body')).not.toContainText(
      /platform\.trackViews|VITE_API_URL|vi\.stubEnv|hosted browser runtime|Error invoking remote method/u
    );
    await testInfo.attach('approved-reference-error', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const visibleText = await page.locator('body').innerText();
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    expect(pageErrors).toEqual([]);
    await testInfo.attach('native-message-boundary', {
      body: JSON.stringify({
        boundary: 'native track-view IPC → reference tool',
        fault: fault.message,
        expected: userMessage('tracks.loadFailed'),
        visibleText,
        pageErrors,
      }),
      contentType: 'application/json',
    });
  });
}

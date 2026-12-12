// @electron-lane linux
import type { ElectronApplication } from '@playwright/test';
import { expect, test } from './electron-fixtures';

const TOKEN = 't'.repeat(24);
const SHARE_LINKS = [
  `dnaforge://import-share?shortId=shortid01&token=${TOKEN}`,
  'dnaforge://open-shared-project?workspaceId=0f8fad5b-d9cb-469f-a165-70867728950e',
  'dnaforge://open-organizations',
];

type DialogRecorder = typeof globalThis & { __shareLinkDialogs?: string[] };

async function recordMessageBoxes(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const g = globalThis as DialogRecorder;
    g.__shareLinkDialogs = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.MessageBoxOptions;
      g.__shareLinkDialogs?.push(options.message);
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
}

test('signed-out share links reach their sign-in prompts through the main-process protocol routes', async ({
  electronApp,
  page,
}) => {
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ pageLoaded: true, shellReady: true });
  await recordMessageBoxes(electronApp);

  for (const link of SHARE_LINKS) {
    await electronApp.evaluate(({ app }, url) => {
      app.emit('open-url', { preventDefault() {} }, url);
    }, link);
  }

  await expect
    .poll(() => electronApp.evaluate(() => (globalThis as DialogRecorder).__shareLinkDialogs))
    .toEqual([
      'Sign in to import this Deep Share',
      'Sign in to open this shared project',
      'Sign in to open your organizations',
    ]);
});

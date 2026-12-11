// @electron-lane linux
import type { ElectronApplication } from '@playwright/test';
import { test, expect } from './electron-fixtures';

function windowTitle(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.getTitle()
  );
}

async function killRenderer(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const g = globalThis as unknown as { __rendererGone?: boolean };
    g.__rendererGone = false;
    contents.once('render-process-gone', () => {
      g.__rendererGone = true;
    });
    process.kill(contents.getOSProcessId(), 'SIGKILL');
  });
  await expect
    .poll(() =>
      app.evaluate(() => (globalThis as unknown as { __rendererGone?: boolean }).__rendererGone)
    )
    .toBe(true);
}

async function shellReady(app: ElectronApplication): Promise<void> {
  await expect
    .poll(
      () =>
        app
          .evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
              'window.electronAPI.startup.getState()'
            )
          )
          .catch(() => ({ shellReady: false })),
      { timeout: 60_000 }
    )
    .toMatchObject({ shellReady: true });
}

test('three renderer crashes within five minutes latch the safe-mode screen', async ({
  electronApp,
}) => {
  test.setTimeout(180_000);
  await shellReady(electronApp);
  for (let crash = 1; crash <= 2; crash++) {
    await killRenderer(electronApp);
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.reload()
    );
    await shellReady(electronApp);
    expect(await windowTitle(electronApp)).not.toBe('DNAForge Safe Mode');
  }

  await killRenderer(electronApp);
  await expect.poll(() => windowTitle(electronApp), { timeout: 30_000 }).toBe('DNAForge Safe Mode');
  const screen = await electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
      '({ heading: document.querySelector("h1")?.textContent, body: document.body.innerText })'
    )
  );
  expect(screen.heading).toBe('DNAForge is in safe mode');
  expect(screen.body).toContain('The compute sidecar is stopped.');
});

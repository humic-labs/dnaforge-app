// @electron-lane manual: paced crash and blank-window recovery journey with held native dialogs
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const HOLD_MS = 3000;

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'e2e3326-journey' });
    await use(workspace);
    workspace.cleanup();
  },
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function run<T>(app: ElectronApplication, source: string): Promise<T> {
  return app.evaluate(
    ({ BrowserWindow }, script) =>
      Promise.race([
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(script),
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Renderer did not answer')), 5000)
        ),
      ]),
    source
  ) as Promise<T>;
}

async function clickButton(app: ElectronApplication, label: string): Promise<void> {
  const rect = await run<{ x: number; y: number } | null>(
    app,
    `(() => {
      const b = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`
  );
  if (!rect) throw new Error(`Button not found: ${label}`);
  await app.evaluate(({ BrowserWindow }, point) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const zoom = contents.getZoomFactor();
    const x = Math.round(point.x * zoom);
    const y = Math.round(point.y * zoom);
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }, rect);
}

async function presentDialogs(app: ElectronApplication, answers: number[], holdMs: number) {
  await app.evaluate(
    ({ dialog }, { queue, hold }) => {
      const g = globalThis as unknown as Record<string, unknown>;
      g.__proofDialogs = [];
      g.__proofOriginalDialog = dialog.showMessageBox;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args.at(-1) as Electron.MessageBoxOptions;
        (g.__proofDialogs as unknown[]).push({
          title: options.title,
          message: options.message,
          detail: options.detail,
          buttons: options.buttons,
        });
        await new Promise((resolve) => setTimeout(resolve, hold));
        return { response: queue.shift() ?? 0, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      process.env.WAYPOINT_TEST = '0';
    },
    { queue: answers, hold: holdMs }
  );
}

async function shownDialogs(app: ElectronApplication) {
  return app.evaluate(
    () =>
      (globalThis as unknown as { __proofDialogs: Array<Record<string, unknown>> }).__proofDialogs
  );
}

async function workspaceFault(app: ElectronApplication, on: boolean) {
  await app.evaluate(({ ipcMain }, enable) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const g = globalThis as unknown as { __proofSelect?: Handler };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    if (enable) {
      const original = handlers.get('db:select')!;
      g.__proofSelect = original;
      ipcMain.removeHandler('db:select');
      ipcMain.handle('db:select', async (event, query, params) => {
        if (Array.isArray(params) && params.includes('current_workspace_path')) {
          throw new Error(
            "SqliteError: SQLITE_CORRUPT: database disk image is malformed (/home/someone/.config/DNAForge/waypoint.db, stmt 'SELECT value FROM settings WHERE key = ?')"
          );
        }
        return original(event, query, params);
      });
    } else if (g.__proofSelect) {
      ipcMain.removeHandler('db:select');
      ipcMain.handle('db:select', g.__proofSelect);
    }
  }, on);
}

const seq = (app: ElectronApplication, id: string) =>
  run<string | undefined>(
    app,
    `window.__test.getSequenceStore().sequences[${JSON.stringify(id)}]?.sequence`
  );

test('recovery journey', async ({ electronApp, page, workspace }) => {
  test.setTimeout(300_000);
  const app = electronApp;
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ shellReady: true });
  await workspaceFault(app, true);
  await page.reload();
  const surface = page.getByTestId('startup-surface');
  await expect(surface.getByRole('heading')).toHaveText("Couldn't open your project");
  await expect(surface).toContainText(
    'Something went wrong while loading it. Reload to try again.'
  );
  await expect(surface.getByText('SQLITE_CORRUPT', { exact: false })).toBeHidden();
  await pause(HOLD_MS);
  await surface.getByText('Show details').click();
  await expect(surface.getByText('SQLITE_CORRUPT', { exact: false })).toBeVisible();
  await expect(surface.getByTestId('startup-error-summary')).toHaveText(
    'SqliteError · SQLITE_CORRUPT'
  );
  await expect(surface.getByTestId('startup-error-reference')).toHaveText(/^E-[2-9A-Z]{8}$/u);
  expect(await surface.textContent()).not.toMatch(
    /SELECT|someone|waypoint\.db|Error invoking remote method|malformed/u
  );
  await pause(HOLD_MS);
  await workspaceFault(app, false);
  await surface.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()), { timeout: 60_000 })
    .toMatchObject({ shellReady: true });

  await fileTreeItemByName(page, workspace.gbFile.split(/[\\/]/).at(-1)!).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = (await page.evaluate(
    (path) => window.__test!.resolveSequenceDocumentIdForSource(path),
    workspace.gbFile
  ))!;
  await page.waitForFunction(
    (id) => Boolean(window.__test!.getSequenceStore().drafts[id]),
    documentId
  );
  const original = (await seq(app, documentId))!;
  const diskBefore = readFileSync(workspace.gbFile, 'utf8');
  await page.getByTestId('sequence-edit-button').click();
  const canvas = page.getByTestId('sequence-viewer-container').locator('canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, documentId);
  await page.keyboard.type('GATTACA', { delay: 150 });
  const edited = 'GATTACA' + original;
  await expect.poll(() => seq(app, documentId)).toBe(edited);
  await pause(1500);

  await presentDialogs(app, [0, 0, 2], HOLD_MS);
  await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === 'Reload') return item;
        const inner = item.submenu ? find(item.submenu.items) : undefined;
        if (inner) return inner;
      }
      return undefined;
    };
    find(Menu.getApplicationMenu()!.items)!.click();
  });
  await expect.poll(async () => (await shownDialogs(app)).length).toBe(1);
  await pause(HOLD_MS + 500);
  expect((await shownDialogs(app))[0]).toMatchObject({
    buttons: ['Cancel', 'Reload Without Saving', 'Save and Reload'],
  });
  expect(await seq(app, documentId)).toBe(edited);

  const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  const workingCopy = join(
    userData,
    'sequence-working-copies',
    `${createHash('sha256').update(documentId).digest('hex')}.json`
  );
  await expect
    .poll(
      () => {
        try {
          return JSON.parse(readFileSync(workingCopy, 'utf8')) as unknown;
        } catch {
          return undefined;
        }
      },
      { timeout: 10_000 }
    )
    .toMatchObject({ documentId, dirty: true, copy: { sequence: { sequence: edited } } });
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    process.kill(contents.getOSProcessId(), 'SIGKILL');
  });
  await expect.poll(async () => (await shownDialogs(app)).length, { timeout: 15_000 }).toBe(2);
  expect((await shownDialogs(app))[1]).toMatchObject({
    message: 'The DNAForge window stopped working.',
    detail: 'Reload the window to continue. Open sequences reopen with their unsaved edits.',
    buttons: ['Reload Window', 'Quit DNAForge'],
  });
  await expect
    .poll(
      () =>
        run<boolean>(
          app,
          `!!document.querySelector('[data-testid="sequence-viewer-container"]')`
        ).catch(() => false),
      {
        timeout: 60_000,
      }
    )
    .toBe(true);
  await pause(HOLD_MS);
  await expect.poll(() => seq(app, documentId)).toBe(edited);
  expect(
    await run<boolean>(
      app,
      `document.body.textContent.includes('has unsaved changes from a window that closed unexpectedly')`
    )
  ).toBe(false);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(diskBefore);
  await pause(HOLD_MS);

  await run(app, `document.getElementById('root').replaceChildren(); true`);
  await expect
    .poll(() =>
      run<boolean>(app, `!!document.querySelector('[data-testid="blank-window-fallback"]')`)
    )
    .toBe(true);
  await pause(HOLD_MS);
  await clickButton(app, 'Save and Reload');
  await expect
    .poll(() => parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence.toUpperCase(), {
      timeout: 60_000,
    })
    .toBe(edited.toUpperCase());
  await expect
    .poll(
      () =>
        run<boolean>(app, `!!document.querySelector('[data-testid="sequence-viewer-container"]')`),
      {
        timeout: 60_000,
      }
    )
    .toBe(true);
  await pause(HOLD_MS);

  await run(
    app,
    `(() => { const s = window.__test.getSequenceStore(); s.dispatchEdit(${JSON.stringify(documentId)}, { type: 'SET_CURSOR', position: 0 }); s.dispatchEdit(${JSON.stringify(documentId)}, { type: 'INSERT', text: 'CC' }); return true; })()`
  );
  const second = 'CC' + edited;
  await expect.poll(() => seq(app, documentId)).toBe(second);
  await pause(1500);
  const closed = app.waitForEvent('close', { timeout: 90_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  let dialogs: Array<Record<string, unknown>> = [];
  await expect.poll(async () => (dialogs = await shownDialogs(app)).length).toBe(3);
  expect(dialogs[2]).toMatchObject({
    buttons: ['Cancel', 'Close Without Saving', 'Save and Close'],
  });
  await closed;
  expect(parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence.toUpperCase()).toBe(
    second.toUpperCase()
  );
});

// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  test as base,
  expect,
  fileTreeItemByName,
  finishElectronBrowserTrace,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { interceptDialog, restoreDialog } from './helpers/dialog-intercept';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'blank-window-recovery' });
    await use(workspace);
    workspace.cleanup();
  },
});

async function dirty(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(() => {
    const bridge = (
      globalThis as unknown as {
        __waypointTest?: { getDirtyState(): { hasDirtyWork: boolean } };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('Main-process test bridge is missing');
    return bridge.getDirtyState().hasDirtyWork;
  });
}

async function openAndEdit(page: Page, workspace: TestWorkspace) {
  await fileTreeItemByName(page, workspace.gbFile.split(/[\\/]/).at(-1)!).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  await page.waitForFunction(
    (id) => Boolean(window.__test!.getSequenceStore().drafts[id]),
    documentId
  );
  const before = await page.evaluate(
    (id) => window.__test!.getSequenceStore().sequences[id].sequence,
    documentId
  );
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.evaluate((id) => {
    const store = window.__test!.getSequenceStore();
    store.dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
    store.dispatchEdit(id, { type: 'INSERT', text: 'GATTACA' });
  }, documentId);
  const edited = 'GATTACA' + before;
  expect(
    await page.evaluate(
      (id) => window.__test!.getSequenceStore().sequences[id].sequence,
      documentId
    )
  ).toBe(edited);
  return { documentId, edited };
}

test('edits lost with a crashed window are offered back after reload', async ({
  electronApp,
  page,
  workspace,
}) => {
  const original = readFileSync(workspace.gbFile, 'utf8');
  const { documentId, edited } = await openAndEdit(page, workspace);
  await expect.poll(() => dirty(electronApp)).toBe(true);

  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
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

  const crashed = page.waitForEvent('crash');
  await electronApp.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    process.kill(contents.getOSProcessId(), 'SIGKILL');
  });
  await crashed;
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.reload();
  });

  const run = <T>(script: string): Promise<T> =>
    electronApp.evaluate(
      ({ BrowserWindow }, source) =>
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(source),
      script
    ) as Promise<T>;
  await expect
    .poll(
      () =>
        run<boolean>(
          `document.querySelector('[data-testid="sequence-viewer-container"]') !== null`
        ),
      { timeout: 60_000 }
    )
    .toBe(true);
  await expect
    .poll(() =>
      run<string | undefined>(
        `window.__test.getSequenceStore().sequences[${JSON.stringify(documentId)}]?.sequence`
      )
    )
    .toBe(edited);
  await expect.poll(() => dirty(electronApp)).toBe(true);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
});

async function presentCrashPromptThenReload(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__crashPrompts = [];
    g.__crashPromptOriginal = dialog.showMessageBox;
    const original = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.MessageBoxOptions;
      (g.__crashPrompts as unknown[]).push({
        title: options.title,
        message: options.message,
        detail: options.detail,
        buttons: options.buttons,
      });
      if (process.platform === 'linux') {
        const shown = new AbortController();
        const owner = args.length > 1 ? (args[0] as Electron.BrowserWindow) : null;
        const drawn = owner
          ? original(owner, { ...options, signal: shown.signal })
          : original({ ...options, signal: shown.signal });
        await new Promise((resolve) => setTimeout(resolve, 3000));
        shown.abort();
        await drawn.catch(() => undefined);
      }
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    process.env.WAYPOINT_TEST = '0';
  });
}

async function restoreCrashPrompt(app: ElectronApplication): Promise<void> {
  await app
    .evaluate(({ dialog }) => {
      const g = globalThis as unknown as Record<string, unknown>;
      if (g.__crashPromptOriginal)
        dialog.showMessageBox = g.__crashPromptOriginal as typeof dialog.showMessageBox;
      process.env.WAYPOINT_TEST = '1';
    })
    .catch(() => undefined);
}

test('Reload Window in the crash prompt reopens open sequences with their unsaved edits', async ({
  electronApp,
  page,
  workspace,
}) => {
  const original = readFileSync(workspace.gbFile, 'utf8');
  const { documentId, edited } = await openAndEdit(page, workspace);
  await expect.poll(() => dirty(electronApp)).toBe(true);
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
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

  await presentCrashPromptThenReload(electronApp);
  try {
    const crashed = page.waitForEvent('crash');
    await electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.isFocused = () => true;
      process.kill(window.webContents.getOSProcessId(), 'SIGKILL');
    });
    await crashed;
    const prompts = () =>
      electronApp.evaluate(
        () =>
          (globalThis as unknown as { __crashPrompts: Array<Record<string, unknown>> })
            .__crashPrompts
      );
    await expect.poll(async () => (await prompts()).length, { timeout: 15_000 }).toBe(1);
    const [prompt] = await prompts();
    await test.info().attach('crash-prompt', {
      body: JSON.stringify(prompt, null, 2),
      contentType: 'application/json',
    });
    expect(prompt).toEqual({
      title: 'Window Stopped Working',
      message: 'The DNAForge window stopped working.',
      detail: 'Reload the window to continue. Open sequences reopen with their unsaved edits.',
      buttons: ['Reload Window', 'Quit DNAForge'],
    });

    const run = <T>(script: string): Promise<T> =>
      electronApp.evaluate(
        ({ BrowserWindow }, source) =>
          BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(source),
        script
      ) as Promise<T>;
    await expect
      .poll(
        () =>
          run<boolean>(
            `document.querySelector('[data-testid="sequence-viewer-container"]') !== null`
          ).catch(() => false),
        { timeout: 60_000 }
      )
      .toBe(true);
    await expect
      .poll(() =>
        run<string | undefined>(
          `window.__test.getSequenceStore().sequences[${JSON.stringify(documentId)}]?.sequence`
        ).catch(() => undefined)
      )
      .toBe(edited);
    await expect.poll(() => dirty(electronApp)).toBe(true);
    expect(await prompts()).toHaveLength(1);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
  } finally {
    await restoreCrashPrompt(electronApp);
  }
});

test('Save and Close writes unsaved sequence edits before the window closes', async ({
  electronApp,
  page,
  workspace,
}) => {
  const original = readFileSync(workspace.gbFile, 'utf8');
  const { edited } = await openAndEdit(page, workspace);
  await expect.poll(() => dirty(electronApp)).toBe(true);

  await interceptDialog(electronApp, 2);
  try {
    await finishElectronBrowserTrace(electronApp, true);
    const closed = electronApp.waitForEvent('close');
    await electronApp.evaluate(({ BrowserWindow }) => {
      process.env.WAYPOINT_TEST = '0';
      BrowserWindow.getAllWindows()[0].close();
    });
    await closed;
  } finally {
    await restoreDialog(electronApp).catch(() => undefined);
  }
  const saved = readFileSync(workspace.gbFile, 'utf8');
  expect(saved).not.toBe(original);
  expect(parseGenBankFull(saved).sequence.toUpperCase()).toBe(edited.toUpperCase());
});

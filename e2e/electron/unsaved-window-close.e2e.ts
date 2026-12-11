// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  test as base,
  expect,
  fileTreeItemByName,
  finishElectronBrowserTrace,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';
import {
  interceptDialog,
  restoreDialog,
  getDialogCallCount,
  getDialogResponseCount,
} from './helpers/dialog-intercept';

const filename = 'unsaved-close.txt';
const original = 'Saved content before attempting to close.';
const draft = 'E2E-3189: this unsaved edit must survive Cancel.';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'unsaved-window-close' });
    writeFileSync(join(workspace.dir, filename), original);
    workspace.git(`add ${filename}`);
    workspace.git('commit -m "Add close protection fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

async function dirtyState(app: ElectronApplication): Promise<boolean> {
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

async function startClose(
  app: ElectronApplication,
  mode: 'close' | 'quit' | 'repeat'
): Promise<number> {
  return app.evaluate(({ app, BrowserWindow }, mode) => {
    process.env.WAYPOINT_TEST = '0';
    const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed());
    if (!win) throw new Error('Product window is missing');
    const id = win.id;
    if (mode === 'close') win.close();
    else app.quit();
    if (mode === 'repeat') {
      app.quit();
      win.close();
    }
    return id;
  }, mode);
}

for (const mode of ['close', 'quit', 'repeat'] as const) {
  test(`Cancel after ${mode} preserves edits and allows Ctrl+S in the full app`, async ({
    electronApp,
    page,
    workspace,
  }) => {
    const path = join(workspace.dir, filename);
    await fileTreeItemByName(page, filename).dblclick();
    const editor = new TextEditorTab(page);
    await editor.waitForLoad();
    await editor.setContent(draft);
    await editor.expectModified();
    await expect.poll(() => dirtyState(electronApp)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(original);

    await interceptDialog(electronApp, 0, 250);
    try {
      const windowId = await startClose(electronApp, mode);
      await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
      expect(await getDialogCallCount(electronApp)).toBe(1);
      expect(
        await electronApp.evaluate(({ BrowserWindow }, id) => {
          const win = BrowserWindow.fromId(id);
          return { exists: !!win, visible: win?.isVisible(), enabled: win?.isEnabled() };
        }, windowId)
      ).toEqual({ exists: true, visible: true, enabled: true });
      expect(await editor.getContent()).toBe(draft);
      expect(await dirtyState(electronApp)).toBe(true);
      expect(readFileSync(path, 'utf8')).toBe(original);

      const saved = draft + '\nEditing and saving still work after Cancel.';
      await editor.setContent(saved);
      await editor.saveWithKeyboard();
      await expect.poll(() => readFileSync(path, 'utf8')).toBe(saved);
      await expect.poll(() => dirtyState(electronApp)).toBe(false);
      expect(await editor.getContent()).toBe(saved);
    } finally {
      await electronApp.evaluate(() => {
        process.env.WAYPOINT_TEST = '1';
      });
      await restoreDialog(electronApp);
    }
  });
}

test('Close Anyway closes the full app and leaves unsaved bytes off disk', async ({
  electronApp,
  page,
  workspace,
}) => {
  const path = join(workspace.dir, filename);
  await fileTreeItemByName(page, filename).dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad();
  await editor.setContent(draft);
  await expect.poll(() => dirtyState(electronApp)).toBe(true);
  await interceptDialog(electronApp, 1);
  const process = electronApp.process();
  await finishElectronBrowserTrace(electronApp, true);
  const closed = electronApp.waitForEvent('close');
  await startClose(electronApp, 'close');
  await closed;
  expect(process.exitCode).toBe(0);
  expect(process.signalCode).toBeNull();
  expect(page.isClosed()).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe(original);
});

test('Windows native Cancel preserves an edited sequence and its subsequent save', async ({
  electronApp,
  page,
  workspace,
}) => {
  test.skip(process.platform !== 'win32', 'E2E-3189: real Windows native-dialog cancellation');
  await fileTreeItemByName(page, workspace.gbFile.split(/[\\/]/).at(-1)!).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate(
    (path) => window.__test!.resolveSequenceDocumentIdForSource(path),
    workspace.gbFile
  );
  if (!documentId) throw new Error('Opened sequence has no logical document ID');
  await page.waitForFunction(
    (id) => Boolean(window.__test!.getSequenceStore().drafts[id]),
    documentId
  );
  const before = await page.evaluate(
    (id) => window.__test!.getSequenceStore().sequences[id].sequence,
    documentId
  );
  const originalDisk = readFileSync(workspace.gbFile, 'utf8');
  await page.getByTestId('sequence-edit-button').click();
  const canvas = page.getByTestId('sequence-viewer-container').locator('canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, documentId);
  await page.keyboard.type('AA');
  await expect.poll(() => dirtyState(electronApp)).toBe(true);
  const expected = 'AA' + before;
  expect(
    await page.evaluate(
      (id) => window.__test!.getSequenceStore().sequences[id].sequence,
      documentId
    )
  ).toBe(expected);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);

  await electronApp.evaluate(({ dialog }) => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__origShowMessageBox = dialog.showMessageBox;
    g.__dialogCallCount = 0;
    g.__dialogResponseCount = 0;
    const original = dialog.showMessageBox.bind(dialog) as (
      ...args: unknown[]
    ) => Promise<Electron.MessageBoxReturnValue>;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      g.__dialogCallCount = (g.__dialogCallCount as number) + 1;
      const options = args.at(-1) as Electron.MessageBoxOptions;
      const controller = new AbortController();
      options.signal = controller.signal;
      setTimeout(() => controller.abort(), 750);
      const result = await original(...args);
      g.__dialogResponseCount = (g.__dialogResponseCount as number) + 1;
      return result;
    }) as typeof dialog.showMessageBox;
  });
  try {
    const windowId = await startClose(electronApp, 'repeat');
    await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
    expect(await getDialogCallCount(electronApp)).toBe(1);
    expect(
      await electronApp.evaluate(({ BrowserWindow }, id) => {
        const win = BrowserWindow.fromId(id);
        return { visible: win?.isVisible(), enabled: win?.isEnabled() };
      }, windowId)
    ).toEqual({ visible: true, enabled: true });
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    expect(
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence,
        documentId
      )
    ).toBe(expected);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    await page.getByTestId('edit-mode-save-btn').click();
    await expect
      .poll(() => parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence)
      .toBe(expected);
    await expect.poll(() => dirtyState(electronApp)).toBe(false);
  } finally {
    await electronApp.evaluate(() => {
      process.env.WAYPOINT_TEST = '1';
    });
    await restoreDialog(electronApp);
  }
});

test('a clean full-app window closes without requesting discard consent', async ({
  electronApp,
  page,
}) => {
  await fileTreeItemByName(page, filename).dblclick();
  await new TextEditorTab(page).waitForLoad();
  await expect.poll(() => dirtyState(electronApp)).toBe(false);
  await electronApp.evaluate(({ dialog }) => {
    dialog.showMessageBox = (() => new Promise(() => {})) as typeof dialog.showMessageBox;
  });
  const process = electronApp.process();
  await finishElectronBrowserTrace(electronApp, true);
  const closed = electronApp.waitForEvent('close');
  await startClose(electronApp, 'close');
  await closed;
  expect(process.exitCode).toBe(0);
  expect(process.signalCode).toBeNull();
  expect(page.isClosed()).toBe(true);
});

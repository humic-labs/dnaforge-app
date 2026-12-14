// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import type { SequenceDocumentRequest } from '../../apps/desktop/src/shared/sequence-document';
import {
  test as base,
  expect,
  fileTreeItemByName,
  finishElectronBrowserTrace,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';
import { updateIPC } from './helpers/update-ipc';

const original = 'Saved restart fixture.\n';
const edited = 'Changed before restarting.\n';
const filename = 'restart-notes.txt';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'failed-edit-restart' });
    writeFileSync(join(workspace.dir, filename), original);
    workspace.git('add .');
    workspace.git('commit -m "Add restart fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

async function refuseNextSequenceInsertion(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (
      event: Electron.IpcMainInvokeEvent,
      request: SequenceDocumentRequest
    ) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const channel = 'fs:sequenceDocument';
    const handler = handlers.get(channel);
    if (!handler) throw new Error('Native sequence IPC handler is unavailable.');
    handlers.set(channel, (event, request) => {
      if (
        request.operation.kind === 'client-command' &&
        request.operation.command.method === 'dispatchEdit' &&
        request.operation.command.action.type === 'INSERT'
      ) {
        handlers.set(channel, handler);
        throw new Error('E2E-4160 injected native edit refusal');
      }
      return handler(event, request);
    });
  });
}

for (const scenario of [
  'close-discard-after-failure',
  'restart-discard-after-failure',
  'restart-save',
  'restart-save-failure-then-discard',
  'restart-cancel-then-discard',
] as const) {
  test(`${scenario} exits, reopens and preserves the chosen disk contents`, async ({
    electronApp,
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(120_000);
    const failing = scenario !== 'restart-save';
    const restarting = scenario !== 'close-discard-after-failure';
    const cancelFirst = scenario === 'restart-cancel-then-discard';
    const saveFailure = scenario === 'restart-save-failure-then-discard';
    const responses = cancelFirst ? [0, 1] : saveFailure ? [2, 1] : [failing ? 1 : 2];
    const evidencePath = test.info().outputPath('lifecycle.jsonl');
    const sequenceBefore = readFileSync(workspace.gbFile, 'utf8');
    const path = join(workspace.dir, filename);
    await fileTreeItemByName(page, filename).dblclick();
    const editor = new TextEditorTab(page);
    await editor.waitForLoad();
    await editor.setContent(edited);
    await editor.expectModified();
    expect(readFileSync(path, 'utf8')).toBe(original);

    if (failing) {
      await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await page.getByTestId('sequence-edit-button').click();
      await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const store = window.__test!.getSequenceStore();
            const ids = Object.keys(store.sequences);
            return ids.length > 0 && ids.every((id) => !store.isLoading(id));
          })
        )
        .toBe(true);
      await refuseNextSequenceInsertion(electronApp);
      await page.keyboard.type('A');
      await expect(page.getByTestId('toast-error')).toBeVisible();
    }

    await electronApp.evaluate(
      ({ app, dialog }, { evidencePath, responses, restarting }) => {
        const fs = process.getBuiltinModule('node:fs');
        const record = (event: object) =>
          fs.appendFileSync(evidencePath, JSON.stringify(event) + '\n');
        process.env.WAYPOINT_TEST = '0';
        let dialogs = 0;
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const options = args.at(-1) as Electron.MessageBoxOptions;
          record({ kind: 'dialog', message: options.message, buttons: options.buttons });
          const response = responses[dialogs++];
          if (response === undefined)
            throw new Error('An unexpected blocking dialog prevented the chosen exit.');
          return { response, checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
        if (restarting) {
          const bridge = (
            globalThis as unknown as {
              __waypointTest: { stubQuitAndInstall(onInstall: () => void): void };
            }
          ).__waypointTest;
          bridge.stubQuitAndInstall(() => {
            record({ kind: 'installer-handoff' });
            app.quit();
          });
        }
      },
      { evidencePath, responses, restarting }
    );

    await test
      .info()
      .attach('before-exit', { body: await page.screenshot(), contentType: 'image/png' });
    const child = electronApp.process();
    if (restarting) {
      await updateIPC.sendDownloaded(electronApp, '99.0.0');
      const restart = page
        .getByTestId('toast-info')
        .filter({ hasText: /Update.*ready/i })
        .getByRole('button', { name: 'Restart now' });
      if (cancelFirst) {
        await restart.click();
        await expect(restart).toBeVisible();
        expect(child.exitCode).toBeNull();
        expect(readFileSync(path, 'utf8')).toBe(original);
        await fileTreeItemByName(page, filename).dblclick();
        await editor.waitForLoad();
        expect(await editor.getContent()).toBe(edited);
        await editor.expectModified();
        await editor.setContent(edited + 'Still editable after Cancel.\n');
        expect(await editor.getContent()).toBe(edited + 'Still editable after Cancel.\n');
        const cancelled = readFileSync(evidencePath, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
        expect(cancelled.filter((event) => event.kind === 'dialog')).toHaveLength(1);
        expect(cancelled.filter((event) => event.kind === 'installer-handoff')).toHaveLength(0);
      }
      await finishElectronBrowserTrace(electronApp, true);
      await Promise.all([electronApp.waitForEvent('close', { timeout: 30_000 }), restart.click()]);
    } else {
      await finishElectronBrowserTrace(electronApp, true);
      await Promise.all([
        electronApp.waitForEvent('close', { timeout: 30_000 }),
        electronApp.evaluate(({ app }) => app.quit()),
      ]);
    }
    expect(child.exitCode).toBe(0);
    expect(child.signalCode).toBeNull();
    const events = readFileSync(evidencePath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const dialogs = events.filter((event) => event.kind === 'dialog');
    expect(dialogs).toHaveLength(responses.length);
    if (saveFailure) {
      expect(dialogs[1].message).toContain("couldn't save");
      expect(dialogs[1].buttons).toEqual(['Cancel', 'Restart Without Saving']);
    }
    expect(events.filter((event) => event.kind === 'installer-handoff')).toHaveLength(
      restarting ? 1 : 0
    );
    expect(readFileSync(path, 'utf8')).toBe(failing ? original : edited);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sequenceBefore);

    const reopened = await relaunchElectron();
    await fileTreeItemByName(reopened, filename).dblclick();
    const reopenedEditor = new TextEditorTab(reopened);
    await reopenedEditor.waitForLoad();
    expect(await reopenedEditor.getContent()).toBe(failing ? original : edited);
    await expect(reopened.getByTestId('toast-error')).toHaveCount(0);
    await test
      .info()
      .attach('after-relaunch', { body: await reopened.screenshot(), contentType: 'image/png' });
    await test.info().attach('lifecycle', { path: evidencePath, contentType: 'application/jsonl' });
  });
}

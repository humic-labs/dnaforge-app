// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { SequenceDocumentRequest } from '../../apps/desktop/src/shared/sequence-document';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

type HeldRead = { held: number; insertions: number; release: () => void };

test('cached sequence stays visible while native readiness prevents early edits, then saves and reopens', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const original = await page.evaluate(() => {
    const id = window.__test!.getLoadedSequences().activeDocumentId;
    if (!id) throw new Error('No native sequence identity');
    return { id, bases: window.__test!.getSequenceStore().sequences[id].sequence };
  });
  await expect
    .poll(() => page.evaluate((id) => window.__test!.getSequenceStore().isLoading(id), original.id))
    .toBe(false);
  const originalFile = readFileSync(workspace.gbFile, 'utf8');
  await electronApp.evaluate(({ ipcMain }, documentId) => {
    type Handler = (
      event: Electron.IpcMainInvokeEvent,
      request: SequenceDocumentRequest
    ) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const originalHandler = handlers.get('fs:sequenceDocument');
    if (!originalHandler) throw new Error('Missing native sequence handler');
    let resolve!: () => void;
    let released = false;
    const gate = new Promise<void>((done) => {
      resolve = done;
    });
    const state: HeldRead = {
      held: 0,
      insertions: 0,
      release: () => {
        released = true;
        resolve();
      },
    };
    (globalThis as unknown as { __E2E4536: HeldRead }).__E2E4536 = state;
    handlers.set('fs:sequenceDocument', async (event, request) => {
      if (request.documentId === documentId) {
        if (
          request.operation.kind === 'client-command' &&
          request.operation.command.method === 'dispatchEdit' &&
          request.operation.command.action.type === 'INSERT'
        )
          state.insertions++;
        if (
          !released &&
          (request.operation.kind === 'inspect' || request.operation.kind === 'reload')
        ) {
          state.held++;
          await gate;
        }
      }
      return originalHandler(event, request);
    });
  }, original.id);
  try {
    await page.reload();
    await expect
      .poll(() =>
        electronApp.evaluate(
          () => (globalThis as unknown as { __E2E4536: HeldRead }).__E2E4536.held
        )
      )
      .toBeGreaterThan(0);
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect(page.getByTestId('sequence-info-bar')).toContainText(
      `${original.bases.length.toLocaleString('en-US')} bp`
    );
    await expect(page.getByTestId('sequence-edit-button')).toBeDisabled();
    await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
    await page.keyboard.type('A');
    await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
    expect(
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence,
        original.id
      )
    ).toBe(original.bases);
    expect(
      await electronApp.evaluate(
        () => (globalThis as unknown as { __E2E4536: HeldRead }).__E2E4536.insertions
      )
    ).toBe(0);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalFile);
    expect(errors).toEqual([]);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    await test
      .info()
      .attach('cached-view-waiting-for-native', pngAttachment(await page.screenshot()));
  } finally {
    await electronApp.evaluate(() =>
      (globalThis as unknown as { __E2E4536: HeldRead }).__E2E4536.release()
    );
  }
  await expect(page.getByTestId('sequence-edit-button')).toBeEnabled();
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
  await page.keyboard.press('ControlOrMeta+a');
  const replacement = 'ATGGCTGAATTTCCGAAAGGTTCTTATTAAGG';
  await page.keyboard.type(replacement);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence.toUpperCase(),
        original.id
      )
    )
    .toBe(replacement);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  const saved = readFileSync(workspace.gbFile, 'utf8');
  expect(saved).not.toBe(originalFile);
  expect(parseGenBankFull(saved).sequence.toUpperCase()).toBe(replacement);
  expect(errors).toEqual([]);
  page = await relaunchElectron();
  page.on('pageerror', (error) => errors.push(error.message));
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence.toUpperCase(),
        original.id
      )
    )
    .toBe(replacement);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(saved);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  await test.info().attach('saved-edit-after-cold-reopen', pngAttachment(await page.screenshot()));
});

// @electron-lane linux
import type { ElectronApplication } from '@playwright/test';
import { test, expect } from './electron-fixtures';

async function present(app: ElectronApplication, requestId: string) {
  await app.evaluate(({ BrowserWindow, ipcMain }, id) => {
    const state = globalThis as typeof globalThis & {
      __auditPromptReplies?: Record<string, unknown>;
    };
    state.__auditPromptReplies ??= {};
    ipcMain.once(`agent:user-input:response:${id}`, (_event, response: unknown) => {
      state.__auditPromptReplies![id] = response;
    });
    BrowserWindow.getAllWindows()[0]!.webContents.send('agent:user-input', {
      requestId: id,
      provider: 'application',
      questions: [
        {
          id: 'decision',
          header: `Decision ${id}`,
          prompt: `Accept ${id}?`,
          options: [
            { id: 'confirm', label: 'Continue once', description: 'This request only.' },
            { id: 'cancel', label: 'Cancel', description: 'Leave unchanged.' },
          ],
          multiSelect: false,
          allowFreeText: false,
        },
      ],
    });
  }, requestId);
}

async function reply(app: ElectronApplication, requestId: string) {
  return app.evaluate(
    (_electron, id) =>
      (globalThis as typeof globalThis & { __auditPromptReplies?: Record<string, unknown> })
        .__auditPromptReplies?.[id],
    requestId
  );
}

test('automatic prompt replacement preserves supersession and explicit user decisions', async ({
  page,
  electronApp,
}) => {
  const dialog = page.getByTestId('administration-approval');
  const confirmed = {
    outcome: 'submitted',
    answers: { decision: { selectedOptionIds: ['confirm'] } },
  };
  await present(electronApp, 'first');
  await expect(dialog).toContainText('Decision first');
  await present(electronApp, 'second');
  await expect(dialog).toContainText('Decision first');
  expect(await reply(electronApp, 'first')).toBeUndefined();
  await page.getByTestId('administration-approval-confirm').click();
  await expect.poll(() => reply(electronApp, 'first')).toEqual(confirmed);
  await expect(dialog).toContainText('Decision second');
  expect(await reply(electronApp, 'second')).toBeUndefined();
  await page.getByTestId('administration-approval-confirm').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => reply(electronApp, 'second')).toEqual(confirmed);
});

test('destructive approval replacement cannot impersonate cancellation by the user', async ({
  page,
  electronApp,
}) => {
  const dialog = page.getByTestId('administration-approval');
  await present(electronApp, 'question-before-approval');
  await expect(dialog).toContainText('Decision question-before-approval');
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.webContents.send('agent:confirm-destructive-file', {
      requestId: 'replacement-approval',
      toolName: 'Write',
      operation: 'Overwrite file',
      resolvedPath: '/workspace/fixture.txt',
    });
  });
  await expect(dialog).toContainText('Decision question-before-approval');
  expect(await reply(electronApp, 'question-before-approval')).toBeUndefined();
  await page.getByTestId('administration-approval-cancel').click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => reply(electronApp, 'question-before-approval'))
    .toEqual({ outcome: 'cancelled', answers: {} });
});

// @electron-lane linux
import type { ElectronApplication, Page } from '@playwright/test';

import { expect, test } from './electron-fixtures';

const REQUEST_CHANNEL = 'agent:user-input';

type InteractionProvider = 'claude-agent-sdk' | 'codex-sdk' | 'grok-acp';

async function sendQuestion(
  electronApp: ElectronApplication,
  request: {
    requestId: string;
    conversationId: string;
    provider: InteractionProvider;
    questions: unknown[];
  }
): Promise<void> {
  await electronApp.evaluate(
    ({ ipcMain, BrowserWindow }, { channel, payload }) => {
      const key = `__e2e2565Reply_${payload.requestId}`;
      const countKey = `${key}_count`;
      const scope = globalThis as Record<string, unknown>;
      scope[key] = undefined;
      scope[countKey] = 0;
      ipcMain.on(`${channel}:response:${payload.requestId}`, (_event, response) => {
        scope[key] = response;
        scope[countKey] = Number(scope[countKey] ?? 0) + 1;
      });
      BrowserWindow.getAllWindows()[0]?.webContents.send(channel, payload);
    },
    { channel: REQUEST_CHANNEL, payload: request }
  );
}

async function readReplyCount(
  electronApp: ElectronApplication,
  requestId: string
): Promise<number> {
  return electronApp.evaluate(
    (_electron, id) =>
      Number((globalThis as Record<string, unknown>)[`__e2e2565Reply_${id}_count`] ?? 0),
    requestId
  );
}

async function readReply(electronApp: ElectronApplication, requestId: string): Promise<unknown> {
  return electronApp.evaluate(
    (_electron, id) => (globalThis as Record<string, unknown>)[`__e2e2565Reply_${id}`],
    requestId
  );
}

async function currentConversationId(page: Page): Promise<string> {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __chatStore: { getState(): { currentConversationId: string } };
        }
      ).__chatStore.getState().currentConversationId
  );
}

test('Claude structured question uses the selected default and returns through real IPC', async ({
  page,
  electronApp,
}) => {
  const conversationId = await currentConversationId(page);
  const requestId = 'claude-default-question';
  await sendQuestion(electronApp, {
    requestId,
    conversationId,
    provider: 'claude-agent-sdk',
    questions: [
      {
        id: 'method',
        header: 'Assembly',
        prompt: 'Choose a method',
        options: [
          { id: 'gibson', label: 'Gibson', description: '' },
          { id: 'golden-gate', label: 'Golden Gate', description: '' },
        ],
        multiSelect: false,
        allowFreeText: true,
        defaultOptionIds: ['gibson'],
      },
    ],
  });

  const card = page.getByRole('region', { name: 'Agent question' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('radio', { name: /Gibson/ })).toBeChecked();
  await card.getByTestId('agent-question-submit').click();
  await expect
    .poll(() => readReply(electronApp, requestId))
    .toEqual({
      outcome: 'submitted',
      answers: { method: { selectedOptionIds: ['gibson'] } },
    });
});

test('Codex multi-select and free text return one correlated response', async ({
  page,
  electronApp,
}) => {
  const conversationId = await currentConversationId(page);
  const requestId = 'codex-multi-free-question';
  await sendQuestion(electronApp, {
    requestId,
    conversationId,
    provider: 'codex-sdk',
    questions: [
      {
        id: 'checks',
        header: 'Validation',
        prompt: 'Choose checks',
        options: [
          { id: 'sequence', label: 'Sequence', description: 'Check bases' },
          { id: 'topology', label: 'Topology', description: 'Check circularity' },
        ],
        multiSelect: true,
        allowFreeText: false,
      },
      {
        id: 'notes',
        header: 'Notes',
        prompt: 'Add constraints',
        options: [],
        multiSelect: false,
        allowFreeText: true,
      },
    ],
  });

  const card = page.getByRole('region', { name: 'Agent question' });
  await card.getByRole('checkbox', { name: /Sequence/ }).check();
  await card.getByRole('checkbox', { name: /Topology/ }).check();
  await card.getByRole('textbox', { name: 'Add constraints' }).fill('Avoid internal BsaI sites.');
  await card.getByTestId('agent-question-submit').click();
  await expect
    .poll(() => readReply(electronApp, requestId))
    .toEqual({
      outcome: 'submitted',
      answers: {
        checks: { selectedOptionIds: ['sequence', 'topology'] },
        notes: { selectedOptionIds: [], text: 'Avoid internal BsaI sites.' },
      },
    });
});

test('Grok cancellation returns cancelled without a fabricated answer', async ({
  page,
  electronApp,
}) => {
  const conversationId = await currentConversationId(page);
  const requestId = 'grok-cancel-question';
  await sendQuestion(electronApp, {
    requestId,
    conversationId,
    provider: 'grok-acp',
    questions: [
      {
        id: 'approval',
        header: 'Tool approval',
        prompt: 'Allow this tool call?',
        options: [
          { id: 'allow', label: 'Allow once', description: 'Allow only this call' },
          { id: 'deny', label: 'Deny', description: 'Do not run it' },
        ],
        multiSelect: false,
        allowFreeText: false,
      },
    ],
  });

  const card = page.getByRole('region', { name: 'Agent question' });
  await expect(card).toBeVisible();
  await card.getByTestId('agent-question-cancel').click();
  await expect
    .poll(() => readReply(electronApp, requestId))
    .toEqual({
      outcome: 'cancelled',
      answers: {},
    });
});

test('a question for another chat stays there, supersession cancels it, and Continue is one-shot', async ({
  page,
  electronApp,
}) => {
  const conversationId = await currentConversationId(page);
  const oldRequestId = 'other-chat-old-question';
  await sendQuestion(electronApp, {
    requestId: oldRequestId,
    conversationId: 'conversation-not-mounted',
    provider: 'claude-agent-sdk',
    questions: [
      {
        id: 'old',
        header: 'Old question',
        prompt: 'Choose old answer',
        options: [{ id: 'old-a', label: 'Old A', description: 'Old answer' }],
        multiSelect: false,
        allowFreeText: false,
      },
    ],
  });

  await expect(page.getByRole('region', { name: 'Agent question' })).toHaveCount(0);
  await expect(page.getByTestId('ai-history-waiting-dot')).toBeVisible();

  const newRequestId = 'current-new-question';
  await sendQuestion(electronApp, {
    requestId: newRequestId,
    conversationId,
    provider: 'codex-sdk',
    questions: [
      {
        id: 'new',
        header: 'Current question',
        prompt: 'Choose current answer',
        options: [{ id: 'new-a', label: 'Current A', description: 'Current answer' }],
        multiSelect: false,
        allowFreeText: false,
      },
    ],
  });

  const card = page.getByRole('region', { name: 'Agent question' });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Current question');
  expect(await readReply(electronApp, oldRequestId)).toBeUndefined();
  await card.getByRole('radio', { name: /Current A/ }).check();
  await card.getByTestId('agent-question-submit').evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });

  await expect
    .poll(() => readReply(electronApp, newRequestId))
    .toEqual({
      outcome: 'submitted',
      answers: { new: { selectedOptionIds: ['new-a'] } },
    });
  await expect.poll(() => readReplyCount(electronApp, newRequestId)).toBe(1);
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('ai-history-waiting-dot')).toBeVisible();
  expect(await readReply(electronApp, oldRequestId)).toBeUndefined();
  expect(await readReplyCount(electronApp, oldRequestId)).toBe(0);
});

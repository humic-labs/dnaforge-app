// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { captureQualificationFailureDiagnostics } from './helpers/ai-chat-failure-diagnostics.mjs';
import { jsonAttachment } from '../helpers/test-attachments';

test('failure diagnostics read an empty native conversation without starting inference', async ({
  page,
  workspace,
}, testInfo) => {
  const conversationId = await page.evaluate(async (path) => {
    if (!('__chatStore' in window)) throw new Error('Chat store unavailable');
    const store = window.__chatStore;
    if (
      !store ||
      (typeof store !== 'object' && typeof store !== 'function') ||
      !('getState' in store) ||
      typeof store.getState !== 'function'
    ) {
      throw new Error('Chat store unavailable');
    }
    const state: unknown = store.getState();
    if (
      !state ||
      typeof state !== 'object' ||
      !('newConversation' in state) ||
      typeof state.newConversation !== 'function'
    ) {
      throw new Error('Conversation factory unavailable');
    }
    const id: unknown = await state.newConversation(path, {
      force: true,
      sourceConversationId: null,
    });
    if (typeof id !== 'string' || !id) throw new Error('Conversation identity unavailable');
    return id;
  }, workspace.dir);
  const diagnostics = await captureQualificationFailureDiagnostics(page, conversationId);
  expect(diagnostics).toMatchObject({
    conversationId,
    turn: { status: 'captured', value: null },
    messages: { status: 'captured', value: [] },
    stream: {
      status: 'captured',
      value: { isStreaming: false, streamingBlockCount: 0, textBlockCount: 0, toolBlockCount: 0 },
    },
  });
  await testInfo.attach('native-failure-diagnostic-state', jsonAttachment(diagnostics));
});

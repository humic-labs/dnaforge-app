import { test, expect } from './fixtures';
import {
  conversationTitleRequestText,
  createMockToolResponse,
  createMockTextResponse,
  describeMessagesRequest,
  expandAIPanel,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
} from './helpers/ai-test-helpers';

test('the mock records the tool call the model asked for', async ({ desktopPage, mockLLM }) => {
  mockLLM.setNextResponses([
    createMockToolResponse([{ name: 'get_workspace', input: {} }]),
    createMockTextResponse('done'),
  ]);
  await expandAIPanel(desktopPage);
  await sendAIMessage(desktopPage, 'What is in the workspace?');
  await mockLLM.waitForIdle();
  await waitForAtLeastAssistantMessages(desktopPage, 1);

  const calls = mockLLM.getToolCallsMade();
  expect(
    calls.length,
    'getToolCallsMade() returned [] — the recorder is dead again'
  ).toBeGreaterThan(0);
  expect(calls.map((c) => c.name)).toContain('get_workspace');
});

test('@evidence a tool RESULT comes back, which is the execution proof', async ({
  desktopPage,
  mockLLM,
}) => {
  mockLLM.setNextResponses([
    createMockToolResponse([{ name: 'get_workspace', input: {} }]),
    createMockTextResponse('done'),
  ]);
  await expandAIPanel(desktopPage);
  await sendAIMessage(desktopPage, 'What is in the workspace?');
  await mockLLM.waitForIdle();
  await waitForAtLeastAssistantMessages(desktopPage, 1);

  const results = mockLLM.getToolResults();
  expect(
    results.length,
    'no tool_result came back, so the app never executed the tool the model asked for'
  ).toBeGreaterThan(0);
  expect(typeof results[0].isError).toBe('boolean');
});

test('an assistant message is not evidence a tool ran', async ({ desktopPage, mockLLM }) => {
  mockLLM.setNextResponses([
    createMockTextResponse('I replaced junction 0 and verified the composed product.'),
  ]);
  await expandAIPanel(desktopPage);
  await sendAIMessage(desktopPage, 'Replace junction 0.');
  await mockLLM.waitForIdle();
  await waitForAtLeastAssistantMessages(desktopPage, 1);

  expect(
    mockLLM.getToolResults(),
    'no tool was offered, so a confident assistant claim must not be backed by any execution'
  ).toEqual([]);
});

test('a title request is recognized by its shape and a chat turn is not', () => {
  const title = JSON.stringify({
    system: [{ type: 'text', text: 'Name this conversation for a chat history list. Be brief.' }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'User request: "Design primers"' }] },
    ],
  });
  expect(conversationTitleRequestText(title)).toBe('Design primers');

  const turn = JSON.stringify({
    system: [{ type: 'text', text: 'You are the DNAForge assistant.' }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'User request: "Design primers"' }] },
    ],
    tools: [{ name: 'get_workspace' }],
  });
  expect(conversationTitleRequestText(turn)).toBeNull();
  expect(describeMessagesRequest(turn)).toBe(
    '1 message(s), the last from user: "User request: \\"Design primers\\""; 1 tool(s) offered'
  );
});

test('the title request does not take the scripted reply', async ({ desktopPage, mockLLM }) => {
  mockLLM.setNextResponses([createMockTextResponse('The scripted answer.')]);
  await expandAIPanel(desktopPage);
  await sendAIMessage(desktopPage, 'Name this chat after my question');
  await mockLLM.waitForIdle();
  await waitForAtLeastAssistantMessages(desktopPage, 1);

  await expect(desktopPage.getByTestId('assistant-message').last()).toContainText(
    'The scripted answer.'
  );
  await expect
    .poll(() =>
      desktopPage.evaluate(
        () =>
          (
            window as unknown as {
              __chatStore: { getState: () => { conversations: Array<{ title: string }> } };
            }
          ).__chatStore.getState().conversations[0]?.title
      )
    )
    .toBe('Name this chat after my question');
});

test('a request the script does not cover is refused by name', async ({ desktopPage, mockLLM }) => {
  await expandAIPanel(desktopPage);
  await sendAIMessage(desktopPage, 'Nobody scripted this');
  await expect(
    desktopPage.getByText('The assistant could not complete that action. Try again.')
  ).toBeVisible();
  await expect(desktopPage.getByText(/Unscripted mock LLM request #\d+/)).toHaveCount(0);
  await expect.poll(() => mockLLM.takeUnscriptedRequests().length).toBeGreaterThan(0);
});

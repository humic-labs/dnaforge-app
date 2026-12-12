import {
  test,
  expect,
  createMockTextResponse,
  createMockToolResponse,
  sendAIMessage,
  MOCK_STREAMING_DELAY_MS,
} from './fixtures';
import {
  ensureHistorySidebarOpen,
  expandAIPanel,
  waitForAtLeastAssistantMessages,
} from './helpers/ai-test-helpers';

import { expectToolOutput } from './ai-scenarios/assertions';

test.describe('AI Chat Basics', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('sends a message and receives a response', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('Hello! I can help you explore your biology files.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hi, what can you do?');

    const userMessages = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMessages).toHaveCount(1, { timeout: 5000 });

    await waitForAtLeastAssistantMessages(desktopPage, 1);
    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/biology files/i);
  });

  test('supports multi-turn conversation', async ({ desktopPage, mockLLM }) => {
    expect(new URL(desktopPage.url()).searchParams.get('e2e')).toBe('true');
    expect(
      await desktopPage.evaluate(() => performance.getEntriesByType('navigation')[0]?.toJSON().type)
    ).toBe('navigate');
    expect(
      await desktopPage.evaluate(() =>
        Number(sessionStorage.getItem('dnaforge:e2e-document-boot-count') ?? '0')
      )
    ).toBe(1);
    await expect(
      desktopPage
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: /DNAForge shares optional usage analytics to help improve the app/ })
    ).toHaveCount(0);

    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockTextResponse('I see your workspace. What would you like?'),
    ]);
    await sendAIMessage(desktopPage, 'Hello');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    mockLLM.setNextResponses([
      createMockTextResponse('I found several GenBank files in your workspace.'),
    ]);
    await sendAIMessage(desktopPage, 'What files do I have?');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    const assistantMessages = desktopPage.locator('[data-testid="assistant-message"]');
    await expect(assistantMessages).toHaveCount(2, { timeout: 5000 });
  });

  test('can stop generation mid-stream', async ({ desktopPage, mockLLM }) => {
    mockLLM.setResponseDelay(MOCK_STREAMING_DELAY_MS);
    mockLLM.setNextResponses([
      createMockTextResponse('This is a very long response that takes time to stream...'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Write a long essay');

    const stopButton = desktopPage.locator('[data-testid="ai-stop-button"]');
    await expect(stopButton).toBeVisible({ timeout: 5000 });

    await stopButton.click();

    const loadingIndicator = desktopPage.locator('[data-testid="ai-loading"]');
    await expect(loadingIndicator).not.toBeVisible({ timeout: 5000 });
  });

  test('new conversation clears messages', async ({ desktopPage, mockLLM }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([createMockTextResponse('Here is my analysis of your files.')]);
    await sendAIMessage(desktopPage, 'Analyze my workspace');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const assistantMessages = desktopPage.locator('[data-testid="assistant-message"]');
    await expect(assistantMessages).toHaveCount(1, { timeout: 5000 });

    await ensureHistorySidebarOpen(desktopPage);

    const newButton = desktopPage.locator('[data-testid="ai-new-conversation-button"]');
    await newButton.click();

    await expect(assistantMessages).toHaveCount(0, { timeout: 5000 });
  });

  test('displays tool call results in chat', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'list_files', input: { path: '.', recursive: false } }]),
      createMockTextResponse('I listed the files in your workspace.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'What files are in my workspace?');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText('I listed the files in your workspace.');
    await expectToolOutput(desktopPage, 'list_files', {
      ok: true,
      entries: expect.arrayContaining([
        expect.objectContaining({ name: 'README.md', type: 'file' }),
      ]),
    });
  });
});

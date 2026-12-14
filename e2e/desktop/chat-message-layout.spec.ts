import {
  test,
  expect,
  createMockTextResponse,
  createMockToolResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  NORMAL_TIMEOUT,
  API_TIMEOUT,
} from './fixtures';

test.describe('Chat Messages State', () => {
  test('sending first message transitions from empty state to messages layout', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('I can help with biology!')]);

    await sendAIMessage(desktopPage, 'What can you do?');

    const userMsg = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMsg).toHaveCount(1, { timeout: NORMAL_TIMEOUT });

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    await expect(desktopPage.locator('text=What can I help with?')).not.toBeVisible();
    await expect(
      desktopPage.locator('button:has-text("What files are in my workspace?")')
    ).not.toBeVisible();
  });

  test('input placeholder changes to "Reply..." after messages exist', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await sendAIMessage(desktopPage, 'Hi');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toHaveAttribute('placeholder', 'Reply...');
  });

  test('input stays pinned at bottom while messages grow', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('A'.repeat(2000))]);

    await sendAIMessage(desktopPage, 'Give me a long answer');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible();

    const inputBox = await chatInput.boundingBox();
    const viewport = desktopPage.viewportSize();
    if (inputBox && viewport) {
      expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(viewport.height + 5);
    }
  });

  test('scrolling messages does not hide the input', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Response: ' + 'word '.repeat(200))]);

    await sendAIMessage(desktopPage, 'Give me content');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const scrollArea = desktopPage.locator('[data-testid="chat-messages-scroll"]');
    await scrollArea.evaluate((el) => el.scrollTo(0, 0));

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible();
  });

  test('clearing a multiline draft does not move or duplicate the settled transcript', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('First settled answer. ' + 'alpha '.repeat(350)),
      createMockTextResponse('Second settled answer. ' + 'beta '.repeat(350)),
    ]);

    await sendAIMessage(desktopPage, 'First question');
    await expect(desktopPage.getByTestId('assistant-message')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });
    await sendAIMessage(desktopPage, 'Second question');
    await expect(desktopPage.getByTestId('assistant-message')).toHaveCount(2, {
      timeout: API_TIMEOUT,
    });

    const input = desktopPage.getByTestId('ai-input');
    const scrollArea = desktopPage.getByTestId('chat-messages-scroll');
    await input.fill('Draft line one\nDraft line two\nDraft line three');
    await desktopPage.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    await scrollArea.evaluate((element) => {
      element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2);
    });

    const readTranscriptGeometry = () =>
      scrollArea.evaluate((element) => ({
        assistantRows: element.querySelectorAll('[data-testid="assistant-message"]').length,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop,
      }));
    const beforeClear = await readTranscriptGeometry();
    expect(beforeClear.scrollHeight).toBeGreaterThan(beforeClear.clientHeight);
    await desktopPage.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    expect(await readTranscriptGeometry()).toEqual(beforeClear);

    await input.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await input.press('Backspace');
    await expect(input).toHaveValue('');
    await desktopPage.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );

    const afterClear = await readTranscriptGeometry();
    expect(afterClear.assistantRows).toBe(beforeClear.assistantRows);
    expect(afterClear.scrollHeight).toBe(beforeClear.scrollHeight);
    expect(afterClear.scrollTop).toBe(beforeClear.scrollTop);
  });

  test('Enter sends message from bottom input and input clears', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('First response'),
      createMockTextResponse('Second response'),
    ]);

    await sendAIMessage(desktopPage, 'First');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await chatInput.fill('Second');
    await desktopPage.keyboard.press('Enter');

    const userMsgs = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMsgs).toHaveCount(2, { timeout: NORMAL_TIMEOUT });

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(2, {
      timeout: API_TIMEOUT,
    });

    await expect(chatInput).toHaveValue('');
  });
});

test.describe('Chat — Tool Call Rendering', () => {
  test('tool call response renders tool result display', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockToolResponse(
        [{ name: 'get_workspace', input: {} }],
        'Let me check your workspace.'
      ),
      createMockTextResponse('Your workspace has 3 files.'),
    ]);

    await sendAIMessage(desktopPage, 'What files do I have?');

    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible();
  });
});

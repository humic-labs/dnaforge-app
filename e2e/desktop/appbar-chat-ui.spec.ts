import {
  test,
  expect,
  createMockTextResponse,
  NORMAL_TIMEOUT,
  sendAIMessage,
  expandAIPanel,
} from './fixtures';

test.describe('AppBar Command Palette', () => {
  test('Ask AI opens chat and the composer sends the first message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Here is my analysis.')]);

    await desktopPage.locator('[data-testid="ai-tools-button"]').click();
    await sendAIMessage(desktopPage, 'Analyze my workspace');

    const userMessage = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMessage).toHaveCount(1, { timeout: NORMAL_TIMEOUT });
    await expect(userMessage).toContainText('Analyze my workspace');
  });
});

test.describe('Chat Empty State', () => {
  test('clicking suggestion chip populates input', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const suggestion = 'Build a yeast fluorescent reporter with the YTK kit';
    const chip = desktopPage.locator(`button:has-text("${suggestion}")`);
    await chip.click();

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toHaveValue(suggestion);
  });
});

test.describe('Chat Messages State', () => {
  test('sending first message transitions to floating input layout', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('Hello! I can help you explore your biology files.'),
    ]);

    await sendAIMessage(desktopPage, 'Hello');

    const userMessage = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMessage).toHaveCount(1, { timeout: NORMAL_TIMEOUT });

    const assistantMessage = desktopPage.locator('[data-testid="assistant-message"]');
    await expect(assistantMessage).toHaveCount(1, { timeout: NORMAL_TIMEOUT });

    await expect(desktopPage.locator('text=What can I help with?')).not.toBeVisible();

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible();
  });

  test('floating input stays visible while scrolling messages', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Response 1: ' + 'x'.repeat(500))]);

    await sendAIMessage(desktopPage, 'First message');

    const assistantMessage = desktopPage.locator('[data-testid="assistant-message"]');
    await expect(assistantMessage).toHaveCount(1, { timeout: NORMAL_TIMEOUT });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible();

    const scrollArea = desktopPage.locator('[data-testid="chat-messages-scroll"]');
    await scrollArea.evaluate((el) => el.scrollTo(0, 0));

    await expect(chatInput).toBeVisible();
  });
});

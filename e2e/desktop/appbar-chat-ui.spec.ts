import {
  test,
  expect,
  createMockTextResponse,
  FAST_TIMEOUT,
  NORMAL_TIMEOUT,
  sendAIMessage,
  expandAIPanel,
} from './fixtures';

test.describe('AppBar Command Palette', () => {
  test('renders AppBar with workspace name and Ask AI launcher', async ({ desktopPage }) => {
    const askButton = desktopPage.locator('[data-testid="ai-tools-button"]');
    await expect(askButton).toBeVisible({ timeout: FAST_TIMEOUT });

    const activityBar = desktopPage.getByTestId('activity-bar');
    await expect(activityBar.getByTestId('ai-tools-button')).toBeVisible();
    await expect(
      desktopPage.getByTestId('application-top-bar').getByTestId('ai-tools-button')
    ).toHaveCount(0);
  });

  test('Command+/ focuses the chat composer', async ({ desktopPage }) => {
    await desktopPage.click('body');
    await desktopPage.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash'
    );

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeFocused({ timeout: NORMAL_TIMEOUT });
  });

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

  test('Ask AI opens chat tab showing empty state', async ({ desktopPage }) => {
    await desktopPage.locator('[data-testid="ai-tools-button"]').click();

    const greeting = desktopPage.locator('text=What can I help with?');
    await expect(greeting).toBeVisible({ timeout: NORMAL_TIMEOUT });

    await expect(desktopPage.locator('[data-testid="ai-input"]')).toBeFocused({
      timeout: FAST_TIMEOUT,
    });
  });
});

test.describe('Chat Empty State', () => {
  test('shows centered greeting, input, and suggestion chips', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible({ timeout: FAST_TIMEOUT });

    const chips = desktopPage.locator(
      'button:has-text("Design an inducible E. coli expression construct")'
    );
    await expect(chips).toBeVisible({ timeout: FAST_TIMEOUT });
  });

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

  test('history sidebar is hidden by default', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const historySidebar = desktopPage.getByTestId('ai-history-panel');
    await expect(desktopPage.getByTestId('ai-conversations-sidebar')).toBeVisible({
      timeout: FAST_TIMEOUT,
    });
    await expect(historySidebar).not.toBeVisible({ timeout: FAST_TIMEOUT });

    const historyButton = desktopPage.locator('[data-testid="ai-history-button"]');
    await expect(historyButton).toBeVisible({ timeout: FAST_TIMEOUT });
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

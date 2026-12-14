import { test, expect, expandAIPanel, sendAIMessage, createMockTextResponse } from './fixtures';
import {
  getAIInput,
  ensureHistorySidebarOpen,
  FAST_TIMEOUT,
  NORMAL_TIMEOUT,
  API_TIMEOUT,
  MOCK_STREAMING_DELAY_MS,
} from './helpers/ai-test-helpers';

test.describe('Desktop AI Chat - Stop Generation', () => {
  test('stop button appears during streaming', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);
    mockLLM.setResponseDelay(MOCK_STREAMING_DELAY_MS);

    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill('Hello');

    const stopButton = desktopPage.locator('[data-testid="ai-stop-button"]');

    await expect(stopButton).not.toBeVisible();

    await desktopPage.keyboard.press('Enter');

    await expect(stopButton).toBeVisible({ timeout: 1000 });
  });

  test('stop button disappears after generation completes', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Response')]);
    mockLLM.setResponseDelay(1000);

    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill('Test');

    const stopButton = desktopPage.locator('[data-testid="ai-stop-button"]');

    await desktopPage.keyboard.press('Enter');

    await expect(stopButton).toBeVisible({ timeout: FAST_TIMEOUT });

    await expect(stopButton).not.toBeVisible({ timeout: NORMAL_TIMEOUT });

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });
  });

  test('stop button has correct title for accessibility', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Response')]);
    mockLLM.setResponseDelay(MOCK_STREAMING_DELAY_MS);

    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill('Test');
    await desktopPage.keyboard.press('Enter');

    const stopButton = desktopPage.locator('[data-testid="ai-stop-button"]');
    await expect(stopButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(stopButton).toHaveAttribute('title', 'Pause agent (Escape)');
  });
});

test.describe('Desktop AI Chat - Regenerate Response', () => {
  test.fixme('regenerate button appears on last assistant message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('First response')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');

    const assistantMessage = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(assistantMessage).toBeVisible({ timeout: API_TIMEOUT });

    const regenerateButton = desktopPage.locator('[data-testid="ai-regenerate-button"]');
    await expect(regenerateButton).toBeVisible({ timeout: FAST_TIMEOUT });
  });

  test.fixme('clicking regenerate triggers new generation', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('First response'),
      createMockTextResponse('Regenerated'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');

    const assistantMessage = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(assistantMessage).toBeVisible({ timeout: API_TIMEOUT });
    await expect(assistantMessage).toContainText('First response');

    const regenerateButton = desktopPage.locator('[data-testid="ai-regenerate-button"]');
    await expect(regenerateButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await regenerateButton.click({ force: true });

    await expect(desktopPage.locator('[data-testid="assistant-message"]').last()).toContainText(
      'Regenerated',
      { timeout: NORMAL_TIMEOUT }
    );
  });

  test.fixme('regenerate only appears on the last assistant message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('First response'),
      createMockTextResponse('Second response'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'First');
    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toBeVisible({
      timeout: API_TIMEOUT,
    });

    await sendAIMessage(desktopPage, 'Second');
    await expect(async () => {
      const count = await desktopPage.locator('[data-testid="assistant-message"]').count();
      expect(count).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: API_TIMEOUT });

    const firstMessage = desktopPage.locator('[data-testid="assistant-message"]').first();
    await expect(firstMessage.locator('[data-testid="ai-regenerate-button"]')).toHaveCount(0);

    const lastMessage = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(lastMessage.locator('[data-testid="ai-regenerate-button"]')).toHaveCount(1);
  });
});

test.describe('Desktop AI Chat - Rename Conversation', () => {
  test('rename button appears in conversation history', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');
    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toBeVisible({
      timeout: API_TIMEOUT,
    });

    await ensureHistorySidebarOpen(desktopPage);

    const conversationItem = desktopPage.locator('[data-testid="conversation-item"]').first();
    await expect(conversationItem).toBeVisible({ timeout: NORMAL_TIMEOUT });

    await conversationItem.hover({ force: true });
    const renameButton = desktopPage.locator('[data-testid="ai-rename-button"]');
    await expect(renameButton).toBeVisible({ timeout: FAST_TIMEOUT });
  });

  test('clicking rename shows inline edit input', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');
    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toBeVisible({
      timeout: API_TIMEOUT,
    });

    await ensureHistorySidebarOpen(desktopPage);

    const conversationItem = desktopPage.locator('[data-testid="conversation-item"]').first();
    await expect(conversationItem).toBeVisible({ timeout: NORMAL_TIMEOUT });

    await conversationItem.hover({ force: true });
    const renameButton = desktopPage.locator('[data-testid="ai-rename-button"]');
    await expect(renameButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await renameButton.click({ force: true });

    const renameInput = desktopPage.locator('[data-testid="ai-rename-input"]');
    await expect(renameInput).toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(renameInput).toBeFocused();
  });

  test('pressing Enter saves the new name', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');
    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toBeVisible({
      timeout: API_TIMEOUT,
    });

    await ensureHistorySidebarOpen(desktopPage);

    const conversationItem = desktopPage.locator('[data-testid="conversation-item"]').first();
    await expect(conversationItem).toBeVisible({ timeout: NORMAL_TIMEOUT });

    await conversationItem.hover({ force: true });
    const renameButton = desktopPage.locator('[data-testid="ai-rename-button"]');
    await expect(renameButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await renameButton.click({ force: true });

    const renameInput = desktopPage.locator('[data-testid="ai-rename-input"]');
    await expect(renameInput).toBeVisible({ timeout: FAST_TIMEOUT });
    await renameInput.fill('My Custom Title');
    await renameInput.press('Enter');

    await expect(renameInput).not.toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(
      desktopPage
        .locator('[data-testid="conversation-item"]')
        .filter({ hasText: 'My Custom Title' })
    ).toBeVisible();
  });

  test('pressing Escape cancels rename without saving', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');
    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toBeVisible({
      timeout: API_TIMEOUT,
    });

    await ensureHistorySidebarOpen(desktopPage);

    const conversationItem = desktopPage.locator('[data-testid="conversation-item"]').first();
    await expect(conversationItem).toBeVisible({ timeout: NORMAL_TIMEOUT });
    const originalTitle = await conversationItem.textContent();

    await conversationItem.hover({ force: true });
    const renameButton = desktopPage.locator('[data-testid="ai-rename-button"]');
    await expect(renameButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await renameButton.click({ force: true });

    const renameInput = desktopPage.locator('[data-testid="ai-rename-input"]');
    await expect(renameInput).toBeVisible({ timeout: FAST_TIMEOUT });
    await renameInput.fill('Should Not Be Saved');
    await renameInput.press('Escape');

    await expect(renameInput).not.toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(desktopPage.locator('text=Should Not Be Saved')).not.toBeVisible();
    await expect(conversationItem).toContainText(originalTitle?.split('\n')[0] || '');
  });
});

test.describe('Desktop AI Chat - Copy Response', () => {
  test('copy button appears on assistant message', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');

    const assistantMessage = desktopPage.locator('[data-testid="assistant-message"]').first();
    await expect(assistantMessage).toBeVisible({ timeout: API_TIMEOUT });

    const copyButton = desktopPage.locator('[data-testid="ai-copy-button"]');
    await expect(copyButton).toBeVisible({ timeout: FAST_TIMEOUT });
  });

  test('clicking copy copies text and shows checkmark', async ({
    desktopPage,
    mockLLM,
    context,
  }) => {
    await context.grantPermissions(['clipboard-write', 'clipboard-read']);

    mockLLM.setNextResponses([createMockTextResponse('Hello!')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello');

    const assistantMessage = desktopPage.locator('[data-testid="assistant-message"]').first();
    await expect(assistantMessage).toBeVisible({ timeout: API_TIMEOUT });

    const copyButton = desktopPage.locator('[data-testid="ai-copy-button"]');
    await expect(copyButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await copyButton.click({ force: true });

    const checkIcon = desktopPage.locator('[data-testid="ai-copy-success"]');
    await expect(checkIcon).toBeVisible({ timeout: FAST_TIMEOUT });

    const clipboardText = await desktopPage.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toContain('Hello!');
  });
});

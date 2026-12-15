import { userMessage, type UserMessage } from '../../packages/core/user-messages/src/index';
import {
  test,
  expect,
  createMockTextResponse,
  expandAIPanel,
  FAST_TIMEOUT,
  NORMAL_TIMEOUT,
  API_TIMEOUT,
} from './fixtures';

const SUGGESTIONS = [
  'Design an inducible E. coli expression construct',
  'Build a yeast fluorescent reporter with the YTK kit',
];

test.describe('Chat Empty State — Layout', () => {
  test('displays greeting, input, and suggestion chips', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(chatInput).toHaveAttribute('placeholder', 'Ask AI anything...');

    for (const suggestion of SUGGESTIONS) {
      await expect(desktopPage.locator(`button:has-text("${suggestion}")`)).toBeVisible({
        timeout: FAST_TIMEOUT,
      });
    }
  });

  test('clicking suggestion chip populates input text', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    await desktopPage.locator(`button:has-text("${SUGGESTIONS[0]}")`).click();

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toHaveValue(SUGGESTIONS[0]);
  });

  test('surfaces chat errors in the empty-state composer (regression)', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });
    await expect(desktopPage.locator('[data-testid="ai-error"]')).toHaveCount(0);

    const conversationId = await desktopPage
      .getByTestId('full-chat-view')
      .getAttribute('data-conversation-id');
    expect(conversationId).toBeTruthy();

    const message = userMessage('assistant.failed');
    await desktopPage.evaluate(
      ({ message, conversationId }: { message: UserMessage; conversationId: string | null }) => {
        (
          window as unknown as {
            __chatStore: {
              getState: () => {
                setError: (e: UserMessage | null, conversationId?: string | null) => void;
              };
            };
          }
        ).__chatStore
          .getState()
          .setError(message, conversationId);
      },
      { message, conversationId }
    );

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible();
    const errorBanner = desktopPage.locator('[data-testid="ai-error"]');
    await expect(errorBanner).toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(errorBanner).toContainText(message);
  });

  test('clicking suggestion chip then Enter sends the message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Here is a construct plan...')]);

    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    await desktopPage.locator(`button:has-text("${SUGGESTIONS[0]}")`).click();
    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await chatInput.focus();
    await desktopPage.keyboard.press('Enter');

    const userMsg = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMsg).toHaveCount(1, { timeout: NORMAL_TIMEOUT });
    await expect(userMsg).toContainText(SUGGESTIONS[0]);

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });
  });
});

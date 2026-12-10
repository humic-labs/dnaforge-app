// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { setupAIChat } from './helpers/ai-chat-mock';
import { createTextSSE, setupCapturingToolLLM } from './helpers/ai-tool-call-mock';

test.describe('AI chat without a workspace', () => {
  test('provider chat sends and replies with no workspace mounted', async ({ noWorkspacePage }) => {
    const page = noWorkspacePage;

    await expect(page.locator('[data-testid="file-tree-item"]')).toHaveCount(0);

    await setupAIChat(page);
    await setupCapturingToolLLM(page, [createTextSSE('Reply with no workspace open.')]);

    const input = page.locator('[data-testid="ai-input"]');
    await input.fill('Hello with no folder open');
    await page.keyboard.press('Enter');

    await expect(page.locator('text=Reply with no workspace open.')).toBeVisible({
      timeout: 15000,
    });

    const errorBanner = page.locator('[data-testid="ai-error"]');
    if (await errorBanner.count()) {
      await expect(errorBanner).not.toContainText(/no workspace/i);
    }
  });
});

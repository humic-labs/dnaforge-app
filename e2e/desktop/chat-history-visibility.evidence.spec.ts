import { test, expect } from './evidence-fixtures';
import {
  createMockTextResponse,
  sendAIMessage,
  setupAITest,
  setupMockLLM,
} from './helpers/ai-test-helpers';

test('@evidence history belongs to visible chat', async ({
  desktopPage: page,
  evidenceScreenshotDir,
}) => {
  await setupAITest(page);
  const provider = await setupMockLLM(page);
  provider.setNextResponses([createMockTextResponse('History ownership reply.')]);
  await page.getByTestId('ai-tools-button').click();
  await sendAIMessage(page, 'History ownership regression');
  await expect(page.getByText('History ownership reply.', { exact: true })).toBeVisible();
  await page.getByTestId('ai-history-button').click();
  await expect(page.getByTestId('ai-history-panel')).toHaveAttribute('data-history-mode', 'pinned');
  await page.screenshot({ path: `${evidenceScreenshotDir}/chat-pinned.png` });
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-heading')).toBeVisible();
  await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
  await expect(page.locator('[data-history-pinned="true"]')).toHaveCount(0);
  await page.screenshot({ path: `${evidenceScreenshotDir}/home-no-chat-history.png` });
  await page.getByTestId('settings-button').click();
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
  await page.screenshot({ path: `${evidenceScreenshotDir}/settings-no-chat-history.png` });
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByText('History ownership reply.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
  await expect(page.getByTestId('ai-history-button')).toHaveAttribute('aria-expanded', 'false');
});

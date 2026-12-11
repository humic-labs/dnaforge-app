// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { createTextSSE, setupCapturingToolLLM, sendWhenReady } from './helpers/ai-tool-call-mock';
import { pngAttachment } from '../helpers/test-attachments';

test.describe('Chat history view ownership', () => {
  test('canvas switching, split-pane focus and closing chat release history ownership', async ({
    page,
  }) => {
    await fileTreeItemByName(page, 'pUC19.gb').dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const destinationTab = page.locator('[role="tab"][data-tab-type="sequence"]');
    await page.getByTestId('ai-tools-button').click();
    await setupCapturingToolLLM(page, [createTextSSE('Keep this conversation.')]);
    await sendWhenReady(page, 'Start the navigation test');
    await expect(page.getByText('Keep this conversation.', { exact: true })).toBeVisible();
    await page.getByTestId('ai-input').fill('Retained draft');
    await page.getByTestId('ai-history-button').click();
    const chatTab = page.locator('[role="tab"][data-tab-type="chat"]');
    for (let round = 0; round < 3; round += 1) {
      await destinationTab.click();
      await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
      await expect(page.locator('[data-history-pinned="true"]')).toHaveCount(0);
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await chatTab.click();
      await expect(page.getByTestId('ai-input')).toHaveValue('Retained draft');
      await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
    }
    await chatTab.click({ button: 'right' });
    await page.getByTestId('tab-context-menu').getByText('Split Right', { exact: true }).click();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await destinationTab.click();
    await expect(page.getByTestId('ai-history-launcher')).toHaveCount(1);
    await chatTab.click();
    await expect(page.getByTestId('ai-history-launcher')).toHaveCount(1);
    await page.getByTestId('home-button').click();
    await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByText('Keep this conversation.', { exact: true })).toBeVisible();
    await chatTab.locator('[data-testid^="tab-close-"]').click();
    await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const saved = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: {
            db: {
              select: (
                sql: string,
                params: unknown[]
              ) => Promise<Array<{ conversation_id: string; content: string }>>;
            };
          };
        }
      ).electronAPI;
      return api.db.select('SELECT conversation_id, content FROM messages WHERE content = ?', [
        'Keep this conversation.',
      ]);
    });
    expect(saved).toHaveLength(1);
    expect(saved[0].conversation_id).toBeTruthy();
  });

  for (const mode of ['collapsed', 'hover', 'focus', 'pinned'] as const) {
    test(`${mode} history leaves with chat when navigating Home and Settings`, async ({
      page,
    }, testInfo) => {
      await page.getByTestId('ai-tools-button').click();
      await setupCapturingToolLLM(page, [createTextSSE('History ownership reply.')]);
      await sendWhenReady(page, 'History ownership regression');
      await expect(page.getByText('History ownership reply.', { exact: true })).toBeVisible();
      await page.getByTestId('ai-input').fill('Keep this draft');

      if (mode === 'hover') await page.getByTestId('ai-history-button').hover();
      if (mode === 'focus') await page.getByTestId('ai-history-button').focus();
      if (mode === 'pinned') await page.getByTestId('ai-history-button').click();
      if (mode !== 'collapsed') await expect(page.getByTestId('ai-history-panel')).toBeVisible();
      await expect(page.getByTestId('ai-history-launcher')).toBeVisible();

      for (const destination of ['home', 'settings'] as const) {
        await page.getByTestId(`${destination}-button`).click();
        await expect(page.getByTestId('explorer-workspace-surface')).toHaveAttribute(
          'aria-hidden',
          'true'
        );
        await testInfo.attach(`${mode}-${destination}`, pngAttachment(await page.screenshot()));
        await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
        await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
        await expect(page.locator('[data-history-pinned="true"]')).toHaveCount(0);
        if (destination === 'home') await expect(page.getByTestId('home-heading')).toBeVisible();
        await page.getByTestId('ai-tools-button').click();
        await expect(page.getByText('History ownership reply.', { exact: true })).toBeVisible();
        await expect(page.getByTestId('ai-input')).toHaveValue('Keep this draft');
        await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
      }
    });
  }
});

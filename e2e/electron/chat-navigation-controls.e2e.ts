// @electron-lane linux

import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';

type ChatWindow = {
  electronAPI: {
    db: {
      execute: (sql: string, params: unknown[]) => Promise<unknown>;
      select: <T>(sql: string, params: unknown[]) => Promise<T>;
    };
  };
  __chatStore: { getState: () => { loadConversations: () => Promise<void> } };
  __test: { getCanvasStore: () => { openChatTab: (id: string) => void } };
};

async function openSavedConversation(page: Page) {
  const id = await page.evaluate(async () => {
    const app = window as unknown as ChatWindow;
    const id = crypto.randomUUID();
    await app.electronAPI.db.execute(
      'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [id, 'Navigation controls regression', null, 1, 1]
    );
    await app.electronAPI.db.execute(
      'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
      [crypto.randomUUID(), id, 'user', 'Keep this saved conversation', 1]
    );
    await app.__chatStore.getState().loadConversations();
    app.__test.getCanvasStore().openChatTab(id);
    return id;
  });
  await expect(page.getByTestId('ai-input')).toBeVisible();
  await expect(page.getByTestId('full-chat-view').filter({ visible: true })).toHaveAttribute(
    'data-conversation-id',
    id
  );
  return id;
}

test.describe('Chat navigation controls', () => {
  test('compact new-chat action creates a durable empty conversation without opening history', async ({
    page,
  }, testInfo) => {
    const previousId = await openSavedConversation(page);
    await page.getByTestId('ai-input').fill('Keep my original draft');
    await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
    await testInfo.attach('before-compact-new-chat', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const compactAction = page
      .locator(
        '[data-testid="ai-new-conversation-button"], [data-testid="ai-active-conversation-title-button"]'
      )
      .first();
    await compactAction.click();
    const chat = page.getByTestId('full-chat-view').filter({ visible: true });
    await expect(chat).not.toHaveAttribute('data-conversation-id', previousId);
    await expect(page.getByTestId('ai-input')).toHaveValue('');
    await expect(page.getByTestId('ai-input')).toBeFocused();
    await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
    const plus = page.getByRole('button', { name: 'New conversation', exact: true });
    await expect(plus).toHaveText('');
    const newId = await chat.getAttribute('data-conversation-id');
    expect(newId).toBeTruthy();
    const rows = await page.evaluate(
      async (ids) => {
        const app = window as unknown as ChatWindow;
        return app.electronAPI.db.select<Array<{ id: string }>>(
          'SELECT id FROM conversations WHERE id IN (?, ?) ORDER BY id',
          ids
        );
      },
      [previousId, newId]
    );
    expect(rows.map((row) => row.id).sort()).toEqual([previousId, newId].sort());
    await testInfo.attach('created-conversation-identities', {
      body: JSON.stringify({ previousId, newId, rows }),
      contentType: 'application/json',
    });
    await testInfo.attach('after-compact-new-chat', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    await page.getByTestId('ai-history-button').click();
    await page
      .getByRole('button', { name: 'Open conversation: Navigation controls regression' })
      .click();
    await expect(chat).toHaveAttribute('data-conversation-id', previousId);
    await expect(page.getByTestId('ai-input')).toHaveValue('Keep my original draft');
  });

  test('history returns collapsed after navigation and one collapse click removes panel and indentation', async ({
    page,
  }, testInfo) => {
    const id = await openSavedConversation(page);
    await page.getByTestId('ai-input').fill('Retain this draft across navigation');
    const toggle = page.getByTestId('ai-history-button');
    for (const destination of ['home', 'settings'] as const) {
      await toggle.click();
      await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
        'data-history-mode',
        'pinned'
      );
      await expect(page.locator('[data-history-pinned="true"]')).toHaveCount(1);
      await testInfo.attach(`before-${destination}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await page.getByTestId(`${destination}-button`).click();
      await expect(page.getByTestId('ai-history-launcher')).toHaveCount(0);
      await page.getByTestId('ai-tools-button').click();
      await expect(page.getByTestId('ai-input')).toHaveValue('Retain this draft across navigation');
      await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('[data-history-pinned="true"]')).toHaveCount(0);
      await toggle.click();
      await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
        'data-history-mode',
        'pinned'
      );
      await toggle.click();
      await expect(page.getByTestId('ai-history-panel')).toHaveCount(0);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('[data-history-pinned="true"]')).toHaveCount(0);
      await testInfo.attach(`collapsed-after-${destination}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
    await expect(page.getByTestId('full-chat-view').filter({ visible: true })).toHaveAttribute(
      'data-conversation-id',
      id
    );
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
  });
});

// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { setupAIChat } from './helpers/ai-chat-mock';

test('conversation history searches, renames, pins, switches, and deletes one saved chat', async ({
  page,
}) => {
  await setupAIChat(page);
  const suffix = crypto.randomUUID();
  const id = `docs-history-${suffix}`;
  const title = `Docs history ${suffix}`;
  const renamed = `Renamed docs history ${suffix}`;
  const answer = `Saved answer ${suffix}`;

  await page.evaluate(
    async ({ id, title, answer }) => {
      const app = window as unknown as {
        __chatStore: { getState: () => { loadConversations: () => Promise<void> } };
        __workspaceStore: {
          getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
        };
        electronAPI: { db: { execute: (sql: string, params: unknown[]) => Promise<unknown> } };
      };
      const workspacePath =
        app.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
      if (!workspacePath) throw new Error('Expected a disposable Electron workspace');
      const now = Date.now();
      await app.electronAPI.db.execute(
        `INSERT INTO conversations (id, title, workspace_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [id, title, workspacePath, now, now]
      );
      await app.electronAPI.db.execute(
        `INSERT INTO messages
         (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at)
         VALUES (?, ?, NULL, 'assistant', ?, NULL, NULL, ?)`,
        [`message-${id}`, id, answer, now]
      );
      await app.__chatStore.getState().loadConversations();
    },
    { id, title, answer }
  );

  const panel = page.getByTestId('ai-history-panel');
  if (!(await panel.isVisible())) {
    await page.getByTestId('ai-history-button').click({ force: true });
  }
  await expect(panel).toBeVisible();
  const search = panel.getByRole('searchbox', { name: 'Search chats' });
  await search.fill(`no-such-chat-${suffix}`);
  await expect(panel.getByText('No matching chats')).toBeVisible();
  await search.fill(title);
  const row = panel.locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`);
  await expect(row).toBeVisible();

  await row.hover();
  await row.getByTitle('Rename conversation').click();
  await row.getByTestId('ai-rename-input').fill(renamed);
  await row.getByTestId('ai-rename-input').press('Enter');
  await expect(page.getByRole('button', { name: `Open conversation: ${renamed}` })).toBeVisible();
  const renamedRow = row;
  await renamedRow.hover();
  await renamedRow.getByTitle('Pin conversation').click();
  await expect(renamedRow.getByTitle('Unpin conversation')).toBeVisible();
  await renamedRow.getByTitle('Unpin conversation').click();
  await expect(renamedRow.getByTitle('Pin conversation')).toBeVisible();
  await renamedRow.getByTitle('Pin conversation').click();
  await expect(renamedRow.getByTitle('Unpin conversation')).toBeVisible();

  const saved = await page.evaluate(async (conversationId) => {
    const app = window as unknown as {
      electronAPI: {
        db: {
          select: (
            sql: string,
            params: unknown[]
          ) => Promise<Array<{ title: string; pinned: number }>>;
        };
      };
    };
    return app.electronAPI.db.select('SELECT title, pinned FROM conversations WHERE id = ?', [
      conversationId,
    ]);
  }, id);
  expect(saved).toEqual([{ title: renamed, pinned: 1 }]);

  await search.fill('');
  await page.getByRole('button', { name: `Open conversation: ${renamed}` }).click();
  try {
    await expect(
      page.locator('[data-testid="assistant-message"]').filter({ hasText: answer })
    ).toBeVisible();
  } catch (error) {
    const state = await page
      .evaluate(async (conversationId) => {
        const app = window as unknown as {
          __chatStore: {
            getState: () => {
              currentConversationId: string | null;
              messages: Array<{ id: string; role: string; content: string }>;
              _convStates: Map<string, { messages: unknown[] }>;
            };
          };
          __test: { getCanvasStore: () => { panels: Record<string, { tabs: unknown[] }> } };
          electronAPI: { db: { select: (sql: string, params: unknown[]) => Promise<unknown[]> } };
        };
        const chat = app.__chatStore.getState();
        return {
          selectedConversationId: chat.currentConversationId,
          keyedState: chat._convStates.get(conversationId) ?? null,
          selectedMessages: chat.messages,
          nativeMessages: await app.electronAPI.db.select(
            'SELECT id, role, content FROM messages WHERE conversation_id = ? ORDER BY created_at',
            [conversationId]
          ),
          panels: app.__test.getCanvasStore().panels,
          transcript: document.querySelector('[data-testid="chat-messages-scroll"]')?.textContent,
        };
      }, id)
      .catch((diagnosticError) => ({ unavailable: String(diagnosticError) }));
    await test.info().attach('saved-history-open-state', {
      body: JSON.stringify(state, null, 2),
      contentType: 'application/json',
    });
    throw error;
  }

  if (!(await panel.isVisible())) {
    await page.getByTestId('ai-history-button').click({ force: true });
  }
  const activeRow = page
    .getByTestId('ai-history-panel')
    .locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`);
  await activeRow.hover();
  await activeRow.getByTitle('Delete conversation').click();
  await expect(page.getByRole('button', { name: `Open conversation: ${renamed}` })).toHaveCount(0);
  const remaining = await page.evaluate(async (conversationId) => {
    const app = window as unknown as {
      electronAPI: { db: { select: (sql: string, params: unknown[]) => Promise<unknown[]> } };
    };
    return app.electronAPI.db.select('SELECT id FROM conversations WHERE id = ?', [conversationId]);
  }, id);
  expect(remaining).toEqual([]);
});

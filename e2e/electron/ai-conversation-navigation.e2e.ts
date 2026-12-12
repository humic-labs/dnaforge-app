// @electron-lane linux
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

type NativeApp = {
  __workspaceStore: { getState(): { folders: Array<{ path: string; pinned?: boolean }> } };
  __chatStore: { getState(): { loadConversations(): Promise<void> } };
  __canvasStore: {
    getState(): {
      openChatTab(id: string): { tabId: string };
      focusedPanelId: string | null;
      panels: Record<
        string,
        { activeTabId: string | null; tabs: Array<{ id: string; type: string; entityId: string }> }
      >;
    };
  };
};

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  const state = await page
    .evaluate(() => {
      const canvas = (window as typeof window & NativeApp).__canvasStore.getState();
      return {
        focusedPanelId: canvas.focusedPanelId,
        panels: canvas.panels,
        chatHosts: Array.from(document.querySelectorAll('[data-testid="full-chat-view"]')).map(
          (element) => ({
            conversationId: element.getAttribute('data-conversation-id'),
            connected: element.isConnected,
            panel: element.closest('[data-panel-focused]')?.getAttribute('data-testid'),
          })
        ),
        main: document.querySelector('[data-testid="workspace-main"]')?.outerHTML.slice(0, 16000),
      };
    })
    .catch((error) => ({ unavailable: String(error) }));
  await info.attach('ai-navigation-failure-state', {
    body: JSON.stringify(state),
    contentType: 'application/json',
  });
  const screenshot = await page.screenshot().catch(() => null);
  if (screenshot) {
    await info.attach('ai-navigation-failure-screen', {
      body: screenshot,
      contentType: 'image/png',
    });
  }
});

test('AI rail resumes recent saved conversations in a regular tab and preserves drafts', async ({
  page,
  workspace,
}) => {
  const ids = {
    older: crypto.randomUUID(),
    recent: crypto.randomUUID(),
    pinned: crypto.randomUUID(),
  };
  const retained = await page.evaluate(async (ids) => {
    const app = window as typeof window & NativeApp;
    const workspacePath = app.__workspaceStore
      .getState()
      .folders.find((folder) => !folder.pinned)?.path;
    if (!workspacePath) throw new Error('Disposable workspace is missing');
    const now = Date.now();
    for (const [index, kind] of ['older', 'recent', 'pinned'].entries()) {
      const id = ids[kind as keyof typeof ids];
      await window.electronAPI.db.execute(
        'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at, pinned) VALUES (?, ?, ?, ?, ?, ?)',
        [
          id,
          `Rail ${kind}`,
          workspacePath,
          now - 10000,
          now - (kind === 'recent' ? 0 : 1000 + index),
          kind === 'pinned' ? 1 : 0,
        ]
      );
      await window.electronAPI.db.execute(
        "INSERT INTO messages (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at) VALUES (?, ?, NULL, 'assistant', ?, NULL, NULL, ?)",
        [`message-${id}`, id, `Saved ${kind} answer`, now]
      );
    }
    await app.__chatStore.getState().loadConversations();
    return app.__canvasStore.getState().openChatTab(ids.recent).tabId;
  }, ids);
  const currentTab = () =>
    page.evaluate(() => {
      const state = (window as typeof window & NativeApp).__canvasStore.getState();
      const panel = state.focusedPanelId ? state.panels[state.focusedPanelId] : undefined;
      return panel?.tabs.find((tab) => tab.id === panel.activeTabId) ?? null;
    });
  const fixtureDocument = fileTreeItemByName(page, basename(workspace.gbFile));
  if (!(await fixtureDocument.isVisible())) {
    await page.getByTestId('files-button').click();
  }
  await fixtureDocument.dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect.poll(currentTab).toMatchObject({ type: 'sequence' });
  await expect(page.getByTestId('appbar-ask-ai-button')).toBeVisible();
  await page.getByTestId('ai-tools-button').click();
  const sidebar = page.getByTestId('ai-conversations-sidebar');
  const rows = sidebar.getByTestId('ai-conversation-row');
  await expect(sidebar).toBeVisible();
  await expect
    .poll(() =>
      rows.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-conversation-id'))
      )
    )
    .toEqual([ids.pinned, ids.recent, ids.older]);
  await expect.poll(currentTab).toMatchObject({ id: retained, type: 'chat', entityId: ids.recent });
  await expect(
    page.locator('[data-panel-focused="true"] [data-testid="full-chat-view"]')
  ).toHaveCount(1);
  const openOlder = sidebar.getByRole('button', {
    name: 'Open recent conversation: Rail older',
    exact: true,
  });
  await openOlder.click();
  await expect.poll(currentTab).toMatchObject({ id: retained, type: 'chat', entityId: ids.older });
  await expect(
    page.getByTestId('assistant-message').filter({ hasText: 'Saved older answer' })
  ).toBeVisible();
  const input = page.locator('[data-panel-focused="true"] [data-testid="ai-input"]');
  await expect(input).toBeEditable();
  await input.fill('Unsent conversation-owned draft');
  await sidebar.getByTestId('ai-sidebar-new-conversation').click();
  await expect.poll(async () => (await currentTab())?.entityId).not.toBe(ids.older);
  const created = await currentTab();
  expect(created?.id).toBe(retained);
  expect(created?.entityId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await openOlder.click();
  await expect.poll(currentTab).toMatchObject({ id: retained, entityId: ids.older });
  await expect(input).toHaveValue('Unsent conversation-owned draft');
  const stored = await page.evaluate(
    async (id) => window.electronAPI.db.select('SELECT id FROM conversations WHERE id = ?', [id]),
    created!.entityId
  );
  expect(stored).toEqual([{ id: created!.entityId }]);
  await test.info().attach('ai-rail-saved-conversation-and-draft', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('ai-rail-conversation-identities', {
    body: JSON.stringify({ ids, retained, created, selected: await currentTab(), stored }),
    contentType: 'application/json',
  });
  await page.getByTestId('files-button').click();
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect.poll(currentTab).toMatchObject({ type: 'sequence' });
  await page.getByTestId('ai-tools-button').click();
  await expect.poll(currentTab).toMatchObject({ id: retained, entityId: ids.older });
  await expect(input).toHaveValue('Unsent conversation-owned draft');
});

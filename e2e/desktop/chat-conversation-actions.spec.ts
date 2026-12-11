import type { AppDevStores } from '../../apps/desktop/src/test/app-dev-bridge';
import {
  test,
  expect,
  createMockTextResponse,
  createMockToolResponse,
  sendAIMessage,
  expandAIPanel,
  ensureHistorySidebarOpen,
  waitForAtLeastAssistantMessages,
  FAST_TIMEOUT,
  NORMAL_TIMEOUT,
  API_TIMEOUT,
} from './fixtures';
import type { RendererTestApi } from '../../apps/desktop/src/test/renderer-test-bridge';

test.describe('History Sidebar', () => {
  test('conversation appears in history after sending a message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hi there!')]);

    await sendAIMessage(desktopPage, 'Hello');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const historyButton = desktopPage.locator('[data-testid="ai-history-button"]');
    await historyButton.click();

    await expect(desktopPage.locator('[data-testid="conversation-item"]')).toHaveCount(1, {
      timeout: FAST_TIMEOUT,
    });
  });

  test('pinning and unpinning immediately reorders conversation history', async ({
    desktopPage,
  }) => {
    await expandAIPanel(desktopPage);
    const fixture = await desktopPage.evaluate(async () => {
      const seed = window.__mockUtils!.seedSavedReferenceMessage;
      const olderId = await seed('Older reply', [], { title: 'Older conversation', timestamp: 10 });
      const newerId = await seed('Newer reply', [], { title: 'Newer conversation', timestamp: 20 });
      await (window as unknown as AppDevStores).__chatStore.getState().loadConversations();
      return { olderId, newerId };
    });

    await ensureHistorySidebarOpen(desktopPage);
    const rows = desktopPage.getByTestId('conversation-item');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveAttribute('data-conversation-id', fixture.newerId);

    const olderRow = rows.filter({ hasText: 'Older conversation' });
    await olderRow.hover({ force: true });
    await olderRow.getByTitle('Pin conversation').click({ force: true });
    await expect(rows.first()).toHaveAttribute('data-conversation-id', fixture.olderId);

    const pinnedRow = rows.first();
    await pinnedRow.hover({ force: true });
    await pinnedRow.getByTitle('Unpin conversation').click({ force: true });
    await expect(rows.first()).toHaveAttribute('data-conversation-id', fixture.newerId);
    await expect(desktopPage.getByTestId('ai-error')).toHaveCount(0);
  });

  test('current persisted conversation rehydrates when its transcript cache is cold', async ({
    desktopPage,
    mockLLM,
  }) => {
    const userText = 'COLD-CURRENT-HISTORY-QUESTION';
    const assistantText = 'COLD-CURRENT-HISTORY-ANSWER';
    mockLLM.setNextResponses([createMockTextResponse(assistantText)]);

    await sendAIMessage(desktopPage, userText);
    await expect(desktopPage.getByText(assistantText, { exact: true })).toBeVisible({
      timeout: API_TIMEOUT,
    });
    await expect(desktopPage.getByTestId('ai-input')).toHaveValue('', {
      timeout: API_TIMEOUT,
    });
    await expect
      .poll(() =>
        desktopPage.evaluate(() => {
          const state = (window as unknown as AppDevStores).__chatStore.getState();
          if (!state.currentConversationId) return false;
          const slice = state._convStates.get(state.currentConversationId);
          return (
            !state.isStreaming &&
            !state.isLoading &&
            state.activeTurnId === null &&
            slice?.isStreaming === false &&
            slice.isLoading === false &&
            slice.activeTurnId === null
          );
        })
      )
      .toBe(true);

    const conversationId = await desktopPage.evaluate(() => {
      const app = window as unknown as {
        __chatStore: AppDevStores['__chatStore'];
        __test: Pick<RendererTestApi, 'getCanvasStore'>;
      };
      const chat = app.__chatStore.getState();
      if (!chat.currentConversationId) throw new Error('Expected a persisted conversation id.');
      app.__test.getCanvasStore().retargetChatTab(chat.currentConversationId);
      const next = new Map(chat._convStates);
      next.delete(chat.currentConversationId);
      app.__chatStore.setState({
        _convStates: next,
        messages: [],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
      });
      return chat.currentConversationId;
    });

    await expect
      .poll(
        () =>
          desktopPage.evaluate(
            ({ id, expected }) => {
              const state = (window as unknown as AppDevStores).__chatStore.getState();
              return state._convStates
                .get(id)
                ?.messages.some((message) => message.content === expected);
            },
            { id: conversationId, expected: assistantText }
          ),
        { timeout: API_TIMEOUT }
      )
      .toBe(true);
    await expect(
      desktopPage.locator('[data-testid="user-message"]').filter({ hasText: userText })
    ).toBeVisible();
    await expect(
      desktopPage.locator('[data-testid="assistant-message"]').filter({ hasText: assistantText })
    ).toBeVisible();
    await expect(desktopPage.getByTestId('ai-input')).toHaveValue('');
  });

  test('history click shows the selected transcript before send and keeps the next turn in that chat', async ({
    desktopPage,
    mockLLM,
  }) => {
    await expandAIPanel(desktopPage);
    const seeded = await desktopPage.evaluate(async () => {
      const app = window as unknown as AppDevStores;
      const state = app.__chatStore.getState();
      const workspacePath =
        app.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
      const seed = window.__mockUtils!.seedSavedReferenceMessage;
      const conversationA = await seed('HISTORY-TRANSCRIPT-A', [], {
        title: 'History A',
        workspacePath,
      });
      const historicalWorkspace = '/historical-workspace';
      const conversationB = await seed('HISTORY-TRANSCRIPT-B', [], {
        title: 'History B',
        workspacePath,
      });
      if (conversationA === conversationB)
        throw new Error('History regression fixture requires two distinct conversation IDs.');
      await state.loadConversations();
      await Promise.all([
        state.hydrateConversation(conversationA),
        state.hydrateConversation(conversationB),
      ]);
      await state.switchConversation(conversationA);
      app.__chatStore.setState(({ conversations }) => ({
        conversations: conversations.map((row) =>
          row.id === conversationB ? { ...row, workspacePath: historicalWorkspace } : row
        ),
      }));
      window.__test!.getCanvasStore().retargetChatTab(conversationA);
      return {
        conversationA,
        conversationB,
        historicalWorkspace,
        mountedWorkspacePaths: app.__workspaceStore.getState().folders.map((folder) => folder.path),
      };
    });

    await expect(desktopPage.getByText('HISTORY-TRANSCRIPT-A')).toBeVisible();
    await ensureHistorySidebarOpen(desktopPage);
    await desktopPage
      .getByRole('button', {
        name: 'Open conversation: History B',
        exact: true,
      })
      .click();

    await expect(desktopPage.getByText('HISTORY-TRANSCRIPT-B')).toBeVisible();
    await expect(desktopPage.getByText('HISTORY-TRANSCRIPT-A')).toHaveCount(0);
    await expect(desktopPage.getByTestId('ai-input')).toBeEditable();
    await expect(
      desktopPage.locator('[role="tab"][data-tab-type="chat"][aria-selected="true"]')
    ).toHaveAttribute('data-tab-label', 'History B');

    mockLLM.setNextResponses([createMockTextResponse('FOLLOW-UP-B-ANSWER')]);
    await desktopPage.getByTestId('ai-input').fill('FOLLOW-UP-FOR-B');
    await desktopPage.keyboard.press('Enter');
    await expect(desktopPage.getByText('FOLLOW-UP-B-ANSWER')).toBeVisible({
      timeout: API_TIMEOUT,
    });

    const identity = await desktopPage.evaluate(({ conversationA, conversationB }) => {
      const state = (
        window as unknown as {
          __chatStore: AppDevStores['__chatStore'];
          __workspaceStore: AppDevStores['__workspaceStore'];
          __test: Pick<RendererTestApi, 'getCanvasStore'>;
        }
      ).__chatStore.getState();
      const panels = (
        window as unknown as {
          __test: Pick<RendererTestApi, 'getCanvasStore'>;
        }
      ).__test.getCanvasStore().panels;
      const visibleChatIds = Object.values(panels).flatMap((panel) => {
        const active = panel.tabs.find((tab) => tab.id === panel.activeTabId);
        return active?.type === 'chat' ? [active.entityId] : [];
      });
      const contents = (id: string) =>
        state._convStates.get(id)?.messages.map((message) => message.content) ?? [];
      return {
        currentConversationId: state.currentConversationId,
        visibleChatIds,
        conversationAContents: contents(conversationA),
        conversationBContents: contents(conversationB),
        mountedWorkspacePaths: (window as unknown as AppDevStores).__workspaceStore
          .getState()
          .folders.map((folder) => folder.path),
      };
    }, seeded);
    expect(identity.currentConversationId).toBe(seeded.conversationB);
    expect(identity.visibleChatIds).toContain(seeded.conversationB);
    expect(identity.conversationBContents).toContain('FOLLOW-UP-FOR-B');
    expect(identity.conversationAContents).not.toContain('FOLLOW-UP-FOR-B');
    expect(identity.mountedWorkspacePaths).toEqual(seeded.mountedWorkspacePaths);
    expect(identity.mountedWorkspacePaths).not.toContain(seeded.historicalWorkspace);
  });
});
test.describe('Multi-turn Conversations', () => {
  test('second message in same conversation works correctly', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('First AI response'),
      createMockTextResponse('Second AI response'),
    ]);

    await sendAIMessage(desktopPage, 'Message 1');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await chatInput.fill('Message 2');
    await desktopPage.keyboard.press('Enter');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(2, {
      timeout: API_TIMEOUT,
    });

    await expect(desktopPage.locator('[data-testid="user-message"]')).toHaveCount(2, {
      timeout: NORMAL_TIMEOUT,
    });
  });

  test('tool call followed by text response in same turn', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'list_files', input: { path: '.' } }], 'Checking files...'),
      createMockTextResponse('Found: plasmid.gb, primers.csv'),
    ]);

    await sendAIMessage(desktopPage, 'List my files');

    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeVisible();
    await expect(chatInput).toBeEnabled();
  });
});

test.describe('Chat — Copy Response', () => {
  test('copy button appears on last assistant message', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Copyable content here.')]);

    await sendAIMessage(desktopPage, 'Say something');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const copyButton = desktopPage.locator('[data-testid="ai-copy-button"]');
    await expect(copyButton).toBeVisible({ timeout: FAST_TIMEOUT });
  });
});

test.describe('Chat — New Conversation', () => {
  test('+ New button creates fresh conversation', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('First conv response')]);

    await sendAIMessage(desktopPage, 'First conversation');

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    await ensureHistorySidebarOpen(desktopPage);

    const newButton = desktopPage.locator('[data-testid="ai-new-conversation-button"]');
    await newButton.click();

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    await expect(desktopPage.locator('[data-testid="user-message"]')).toHaveCount(0);
    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(0);
  });
});

test.describe('Chat — Error Handling', () => {
  test('empty input does not send (button disabled)', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await chatInput.focus();
    await desktopPage.keyboard.press('Enter');

    await expect(desktopPage.locator('[data-testid="user-message"]')).toHaveCount(0, {
      timeout: FAST_TIMEOUT,
    });
  });
});

test.describe('Chat — Input Behavior', () => {
  test('Shift+Enter adds newline instead of sending', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await chatInput.focus();
    await chatInput.fill('Line 1');
    await desktopPage.keyboard.press('Shift+Enter');
    await desktopPage.keyboard.type('Line 2');

    const value = await chatInput.inputValue();
    expect(value).toContain('Line 1');
    expect(value).toContain('Line 2');

    await expect(desktopPage.locator('[data-testid="user-message"]')).toHaveCount(0);
  });
});

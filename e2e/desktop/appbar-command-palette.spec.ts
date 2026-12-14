import {
  test,
  expect,
  createMockTextResponse,
  FAST_TIMEOUT,
  NORMAL_TIMEOUT,
  API_TIMEOUT,
  sendAIMessage,
} from './fixtures';

test.describe('AppBar — Rendering', () => {
  test('Ask AI launcher is visible on page load', async ({ desktopPage }) => {
    const askButton = desktopPage.locator('[data-testid="ai-tools-button"]');
    await expect(askButton).toBeVisible({ timeout: FAST_TIMEOUT });
    await expect(askButton).toHaveAccessibleName('AI Tools');
    await expect(
      desktopPage.getByTestId('application-top-bar').getByTestId('ai-tools-button')
    ).toHaveCount(0);
    await expect(desktopPage.locator('[data-testid="appbar-input"]')).toHaveCount(0);
  });

  test('AppBar has drag region for window dragging', async ({ desktopPage }) => {
    const appBar = desktopPage.locator('[data-testid="application-top-bar"]');
    await expect(appBar).toBeVisible({ timeout: FAST_TIMEOUT });
  });
});

test.describe('AppBar — Keyboard Shortcuts', () => {
  test('Command+/ opens chat and focuses the real composer from anywhere', async ({
    desktopPage,
  }) => {
    await desktopPage.click('body');
    await desktopPage.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash'
    );

    const chatInput = desktopPage.locator('[data-testid="ai-input"]');
    await expect(chatInput).toBeEditable({ timeout: NORMAL_TIMEOUT });
    await expect(chatInput).toBeFocused({ timeout: FAST_TIMEOUT });
  });

  test('Command+/ repeatedly reuses the chat tab and refocuses the composer', async ({
    desktopPage,
  }) => {
    const chatInput = desktopPage.locator('[data-testid="ai-input"]');

    await desktopPage.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash'
    );
    await expect(chatInput).toBeFocused({ timeout: NORMAL_TIMEOUT });
    await chatInput.blur();

    await desktopPage.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash'
    );
    await expect(chatInput).toBeFocused({ timeout: NORMAL_TIMEOUT });
    await expect(desktopPage.locator('[data-tab-type="chat"]')).toHaveCount(1);
  });

  test('@evidence rechecks CLI authentication when reopening a retained chat tab', async ({
    desktopPage,
  }) => {
    await desktopPage.evaluate(() => {
      const testWindow = window as unknown as {
        __agentDetectionRefreshCount?: number;
        __aiSettingsStore: {
          setState: (state: Record<string, unknown>) => void;
        };
      };
      testWindow.__agentDetectionRefreshCount = 0;
      testWindow.__aiSettingsStore.setState({
        refreshAgentDetection: async () => {
          testWindow.__agentDetectionRefreshCount =
            (testWindow.__agentDetectionRefreshCount ?? 0) + 1;
          return null;
        },
      });
    });
    await desktopPage.getByTestId('ai-tools-button').click();
    await expect(desktopPage.getByTestId('chat-composer')).toBeVisible();
    await desktopPage.getByTestId('settings-button').click();
    await expect(desktopPage.getByTestId('settings-ai-host')).toBeVisible();
    const refreshesBeforeReopen = await desktopPage.evaluate(
      () =>
        (window as unknown as { __agentDetectionRefreshCount?: number })
          .__agentDetectionRefreshCount ?? 0
    );
    await desktopPage.getByTestId('ai-tools-button').click();

    await expect
      .poll(() =>
        desktopPage.evaluate(
          () =>
            (window as unknown as { __agentDetectionRefreshCount?: number })
              .__agentDetectionRefreshCount ?? 0
        )
      )
      .toBe(refreshesBeforeReopen + 1);
    await expect(desktopPage.locator('[data-tab-type="chat"]')).toHaveCount(1);
  });

  test('Cmd/Ctrl+N creates a fresh chat from an input and focuses its composer', async ({
    desktopPage,
  }) => {
    const shortcut = process.platform === 'darwin' ? 'Meta+n' : 'Control+n';

    await desktopPage.getByTestId('ai-tools-button').click();
    const chatInput = desktopPage.getByTestId('ai-input');
    await expect(chatInput).toBeFocused({ timeout: NORMAL_TIMEOUT });
    const draft = 'This draft belongs to the previous chat';
    await chatInput.fill(draft);
    const readConversationId = () =>
      desktopPage.evaluate(() => {
        const state = (
          window as unknown as {
            __canvasStore: {
              getState: () => {
                panels: Record<
                  string,
                  {
                    tabs: { id: string; type: string; entityId: string }[];
                    activeTabId: string | null;
                  }
                >;
                focusedPanelId: string;
              };
            };
          }
        ).__canvasStore.getState();
        const panel = state.panels[state.focusedPanelId];
        return panel?.tabs.find((tab) => tab.id === panel.activeTabId && tab.type === 'chat')
          ?.entityId;
      });
    const before = await readConversationId();

    await chatInput.press(shortcut);

    await expect(desktopPage.locator('[data-tab-type="chat"]')).toHaveCount(1);
    await expect.poll(readConversationId).not.toBe(before);
    await expect(chatInput).toBeFocused({ timeout: NORMAL_TIMEOUT });
    await expect(chatInput).toHaveValue('');

    const emptyConversationId = await readConversationId();
    await chatInput.press(shortcut);
    await expect.poll(readConversationId).toBe(emptyConversationId);
    await expect(desktopPage.locator('[data-tab-type="chat"]')).toHaveCount(1);
    await expect(chatInput).toBeFocused({ timeout: NORMAL_TIMEOUT });

    await desktopPage.getByTestId('ai-history-button').click();
    const preservedDraftConversation = desktopPage.locator(
      '[data-testid="conversation-item"]:not(:has(button[aria-current="page"]))'
    );
    await expect(preservedDraftConversation).toHaveCount(1);
    await preservedDraftConversation.locator('button').first().click();
    await expect.poll(readConversationId).not.toBe(emptyConversationId);
    await expect(chatInput).toHaveValue(draft);

    await desktopPage
      .locator(`[data-conversation-id="${emptyConversationId}"] button`)
      .first()
      .click();
    await expect(chatInput).toHaveValue('');
  });

  test('Cmd/Ctrl+N retargets and focuses only the focused chat pane', async ({ desktopPage }) => {
    const shortcut = process.platform === 'darwin' ? 'Meta+n' : 'Control+n';
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'left-new-chat-source', label: 'Left chat' },
            { type: 'chat', entityId: 'right-new-chat-source', label: 'Right chat' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });
    });

    const leftPanel = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPanel = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    const rightInput = rightPanel.getByTestId('ai-input');
    await rightInput.click();
    await rightInput.fill('Draft owned by the right pane');
    await expect(rightPanel).toHaveAttribute('data-panel-focused', 'true');

    const readActiveChatId = (side: 'left' | 'right') =>
      desktopPage.evaluate((panelId) => {
        const state = (
          window as unknown as {
            __canvasStore: {
              getState: () => {
                panels: Record<
                  string,
                  {
                    tabs: { id: string; type: string; entityId: string }[];
                    activeTabId: string | null;
                  }
                >;
              };
            };
          }
        ).__canvasStore.getState();
        const panel = state.panels[panelId];
        return panel?.tabs.find((tab) => tab.id === panel.activeTabId && tab.type === 'chat')
          ?.entityId;
      }, side);
    const [leftBefore, rightBefore] = await Promise.all([
      readActiveChatId('left'),
      readActiveChatId('right'),
    ]);

    await rightInput.press(shortcut);

    await expect.poll(() => readActiveChatId('left')).toBe(leftBefore);
    await expect.poll(() => readActiveChatId('right')).not.toBe(rightBefore);
    await expect(rightPanel.getByTestId('ai-input')).toBeFocused({ timeout: NORMAL_TIMEOUT });
    await expect(leftPanel.getByTestId('ai-input')).not.toBeFocused();
  });
});

test.describe('AppBar — Message Sending', () => {
  test('Ask AI opens chat; the chat composer sends the message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello from AI!')]);

    await desktopPage.locator('[data-testid="ai-tools-button"]').click();
    await expect(desktopPage.locator('[data-testid="ai-input"]')).toBeEditable({
      timeout: NORMAL_TIMEOUT,
    });
    await sendAIMessage(desktopPage, 'Hello world');

    const userMsg = desktopPage.locator('[data-testid="user-message"]');
    await expect(userMsg).toHaveCount(1, { timeout: NORMAL_TIMEOUT });
    await expect(userMsg).toContainText('Hello world');

    const aiMsg = desktopPage.locator('[data-testid="assistant-message"]');
    await expect(aiMsg).toHaveCount(1, { timeout: API_TIMEOUT });
    await expect(aiMsg).toContainText('Hello from AI!');
  });

  test('Ask AI opens chat showing empty state without sending', async ({ desktopPage }) => {
    await desktopPage.locator('[data-testid="ai-tools-button"]').click();

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    await expect(desktopPage.locator('[data-testid="ai-input"]')).toBeFocused({
      timeout: FAST_TIMEOUT,
    });
  });
});

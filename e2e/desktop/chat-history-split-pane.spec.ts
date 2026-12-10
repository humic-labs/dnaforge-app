import { test, expect } from './fixtures';

test.describe('History Sidebar — split panes', () => {
  test('the entire painted conversation row is a first-click navigation target', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1200, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [{ type: 'chat', entityId: 'edge-source-chat', label: 'Edge source' }],
          activeTabIndex: 0,
        },
      });

      const conversationSlice = (id: string, content: string) => ({
        messages: [{ id, role: 'assistant' as const, content, createdAt: 1 }],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
      });
      const source = conversationSlice('edge-source-message', 'EDGE-SOURCE-TRANSCRIPT');
      const upper = conversationSlice('edge-upper-message', 'EDGE-UPPER-TRANSCRIPT');
      const lower = conversationSlice('edge-lower-message', 'EDGE-LOWER-TRANSCRIPT');
      const chatStore = (
        window as unknown as {
          __chatStore: { setState: (patch: Record<string, unknown>) => void };
        }
      ).__chatStore;
      chatStore.setState({
        currentConversationId: 'edge-source-chat',
        conversations: [
          {
            id: 'edge-source-chat',
            title: 'Edge source',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'edge-upper-chat',
            title: 'Edge upper',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 2,
            updatedAt: 2,
          },
          {
            id: 'edge-lower-chat',
            title: 'Edge lower',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        messages: source.messages,
        turns: source.turns,
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
        _convStates: new Map([
          ['edge-source-chat', source],
          ['edge-upper-chat', upper],
          ['edge-lower-chat', lower],
        ]),
      });
    });

    const clickPaintedRowEdge = async (
      conversationId: string,
      edge: 'top' | 'bottom'
    ): Promise<void> => {
      const row = desktopPage.locator(
        `[data-testid="conversation-item"][data-conversation-id="${conversationId}"]`
      );
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      expect(box).not.toBeNull();
      await desktopPage.mouse.click(
        box!.x + 24,
        edge === 'top' ? box!.y + 2 : box!.y + box!.height - 2
      );
    };

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await clickPaintedRowEdge('edge-upper-chat', 'top');
    await expect(desktopPage.getByTestId('assistant-message')).toContainText(
      'EDGE-UPPER-TRANSCRIPT'
    );

    await desktopPage.getByTestId('ai-history-button').click();
    await desktopPage.mouse.move(1000, 680);
    await desktopPage.getByTestId('ai-history-hover-boundary').hover();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'floating'
    );
    await clickPaintedRowEdge('edge-lower-chat', 'bottom');
    await expect(desktopPage.getByTestId('assistant-message')).toContainText(
      'EDGE-LOWER-TRANSCRIPT'
    );
  });

  test('only the focused chat pane owns the global history surface', async ({ desktopPage }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'left-chat', label: 'Left chat' },
            { type: 'chat', entityId: 'right-chat', label: 'Right chat' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });
    });

    const launcher = desktopPage.getByTestId('ai-history-launcher');
    await expect(launcher).toHaveCount(1);
    const leftPanel = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPanel = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    const leftRoot = leftPanel.locator('[data-chat-drop-zone]');
    const rightRoot = rightPanel.locator('[data-chat-drop-zone]');
    const leftRootBox = await leftRoot.boundingBox();
    const leftLauncherBox = await launcher.boundingBox();
    expect(leftRootBox).not.toBeNull();
    expect(leftLauncherBox).not.toBeNull();
    expect(Math.abs(leftLauncherBox!.x - (leftRootBox!.x + 16))).toBeLessThanOrEqual(1);

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await rightRoot.getByTestId('ai-input').click();
    await expect(launcher).toHaveCount(1);
    await expect(rightPanel).toHaveAttribute('data-panel-focused', 'true');
    const rightRootBox = await rightRoot.boundingBox();
    expect(rightRootBox).not.toBeNull();
    await expect
      .poll(async () => (await launcher.boundingBox())?.x)
      .toBeCloseTo(rightRootBox!.x + 16, 0);
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await desktopPage.getByTestId('ai-history-button').click();
    await leftRoot.getByTestId('ai-input').click();
    await expect(leftPanel).toHaveAttribute('data-panel-focused', 'true');
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveCount(0);
  });

  test('one history click retargets its chat tab even when focus moves during hydration', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'history-source-chat', label: 'History source' },
            { type: 'chat', entityId: 'other-pane-chat', label: 'Other pane' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });

      const conversationSlice = (id: string, content: string) => ({
        messages: [{ id, role: 'assistant' as const, content, createdAt: 1 }],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
      });
      const source = conversationSlice('history-source-message', 'SOURCE-TRANSCRIPT');
      const target = conversationSlice('history-target-message', 'TARGET-TRANSCRIPT');
      const other = conversationSlice('other-pane-message', 'OTHER-PANE-TRANSCRIPT');
      type SwitchConversation = (
        id: string,
        options?: { sourceConversationId?: string | null; workspacePath?: string | null }
      ) => Promise<'applied' | 'available' | 'stale'>;
      const chatStore = (
        window as unknown as {
          __chatStore: {
            getState: () => { switchConversation: SwitchConversation };
            setState: (patch: Record<string, unknown>) => void;
          };
        }
      ).__chatStore;
      const originalSwitch = chatStore.getState().switchConversation;
      let releaseTarget!: () => void;
      const targetGate = new Promise<void>((resolve) => {
        releaseTarget = resolve;
      });
      (window as unknown as { __releaseHistoryTarget?: () => void }).__releaseHistoryTarget =
        releaseTarget;
      chatStore.setState({
        currentConversationId: 'history-source-chat',
        conversations: [
          {
            id: 'history-source-chat',
            title: 'History source',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'history-target-chat',
            title: 'History target',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 2,
            updatedAt: 2,
          },
          {
            id: 'other-pane-chat',
            title: 'Other pane',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        messages: source.messages,
        turns: source.turns,
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
        _convStates: new Map([
          ['history-source-chat', source],
          ['history-target-chat', target],
          ['other-pane-chat', other],
        ]),
        switchConversation: (id: string, options?: Parameters<SwitchConversation>[1]) => {
          if (id !== 'history-target-chat') return originalSwitch(id, options);
          return targetGate.then(() => 'available' as const);
        },
      });
    });

    const leftPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    await leftPane.getByTestId('ai-input').click();
    await desktopPage.getByTestId('ai-history-button').click();
    await desktopPage
      .getByRole('button', { name: 'Open conversation: History target', exact: true })
      .click();

    await rightPane.getByTestId('ai-input').click();
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await desktopPage.evaluate(() => {
      const testWindow = window as unknown as { __releaseHistoryTarget?: () => void };
      testWindow.__releaseHistoryTarget?.();
      delete testWindow.__releaseHistoryTarget;
    });

    await expect(leftPane.getByTestId('assistant-message')).toContainText('TARGET-TRANSCRIPT');
    await expect(leftPane.getByTestId('assistant-message')).not.toContainText('SOURCE-TRANSCRIPT');
    await expect(rightPane.getByTestId('assistant-message')).toContainText('OTHER-PANE-TRANSCRIPT');
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await expect
      .poll(() =>
        desktopPage.evaluate(() => {
          const canvas = (
            window as unknown as {
              __canvasStore: { getState: () => { panels: Record<string, { tabs: unknown[] }> } };
            }
          ).__canvasStore.getState();
          return Object.values(canvas.panels)
            .flatMap((panel) => panel.tabs)
            .filter(
              (tab): tab is { type: string; entityId: string } =>
                typeof tab === 'object' && tab !== null && 'type' in tab && 'entityId' in tab
            )
            .some((tab) => tab.type === 'chat' && tab.entityId === 'history-target-chat');
        })
      )
      .toBe(true);
  });

  test('right-pane history stays inside an 800px viewport and leases only the missing width', async ({
    desktopPage,
  }) => {
    const expectClose = (actual: number, expected: number): void => {
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
    };
    await desktopPage.setViewportSize({ width: 800, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'left-chat', label: 'Left chat' },
            { type: 'chat', entityId: 'right-chat', label: 'Right chat' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });
    });

    const leftPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    const rightRoot = rightPane.locator('[data-chat-drop-zone]');
    await rightRoot.getByTestId('ai-input').click();
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    const naturalLeftPane = await leftPane.boundingBox();
    const naturalRightPane = await rightPane.boundingBox();
    const naturalRoot = await rightRoot.boundingBox();
    const naturalComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
    expect(naturalLeftPane).not.toBeNull();
    expect(naturalRightPane).not.toBeNull();
    expect(naturalRoot).not.toBeNull();
    expect(naturalComposer).not.toBeNull();
    expect(naturalRoot!.width).toBeLessThan(487);

    const launcher = desktopPage.getByTestId('ai-history-launcher');
    const launcherBox = await launcher.boundingBox();
    expect(launcherBox).not.toBeNull();
    await desktopPage.mouse.move(launcherBox!.x + 16, launcherBox!.y + 16);
    const history = desktopPage.getByTestId('ai-history-panel');
    await expect(history).toHaveAttribute('data-history-mode', 'floating');
    const floatingHistory = await history.boundingBox();
    const hoveredComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
    expect(floatingHistory).not.toBeNull();
    expect(hoveredComposer).not.toBeNull();
    expectClose(floatingHistory!.width, 320);
    expect(floatingHistory!.x).toBeGreaterThanOrEqual(16);
    expect(floatingHistory!.x + floatingHistory!.width).toBeLessThanOrEqual(784);
    expectClose(hoveredComposer!.x, naturalComposer!.x);
    expectClose(hoveredComposer!.width, naturalComposer!.width);

    await desktopPage.mouse.click(launcherBox!.x + 16, launcherBox!.y + 16);
    await expect(history).toHaveAttribute('data-history-mode', 'pinned');
    await expect
      .poll(async () => (await rightRoot.boundingBox())?.width)
      .toBeGreaterThanOrEqual(487);
    const pinnedHistory = await history.boundingBox();
    const pinnedComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
    const pinnedRoot = await rightRoot.boundingBox();
    expect(pinnedHistory).not.toBeNull();
    expect(pinnedComposer).not.toBeNull();
    expect(pinnedRoot).not.toBeNull();
    expectClose(pinnedHistory!.width, 320);
    expectClose(pinnedComposer!.x - (pinnedHistory!.x + pinnedHistory!.width), 16);
    expect(pinnedComposer!.width).toBeGreaterThanOrEqual(128);
    expectClose(pinnedRoot!.width, 487);
    expect(
      await desktopPage.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
    ).toBeLessThanOrEqual(1);

    await desktopPage.getByTestId('ai-history-button').click();
    await desktopPage.mouse.move(16, 700);
    await expect
      .poll(async () => (await rightRoot.boundingBox())?.width)
      .toBeCloseTo(naturalRoot!.width, 0);
    const restoredLeftPane = await leftPane.boundingBox();
    const restoredRightPane = await rightPane.boundingBox();
    const restoredComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
    expectClose(restoredLeftPane!.width, naturalLeftPane!.width);
    expectClose(restoredRightPane!.width, naturalRightPane!.width);
    expectClose(restoredComposer!.x, naturalComposer!.x);
    expectClose(restoredComposer!.width, naturalComposer!.width);
  });

  test('two visible chat panes keep distinct transcripts and drafts while focus transfers', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'left-chat', label: 'Left chat' },
            { type: 'chat', entityId: 'right-chat', label: 'Right chat' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });
      type ConversationSlice = {
        messages: Array<{ id: string; role: 'user'; content: string; createdAt: number }>;
        turns: Record<string, never>;
        activeTurnId: null;
        streamingBlocks: [];
        isLoading: false;
        isStreaming: false;
        error: null;
        queuedMessages: [];
      };
      const slice = (id: string, content: string): ConversationSlice => ({
        messages: [{ id, role: 'user', content, createdAt: 1 }],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
      });
      const chatStore = (
        window as unknown as {
          __chatStore: {
            setState: (patch: Record<string, unknown>) => void;
          };
        }
      ).__chatStore;
      const left = slice('left-user', 'Transcript owned by left');
      const right = slice('right-user', 'Transcript owned by right');
      chatStore.setState({
        currentConversationId: 'left-chat',
        conversations: [
          {
            id: 'left-chat',
            title: 'Left chat',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'right-chat',
            title: 'Right chat',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        messages: left.messages,
        turns: left.turns,
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
        _convStates: new Map([
          ['left-chat', left],
          ['right-chat', right],
        ]),
      });
    });

    const leftPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    await expect(leftPane.getByTestId('user-message')).toContainText('Transcript owned by left');
    await expect(rightPane.getByTestId('user-message')).toContainText('Transcript owned by right');

    const leftInput = leftPane.getByTestId('ai-input');
    const rightInput = rightPane.getByTestId('ai-input');
    await leftInput.fill('Draft owned by left');
    await expect(rightInput).toHaveValue('');
    await rightInput.fill('Draft owned by right');
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(leftInput).toHaveValue('Draft owned by left');
    await expect(rightInput).toHaveValue('Draft owned by right');

    await leftInput.click();
    await expect(leftPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(leftPane.getByTestId('user-message')).toContainText('Transcript owned by left');
    await expect(rightPane.getByTestId('user-message')).toContainText('Transcript owned by right');
    await expect(leftInput).toHaveValue('Draft owned by left');
    await expect(rightInput).toHaveValue('Draft owned by right');
  });

  test('a newly focused unresolved chat keeps its draft identity instead of borrowing the active chat', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'known-chat', label: 'Known chat' },
            { type: 'chat', entityId: 'fresh-unresolved-chat', label: 'Fresh chat' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });
      const knownSlice = {
        messages: [],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
      };
      const chatStore = (
        window as unknown as {
          __chatStore: {
            setState: (patch: Record<string, unknown>) => void;
          };
        }
      ).__chatStore;
      chatStore.setState({
        currentConversationId: 'known-chat',
        conversations: [
          {
            id: 'known-chat',
            title: 'Known chat',
            workspacePath: null,
            pinned: false,
            provider: null,
            model: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        messages: [],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [],
        isLoading: false,
        isStreaming: false,
        error: null,
        queuedMessages: [],
        composerDrafts: new Map(),
        _convStates: new Map([['known-chat', knownSlice]]),
      });
    });

    const knownPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const freshPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    const knownInput = knownPane.getByTestId('ai-input');
    const freshInput = freshPane.getByTestId('ai-input');
    await expect(knownInput).toHaveValue('');
    await knownInput.fill('Private draft from known chat');

    await freshInput.click();
    await expect(freshPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(freshInput).toHaveValue('');
    await freshInput.fill('Draft owned by fresh chat');
    await knownInput.click();

    await expect(knownInput).toHaveValue('Private draft from known chat');
    await freshInput.click();
    await expect(freshInput).toHaveValue('Draft owned by fresh chat');
  });
});

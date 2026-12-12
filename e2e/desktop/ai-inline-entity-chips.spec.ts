import {
  test,
  expect,
  createMockChunkedTextResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  expandAIPanel,
  getReferencesFromDB,
  assertSequenceTabLoaded,
  API_TIMEOUT,
} from './fixtures';
import type { Page } from './base-fixtures';
import type {
  ChatActions,
  ChatState,
} from '../../apps/desktop/src/features/ai/orchestration/chat-store-types';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';

interface WorkspaceStateForTest {
  folders: Array<{ name: string; path: string }>;
  selectedPath: string | null;
}

async function readWorkspaceRoot(page: Page): Promise<{ name: string; path: string }> {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __workspaceStore: { getState: () => WorkspaceStateForTest };
      }
    ).__workspaceStore.getState();
    const root = state.folders.find((folder) => folder.path === '/mock/test/workspace');
    if (!root) throw new Error('Browser AI fixture workspace root is not mounted.');
    return root;
  });
}

async function openSeededConversation(
  page: Page,
  conversationId: string,
  workspacePath: string
): Promise<void> {
  await page.evaluate(
    async ({ path, id }) => {
      const store = (
        window as unknown as {
          __chatStore: {
            getState: () => Pick<ChatState & ChatActions, 'loadConversations' | 'conversations'>;
          };
        }
      ).__chatStore;
      await store.getState().loadConversations();
      const seeded = store.getState().conversations.find((conversation) => conversation.id === id);
      if (seeded?.workspacePath !== path) {
        throw new Error('Seeded conversation did not retain its workspace.');
      }
    },
    { path: workspacePath, id: conversationId }
  );

  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('ai-history-button')).toBeVisible();
  const history = page.getByTestId('ai-history-panel');
  if (!(await history.isVisible())) await page.getByTestId('ai-history-button').click();
  await expect(history).toBeVisible();
  const conversation = page.locator(
    `[data-testid="conversation-item"][data-conversation-id="${conversationId}"]`
  );
  await expect(conversation).toBeVisible({ timeout: API_TIMEOUT });
  await conversation.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __chatStore: { getState: () => { currentConversationId: string | null } };
            }
          ).__chatStore.getState().currentConversationId
      )
    )
    .toBe(conversationId);
}

function inlineResponseChunks(rootName: string): string[] {
  const encodedRoot = encodeURIComponent(rootName);
  return [
    'Open [pUC19](',
    'dnaforge-chat://entity/sequence/',
    `${encodedRoot}/plasmids/`,
    'pUC19.gb)',
    ' and [the same target](',
    'dnaforge-chat://workspace/',
    `${encodedRoot}/plasmids/pUC19.gb).`,
  ];
}

async function installPrivateUriLeakObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const testWindow = window as unknown as {
      __e2e2302PrivateUriLeaks?: string[];
      __e2e2302PrivateUriObserver?: MutationObserver;
    };
    testWindow.__e2e2302PrivateUriLeaks = [];
    testWindow.__e2e2302PrivateUriObserver = new MutationObserver(() => {
      const visibleText = document.body.innerText;
      if (visibleText.includes('dnaforge-chat://')) {
        testWindow.__e2e2302PrivateUriLeaks?.push(visibleText);
      }
    });
    testWindow.__e2e2302PrivateUriObserver.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
}

async function readAndStopPrivateUriLeakObserver(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const testWindow = window as unknown as {
      __e2e2302PrivateUriLeaks?: string[];
      __e2e2302PrivateUriObserver?: MutationObserver;
    };
    testWindow.__e2e2302PrivateUriObserver?.disconnect();
    return testWindow.__e2e2302PrivateUriLeaks ?? [];
  });
}

async function deferInlineReferenceResolution(page: Page): Promise<void> {
  await page.evaluate(() => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const testBridge = (
      window as unknown as {
        __test: {
          waitForInlineReferenceResolution?: () => Promise<void>;
          releaseInlineReferenceResolution?: () => void;
        };
      }
    ).__test;
    testBridge.waitForInlineReferenceResolution = () => gate;
    testBridge.releaseInlineReferenceResolution = () => release?.();
  });
}

async function releaseInlineReferenceResolution(page: Page): Promise<void> {
  await page.evaluate(() => {
    const testBridge = (
      window as unknown as {
        __test: {
          waitForInlineReferenceResolution?: () => Promise<void>;
          releaseInlineReferenceResolution?: () => void;
        };
      }
    ).__test;
    testBridge.releaseInlineReferenceResolution?.();
    delete testBridge.waitForInlineReferenceResolution;
    delete testBridge.releaseInlineReferenceResolution;
  });
}

test.describe('inline entity chips', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('@evidence streams one extension-free entity chip with Open and Reveal', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const root = await readWorkspaceRoot(desktopPage);
    await installPrivateUriLeakObserver(desktopPage);
    await deferInlineReferenceResolution(desktopPage);
    mockLLM.setNextResponses([createMockChunkedTextResponse(inlineResponseChunks(root.name))]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show pUC19 and where it lives.');
    await expect(desktopPage.getByText(/and the same target/)).toBeVisible({
      timeout: API_TIMEOUT,
    });
    await expect(desktopPage.locator('[data-testid^="ref-chip-"]')).toHaveCount(0);
    await releaseInlineReferenceResolution(desktopPage);
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    const assistant = desktopPage.getByTestId('assistant-message').last();
    const entityChip = assistant.locator('[data-testid^="ref-chip-"]');
    await expect(entityChip).toHaveCount(1, { timeout: API_TIMEOUT });
    await expect(entityChip).toHaveText('pUC19');
    await expect(entityChip.locator('svg')).toHaveCount(1);
    await expect(assistant.locator('[data-testid^="inline-workspace-chip-"]')).toHaveCount(0);
    await expect(assistant).not.toContainText('dnaforge-chat://');
    expect(await readAndStopPrivateUriLeakObserver(desktopPage)).toEqual([]);
    expect(mockLLM.getToolCallsMade()).toEqual([]);
    await expect(desktopPage.locator('[data-tool-name="create_reference"]')).toHaveCount(0);

    const references = await getReferencesFromDB(desktopPage);
    expect(
      references.filter((reference) => reference.locator === `git://${root.name}/plasmids/pUC19.gb`)
    ).toHaveLength(1);

    const filesSidebar = desktopPage.getByTestId('files-sidebar');
    if (await filesSidebar.isVisible()) await desktopPage.getByTestId('files-button').click();
    await expect(filesSidebar).toBeHidden();
    await entityChip.click({ button: 'right' });
    await expect(desktopPage.getByRole('menuitem', { name: 'Open' })).toBeVisible();
    await desktopPage.getByRole('menuitem', { name: 'Show in Explorer' }).click();
    await expect(filesSidebar).toBeVisible();
    await expect(
      filesSidebar.locator(`[data-entry-path="${root.path}/plasmids/pUC19.gb"]`)
    ).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() =>
        desktopPage.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState: () => WorkspaceStateForTest };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(`${root.path}/plasmids/pUC19.gb`);

    await entityChip.click();
    await expect(canvas.getTabByLabel('pUC19')).toBeVisible({ timeout: API_TIMEOUT });
    await assertSequenceTabLoaded(desktopPage);
  });

  test('replays a legacy saved origin instead of a same-named mounted replacement', async ({
    desktopPage,
  }) => {
    const originalRoot = await readWorkspaceRoot(desktopPage);
    const conversationId = 'e2e2302-l2-legacy-origin';
    const referenceId = '00000000-0000-4000-8000-000000002302';
    await desktopPage.evaluate(
      async (input) => {
        const mockUtils = window.__mockUtils;
        if (!mockUtils) throw new Error('Browser mock utilities are unavailable.');
        await mockUtils.seedLegacyReferenceConversation(input);
      },
      {
        conversationId,
        title: 'Legacy pUC19 reference',
        workspacePath: originalRoot.path,
        messageId: 'e2e2302-l2-legacy-message',
        referenceId,
        displayLabel: 'pUC19.gb',
        locator: `git://${originalRoot.name}/plasmids/pUC19.gb`,
        workspaceScope: `folders:${JSON.stringify([originalRoot.path])}`,
      }
    );
    await openSeededConversation(desktopPage, conversationId, originalRoot.path);

    const replacementRoot = '/mock/test/replacement/workspace';
    await desktopPage.evaluate(
      async ({ oldPath, newPath, name }) => {
        await (
          window as unknown as {
            __test: {
              setCompatibilityWorkspacePathForTest: (path: string) => Promise<void>;
            };
          }
        ).__test.setCompatibilityWorkspacePathForTest(newPath);
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
        );
        const workspace = (
          window as unknown as {
            __workspaceStore: {
              getState: () => {
                addFolder: (path: string, name?: string) => void;
                removeFolder: (path: string) => void;
              };
            };
          }
        ).__workspaceStore.getState();
        workspace.addFolder(newPath, name);
        workspace.removeFolder(oldPath);
      },
      { oldPath: originalRoot.path, newPath: replacementRoot, name: originalRoot.name }
    );

    const replayedChip = desktopPage.getByTestId(`ref-chip-${referenceId}`);
    await expect(replayedChip).toBeVisible({ timeout: API_TIMEOUT });
    await replayedChip.click();
    await assertSequenceTabLoaded(desktopPage);
    const openedDocumentIds = await desktopPage.evaluate(() => {
      const canvas = (
        window as unknown as {
          __test: {
            getCanvasStore: () => {
              panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
            };
          };
        }
      ).__test.getCanvasStore();
      return Object.values(canvas.panels).flatMap((panel) =>
        panel.tabs.filter((tab) => tab.type === 'sequence').map((tab) => tab.entityId)
      );
    });
    const sourceIds = await desktopPage.evaluate(
      async ({ original, replacement }) => {
        const resolve = window.__test!.resolveSequenceDocumentIdForSource;
        return { original: await resolve(original), replacement: await resolve(replacement) };
      },
      {
        original: `${originalRoot.path}/plasmids/pUC19.gb`,
        replacement: `${replacementRoot}/plasmids/pUC19.gb`,
      }
    );
    expect(sourceIds.original).toBeTruthy();
    expect(openedDocumentIds).toEqual([sourceIds.original]);
    expect(openedDocumentIds).not.toContain(sourceIds.replacement);
    await expect(
      desktopPage.getByText(/no longer available in the current workspace/i)
    ).toHaveCount(0);
    const backfilled = await getReferencesFromDB(desktopPage);
    expect(backfilled.find((reference) => reference.id === referenceId)).toMatchObject({
      workspace_root_path: originalRoot.path,
    });
  });

  test('fails closed with extension-free truthful copy when a legacy origin is unrecoverable', async ({
    desktopPage,
  }) => {
    const root = await readWorkspaceRoot(desktopPage);
    const conversationId = 'e2e2302-l2-unrecoverable-origin';
    const referenceId = '00000000-0000-4000-8000-000000002303';
    await desktopPage.evaluate(
      async (input) => {
        const mockUtils = window.__mockUtils;
        if (!mockUtils) throw new Error('Browser mock utilities are unavailable.');
        await mockUtils.seedLegacyReferenceConversation(input);
      },
      {
        conversationId,
        title: 'Unrecoverable pUC19 reference',
        workspacePath: root.path,
        messageId: 'e2e2302-l2-unrecoverable-message',
        referenceId,
        displayLabel: 'pUC19.gb',
        locator: `git://${root.name}/plasmids/pUC19.gb`,
        workspaceScope: 'folders:[]',
      }
    );
    await openSeededConversation(desktopPage, conversationId, root.path);

    await desktopPage.getByTestId(`ref-chip-${referenceId}`).click();
    await expect(
      desktopPage.getByText('DNAForge can’t recover the saved location for “pUC19”.')
    ).toBeVisible({ timeout: API_TIMEOUT });
    await expect(desktopPage.getByText(/pUC19\.gb.*saved location/i)).toHaveCount(0);
    const sequenceTabs = await desktopPage.evaluate(() => {
      const canvas = (
        window as unknown as {
          __test: {
            getCanvasStore: () => {
              panels: Record<string, { tabs: Array<{ type: string }> }>;
            };
          };
        }
      ).__test.getCanvasStore();
      return Object.values(canvas.panels).flatMap((panel) =>
        panel.tabs.filter((tab) => tab.type === 'sequence')
      ).length;
    });
    expect(sequenceTabs).toBe(0);
  });

  test('@evidence compares one fixed shared chip system in notebook and chat', async ({
    desktopPage,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyDevScenarioPreset === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios?.applyDevScenarioPreset?.('inline-entity-chips');
    });

    const notebookChip = desktopPage.getByTestId('mention-chip').filter({ hasText: 'pUC19' });
    const primerChip = desktopPage.getByTestId('mention-chip').filter({ hasText: 'F2 forward' });
    const chatChip = desktopPage.locator('[data-testid^="ref-chip-"]').first();
    await expect(desktopPage.getByTestId('entity-reference-style-lab')).toHaveCount(0);
    await expect(notebookChip).toBeVisible();
    await expect(chatChip).toBeVisible();
    await expect(notebookChip).toHaveText('pUC19');
    await expect(primerChip).toHaveText('F2 forward');
    await expect(chatChip).toHaveText('pUC19');
    await expect(notebookChip).not.toContainText('.gb');
    await expect(chatChip).not.toContainText('.gb');
    await expect(notebookChip.locator('svg')).toHaveCount(1);
    await expect(primerChip.locator('svg line')).toHaveCount(1);
    await expect(primerChip.locator('svg polygon[points="12,8 21,13.5 12,13.5"]')).toHaveCount(1);
    await expect(primerChip).toHaveAttribute('aria-label', 'F2 forward, Primer');
    await expect(chatChip.locator('svg')).toHaveCount(1);
    await expect(notebookChip).not.toHaveAttribute('data-entity-reference-style');
    await expect(chatChip).not.toHaveAttribute('data-entity-reference-style');

    await notebookChip.hover();
    await expect(desktopPage.getByTestId('mention-chip-detail')).toHaveText('pUC19 · Sequence');
    await primerChip.hover();
    await expect(desktopPage.getByTestId('mention-chip-detail')).toHaveText('F2 forward · Primer');
    await expect(desktopPage.getByTestId('mention-chip-detail')).not.toContainText(
      /workspace|scope|database|unresolved/i
    );
    await chatChip.hover();
    await expect(desktopPage.locator('[data-testid^="ref-tooltip-"]').first()).toHaveText(
      'pUC19 · Sequence'
    );

    const semanticColors = await desktopPage.evaluate(() => {
      const notebook = document.querySelector<HTMLElement>('[data-testid="mention-chip"]');
      const chat = document.querySelector<HTMLElement>('[data-testid^="ref-chip-"]');
      const code = document.querySelector<HTMLElement>('[data-testid="chat-main-column"] code');
      const codeBlock = document.querySelector<HTMLElement>('[data-testid="chat-main-column"] pre');
      const link = document.querySelector<HTMLElement>('[data-testid="chat-main-column"] a');
      if (!notebook || !chat || !code || !codeBlock || !link) {
        throw new Error('Style lab surface is incomplete.');
      }
      const notebookStyle = getComputedStyle(notebook);
      const chatStyle = getComputedStyle(chat);
      const codeStyle = getComputedStyle(code);
      const linkStyle = getComputedStyle(link);
      return {
        notebookLabel: notebookStyle.color,
        chatLabel: chatStyle.color,
        codeLabel: codeStyle.color,
        linkDecoration: linkStyle.textDecorationLine,
        chipDecoration: chatStyle.textDecorationLine,
        chipRadius: Number.parseFloat(chatStyle.borderRadius),
        chatBackground: chatStyle.backgroundColor,
        codeBackground: codeStyle.backgroundColor,
        codeBlockBackground: getComputedStyle(codeBlock).backgroundColor,
      };
    });
    expect(semanticColors.notebookLabel).toBe(semanticColors.chatLabel);
    expect(semanticColors.codeLabel).not.toBe(semanticColors.chatLabel);
    expect(semanticColors.linkDecoration).toContain('underline');
    expect(semanticColors.chipDecoration).not.toContain('underline');
    expect(semanticColors.chipRadius).toBeGreaterThanOrEqual(5);
    expect(semanticColors.codeBackground).not.toBe(semanticColors.chatBackground);
    expect(semanticColors.codeBlockBackground).not.toBe(semanticColors.chatBackground);

    await notebookChip.click({ button: 'right' });
    await expect(desktopPage.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
    await desktopPage.keyboard.press('Escape');
    await chatChip.click({ button: 'right' });
    await expect(desktopPage.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
  });

  test('@evidence rehydrates a persisted sequence package with the sequence icon', async ({
    desktopPage,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyDevScenarioPreset === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios?.applyDevScenarioPreset?.('inline-entity-chips');
    });
    const root = await desktopPage.evaluate(() => {
      const state = (
        window as unknown as {
          __workspaceStore: { getState: () => WorkspaceStateForTest };
        }
      ).__workspaceStore.getState();
      const mounted = state.folders.find((folder) => folder.name === 'e2e2302-inline-chips');
      if (!mounted) throw new Error('E2E-2302 fixture root is not mounted.');
      return mounted;
    });

    await desktopPage.evaluate((rootName) => {
      type StoredMessage = {
        id: string;
        role: 'assistant';
        content: string;
        createdAt: number;
      };
      type StoredConversationState = {
        messages: StoredMessage[];
      };
      type ChatState = {
        currentConversationId: string | null;
        messages: StoredMessage[];
        _convStates: Map<string, StoredConversationState>;
      };
      const chatStore = (
        window as unknown as {
          __chatStore: {
            getState: () => ChatState;
            setState: (next: Partial<ChatState>) => void;
          };
        }
      ).__chatStore;
      const state = chatStore.getState();
      const conversationId = state.currentConversationId;
      if (!conversationId) throw new Error('E2E-2302 fixture conversation is not active.');
      const persistedMessage: StoredMessage = {
        id: 'persisted-workspace-directory',
        role: 'assistant',
        content: `[pUC19](dnaforge-chat://workspace/${encodeURIComponent(rootName)}/pUC19)`,
        createdAt: Date.now(),
      };
      const messages = [...state.messages, persistedMessage];
      const convStates = new Map(state._convStates);
      const current = convStates.get(conversationId);
      if (!current) throw new Error('E2E-2302 fixture conversation state is missing.');
      convStates.set(conversationId, { ...current, messages });
      chatStore.setState({ messages, _convStates: convStates });
    }, root.name);

    const workspaceChip = desktopPage.locator('[data-testid^="inline-workspace-chip-"]').last();
    await expect(workspaceChip).toBeVisible();
    await expect(workspaceChip).toHaveAttribute('data-entity-type', 'sequence');
    await expect(workspaceChip.locator('svg')).toHaveCount(1);
    await workspaceChip.hover();
    await expect(desktopPage.getByTestId('entity-reference-chip-detail')).toHaveText(
      'pUC19 · Sequence'
    );
    await expect(desktopPage.getByTestId('entity-reference-chip-detail')).not.toContainText(
      /workspace only|workspace scope|local.only|database|sqlite|git:\/\/|\.gb/i
    );
    await workspaceChip.click({ button: 'right' });
    await expect(desktopPage.getByRole('menuitem')).toHaveText(['Show in Explorer']);
  });

  test('@tripwire: inline pUC19 chip opens a painted sequence viewer', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const root = await readWorkspaceRoot(desktopPage);
    mockLLM.setNextResponses([
      createMockChunkedTextResponse([
        'Open [pUC19](',
        `dnaforge-chat://entity/sequence/${encodeURIComponent(root.name)}/plasmids/pUC19.gb).`,
      ]),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open pUC19.');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await desktopPage
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]')
      .click();
    await expect(canvas.getTabByLabel('pUC19')).toBeVisible({ timeout: API_TIMEOUT });
    await assertSequenceTabLoaded(desktopPage);
    await desktopPage.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
    await assertCanvasHasContent(desktopPage, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    });
  });
});

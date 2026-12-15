import type { useChatStore } from '../../apps/desktop/src/features/ai/hooks/useChat';
import type { useAISettingsStore } from '../../apps/desktop/src/features/ai/settings';
import { expect, test } from './scenario-fixtures';

const CONVERSATION_ID = 'ask-ai-popup-toolbar-layout';

for (const hasMessages of [false, true]) {
  test(`Ask AI keeps every toolbar control on one row in ${hasMessages ? 'existing' : 'empty'} conversations`, async ({
    desktopPage,
    applyScenario,
  }) => {
    const errors: string[] = [];
    const modelRequests: string[] = [];
    desktopPage.on('pageerror', (error) => errors.push(error.message));
    desktopPage.on('request', (request) => {
      if (/\/(?:messages|chat\/completions|responses)(?:\?|$)/.test(request.url())) {
        modelRequests.push(request.url());
      }
    });
    await applyScenario({
      workspace: {
        folders: [{ path: '/workspace', name: 'workspace' }],
        selectedPath: '/workspace',
      },
      chat: {
        conversationId: CONVERSATION_ID,
        provider: 'openai',
        model: 'gpt-5.5',
        messages: hasMessages
          ? [
              { id: 'question', role: 'user', content: 'Inspect this sequence.', createdAt: 1 },
              { id: 'answer', role: 'assistant', content: 'Ready for a follow-up.', createdAt: 2 },
            ]
          : [],
      },
    });
    await desktopPage.evaluate((conversationId) => {
      const stores = window as unknown as {
        __chatStore: typeof useChatStore;
        __aiSettingsStore: typeof useAISettingsStore;
      };
      const settings = stores.__aiSettingsStore;
      const models = [
        {
          id: 'gpt-5.5',
          displayName: 'A long advertised model name for layout coverage',
          reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const,
          defaultReasoningEffort: 'high' as const,
          serviceTiers: [{ id: 'fast', label: 'Fast' }],
          isDefault: true,
        },
      ].map((model) => ({ ...model, reasoningEfforts: [...model.reasoningEfforts] }));
      const detection = {
        cli: 'installed' as const,
        path: '/fixture/bin/agent',
        auth: 'authenticated' as const,
        defaultModel: 'gpt-5.5',
        models,
      };
      const catalog = {
        status: 'complete' as const,
        executablePath: '/fixture/bin/agent',
        observedModelCount: models.length,
        error: null,
      };
      const agentDetection: NonNullable<ReturnType<typeof settings.getState>['agentDetection']> = {
        codex: {
          ...detection,
          authMode: 'chatgpt',
          authFilePresent: true,
          modelCatalog: { ...catalog, source: 'codex-app-server' },
        },
        claudeCode: {
          ...detection,
          keychainEntryPresent: true,
          credentialsFilePresent: null,
          modelCatalog: { ...catalog, source: 'claude-sdk-initialization' },
        },
        grok: {
          ...detection,
          modelCatalog: { ...catalog, source: 'grok-acp-initialization' },
        },
      };
      settings.setState({
        agentDetection,
        refreshAgentDetection: async () => agentDetection,
        providerStatuses: {
          ...settings.getState().providerStatuses,
          openai: { isConfigured: true },
        },
        providerModels: {
          ...settings.getState().providerModels,
          openai: {
            models: ['gpt-5.5', 'a-long-advertised-direct-api-model-name'],
            fetchStatus: 'success',
            fetchError: null,
          },
        },
      });
      stores.__chatStore.getState().setAskAiInlineChat({
        conversationId,
        workspacePath: '/workspace',
        anchor: { x: window.innerWidth - 20, y: 60 },
      });
    }, CONVERSATION_ID);

    const popup = desktopPage.getByTestId('ask-ai-inline-chat');
    await expect(popup).toBeVisible();
    const handle = await popup.getByTestId('ask-ai-inline-resize').boundingBox();
    if (!handle) throw new Error('Ask AI resize grip has no layout box');
    await desktopPage.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(handle.x - 900, handle.y - 600, { steps: 8 });
    await desktopPage.mouse.up();
    await expect.poll(async () => Math.round((await popup.boundingBox())?.width ?? 0)).toBe(720);

    for (const transport of ['codex-sdk', 'claude-agent-sdk', 'grok-acp', null] as const) {
      await desktopPage.evaluate((transport) => {
        const settings = (window as unknown as { __aiSettingsStore: typeof useAISettingsStore })
          .__aiSettingsStore;
        settings.setState({
          assistantRoute: transport
            ? { kind: 'cli', transport, permissionMode: 'native-cli' }
            : { kind: 'provider', provider: 'openai', model: 'gpt-5.5' },
          agentTransport: transport,
        });
      }, transport);
      await expect(
        popup.getByTestId(transport ? 'chat-cli-model-select' : 'chat-model-version-select')
      ).toBeVisible();
      await expect(popup.getByTestId('chat-attach-button')).toBeVisible();
      await expect(popup.getByTestId('chat-send-button')).toBeVisible();
      if (transport && transport !== 'grok-acp') {
        await expect(popup.getByTestId('chat-cli-secondary-options')).toBeVisible();
        await expect(popup.getByTestId('chat-cli-effort-select')).toBeVisible();
        await expect(popup.getByTestId('chat-cli-secondary-options')).toBeVisible();
      }
      await expect
        .poll(
          async () =>
            popup.getByTestId('chat-composer-toolbar').evaluate((toolbar) => {
              const bounds = toolbar.getBoundingClientRect();
              const buttons = Array.from(toolbar.querySelectorAll('button'))
                .filter((button) => button.getClientRects().length > 0)
                .map((button) => button.getBoundingClientRect());
              const centers = buttons.map((button) => button.top + button.height / 2);
              return {
                oneRow: Math.max(...centers) - Math.min(...centers) <= 1,
                contained: buttons.every(
                  (button) => button.left >= bounds.left && button.right <= bounds.right
                ),
                noOverflow: toolbar.scrollWidth <= toolbar.clientWidth,
                normalButtonHeight: buttons.every((button) => button.height >= 28),
              };
            }),
          { message: `Toolbar geometry for ${transport ?? 'Direct API'}` }
        )
        .toEqual({
          oneRow: true,
          contained: true,
          noOverflow: true,
          normalButtonHeight: true,
        });
    }
    await desktopPage.setViewportSize({ width: 800, height: 700 });
    await expect.poll(async () => Math.round((await popup.boundingBox())?.width ?? 0)).toBe(720);
    await expect
      .poll(async () => {
        const box = await popup.boundingBox();
        return box ? box.x + box.width : Infinity;
      })
      .toBeLessThanOrEqual(788);
    await expect(popup.getByTestId('ai-error')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(modelRequests).toEqual([]);
  });
}

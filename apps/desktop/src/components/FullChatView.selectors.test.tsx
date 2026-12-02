import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

const { mockFormattedMessage, realChatStore, mockAISettingsState } = vi.hoisted(() => {
  const formattedSpy = vi.fn(({ content }: { content: string }) => <span>{content}</span>);
  const aiSettings = {
    assistantRoute: { kind: 'provider' as const, provider: 'openai', model: 'gpt-4o' },
    isConfigured: true,
    provider: 'openai',
    model: 'gpt-4o',
    agentTransport: null,
    agentDetection: null,
    providerStatuses: {
      anthropic: { isConfigured: false },
      openai: { isConfigured: true },
      google: { isConfigured: false },
      xai: { isConfigured: false },
      deepseek: { isConfigured: false },
    },
    providerModels: {
      anthropic: { models: [] },
      openai: { models: ['gpt-4o'] },
      google: { models: [] },
      xai: { models: [] },
      deepseek: { models: [] },
    },
    cliModelSettings: {
      'codex-sdk': { model: null, reasoningEffort: null, serviceTier: null, personality: null },
      'claude-agent-sdk': {
        model: null,
        reasoningEffort: null,
        serviceTier: null,
        personality: null,
      },
      'grok-acp': { model: null, reasoningEffort: null, serviceTier: null, personality: null },
    },
    setAssistantRoute: vi.fn().mockResolvedValue(undefined),
    setModel: vi.fn().mockResolvedValue(undefined),
    setCliModel: vi.fn().mockResolvedValue(undefined),
    setCliReasoningEffort: vi.fn().mockResolvedValue(undefined),
    setCliServiceTier: vi.fn().mockResolvedValue(undefined),
    setCliPersonality: vi.fn().mockResolvedValue(undefined),
    refreshProviderStatuses: vi.fn().mockResolvedValue(undefined),
    refreshAgentDetection: vi.fn().mockResolvedValue(null),
    setApiKey: vi.fn().mockResolvedValue(undefined),
    agentPermissions: {},
    permissionCatalog: {
      defaults: { claude: 'default', grok: 'default', codex: ':read-only' },
      options: {
        claude: [{ value: 'default', label: 'default' }],
        grok: [{ value: 'default', label: 'default' }],
        codex: [{ value: ':read-only', label: 'Read Only' }],
      },
    },
    loadPermissionCatalog: vi.fn().mockResolvedValue(undefined),
    setAgentPermissions: vi.fn().mockResolvedValue(undefined),
  };
  return {
    mockFormattedMessage: formattedSpy,
    realChatStore: {
      current: null as ReturnType<typeof create<Record<string, unknown>>> | null,
    },
    mockAISettingsState: aiSettings,
  };
});

const EMPTY_CONV_STATE = {
  messages: [],
  turns: {},
  activeTurnId: null,
  streamingBlocks: [],
  isLoading: false,
  isStreaming: false,
  error: null,
  queuedMessages: [],
};

const useTestChatStore = create<Record<string, unknown>>(() => ({
  messages: [],
  turns: {},
  activeTurnId: null,
  conversations: [],
  conversationHistoryRead: { status: 'ready', hasLoaded: true },
  currentConversationId: 'conv-active',
  isLoading: false,
  isStreaming: false,
  error: null,
  queuedMessages: [],
  pendingMessage: null,
  pendingDraft: null,
  composerDrafts: new Map(),
  streamingBlocks: [],
  _convStates: new Map(),
  sendMessage: vi.fn(),
  advanceQueueThrough: vi.fn(),
  newConversation: vi.fn(),
  switchConversation: vi.fn(),
  hydrateConversation: vi.fn(),
  deleteConversation: vi.fn(),
  togglePin: vi.fn(),
  renameConversation: vi.fn(),
  stopGeneration: vi.fn(),
  loadConversations: vi.fn().mockResolvedValue(undefined),
  setPendingMessage: vi.fn(),
  setPendingDraft: vi.fn(),
  setComposerDraft: vi.fn(),
  setError: vi.fn(),
}));
realChatStore.current = useTestChatStore;

vi.mock('../features/ai/hooks/useChat', () => {
  const useChatStore = (selector?: (state: Record<string, unknown>) => unknown) =>
    useTestChatStore(selector as never);
  useChatStore.getState = () => useTestChatStore.getState();
  useChatStore.setState = (...args: Parameters<typeof useTestChatStore.setState>) =>
    useTestChatStore.setState(...args);
  return {
    useChatStore,
    EMPTY_CONV_STATE,
  };
});

vi.mock('../features/ai/settings', () => ({
  DEFAULT_CLI_REASONING_EFFORTS: {
    'codex-sdk': 'high',
    'claude-agent-sdk': 'high',
    'grok-acp': 'high',
  },
  useAISettingsStore: vi.fn(() => mockAISettingsState),
}));

vi.mock('../platform', () => ({
  platform: vi.fn(() => ({
    dialog: { open: vi.fn() },
    fs: { stat: vi.fn(), readTextFile: vi.fn(), resolveInlineReferenceTarget: vi.fn() },
    agentSdk: { authenticate: vi.fn(), onAuthEvent: vi.fn(() => vi.fn()) },
    agentCapabilities: { discover: vi.fn(), resolve: vi.fn(), forkConversation: vi.fn() },
  })),
}));

vi.mock('../db/entity-references', () => ({
  createEntityReference: vi.fn(),
  getEntityReferencesByIds: vi.fn().mockResolvedValue([]),
  setEntityReferenceWorkspaceRootPathIfMissing: vi.fn().mockResolvedValue(null),
}));

vi.mock('../db', () => ({
  getMessageReferences: vi.fn().mockResolvedValue([]),
  getMessageReferencesForMessages: vi.fn().mockResolvedValue(new Map()),
}));

vi.mock('../features/ai/references/navigate', () => ({
  navigateToReference: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../commands', () => ({
  COMMAND_IDS: {
    workspaceRevealPath: 'workspace.revealPath',
    chatPrevious: 'chat.previous',
    chatNext: 'chat.next',
  },
  useCommandRegistry: () => ({ dispatchCommand: vi.fn() }),
}));

vi.mock('./chat', async () => ({
  ChatPermissionPickers: () => null,
  CopyButton: () => null,
  CopyThreadButton: () => null,
  sanitizeAssistantArtifactMetadata: (s: string) => s,
  ThinkingLabel: () => <span>Thinking</span>,
  StreamingCursor: () => <span data-testid="streaming-cursor" />,
  FilePill: ({ file }: { file: { name: string } }) => <span>{file.name}</span>,
  FormattedMessage: (props: { content: string; streaming?: boolean }) =>
    mockFormattedMessage(props),
  formatTimeAgo: () => 'now',
  ToolResultDisplay: () => null,
}));

const { FullChatView } = await import('./FullChatView');

describe('FullChatView selector isolation', () => {
  beforeEach(() => {
    mockFormattedMessage.mockClear();
    useTestChatStore.setState({
      messages: [
        { id: 'msg-user-1', role: 'user', content: 'Hello persisted message', createdAt: 1 },
      ],
      turns: {},
      activeTurnId: null,
      conversations: [
        {
          id: 'conv-active',
          title: 'Active',
          workspacePath: '/workspace',
          pinned: false,
          provider: 'openai',
          model: 'gpt-4o',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      currentConversationId: 'conv-active',
      isLoading: true,
      isStreaming: true,
      error: null,
      queuedMessages: [],
      streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1' }],
      _convStates: new Map([
        [
          'conv-active',
          {
            messages: [
              { id: 'msg-user-1', role: 'user', content: 'Hello persisted message', createdAt: 1 },
            ],
            turns: {},
            activeTurnId: null,
            streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1' }],
            isLoading: true,
            isStreaming: true,
            error: null,
            queuedMessages: [],
          },
        ],
      ]),
    });
  });

  it('does not re-render persisted transcript messages on streaming token chunks or background conversation updates', () => {
    render(<FullChatView workspacePath="/workspace" conversationId="conv-active" />);

    expect(screen.getByText('Hello persisted message')).toBeInTheDocument();
    expect(screen.getByText('Token 1')).toBeInTheDocument();
    mockFormattedMessage.mockClear();

    act(() => {
      const prevMap = useTestChatStore.getState()._convStates as Map<
        string,
        Record<string, unknown>
      >;
      const active = prevMap.get('conv-active')!;
      const nextMap = new Map(prevMap);
      nextMap.set('conv-active', {
        ...active,
        streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1 Token 2' }],
      });
      useTestChatStore.setState({
        streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1 Token 2' }],
        _convStates: nextMap,
      });
    });

    expect(screen.getByText('Token 1 Token 2')).toBeInTheDocument();
    const persistedRendersAfterToken = mockFormattedMessage.mock.calls.filter(
      ([props]) => !(props as { streaming?: boolean }).streaming
    );
    const streamingRendersAfterToken = mockFormattedMessage.mock.calls.filter(
      ([props]) => (props as { streaming?: boolean }).streaming
    );
    expect(persistedRendersAfterToken).toHaveLength(0);
    expect(streamingRendersAfterToken).toHaveLength(1);

    mockFormattedMessage.mockClear();

    act(() => {
      const prevMap = useTestChatStore.getState()._convStates as Map<
        string,
        Record<string, unknown>
      >;
      const nextMap = new Map(prevMap);
      nextMap.set('conv-background', {
        messages: [{ id: 'bg-1', role: 'user', content: 'Background msg', createdAt: 2 }],
        turns: {},
        activeTurnId: null,
        streamingBlocks: [{ type: 'text', id: 'bg-stream', content: 'Background token' }],
        isLoading: true,
        isStreaming: true,
        error: null,
        queuedMessages: [],
      });
      useTestChatStore.setState({ _convStates: nextMap });
    });

    expect(mockFormattedMessage).not.toHaveBeenCalled();
  });
});

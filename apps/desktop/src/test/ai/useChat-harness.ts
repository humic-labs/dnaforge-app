import { vi } from 'vitest';
import type {
  AgentSessionEventEnvelopeShape,
  AgentTraceEventShape,
} from '../../shared/agent-runtime-ipc';

const {
  mockDatabaseExecute,
  mockAgentSessionStart,
  mockAgentSessionCancel,
  mockAgentSessionOnEvent,
  mockAgentCapabilitiesResolve,
  mockConversationLedgerAppendEvent,
  mockScanWorkspaceFiles,
  mockReconcileCliWorkspaceChanges,
  mockResolveRegisteredProject,
  mockListRegisteredProjects,
} = vi.hoisted(() => ({
  mockDatabaseExecute: vi.fn(),
  mockAgentSessionStart: vi.fn(),
  mockAgentSessionCancel: vi.fn(),
  mockAgentSessionOnEvent: vi.fn(),
  mockAgentCapabilitiesResolve: vi.fn(),
  mockConversationLedgerAppendEvent: vi.fn().mockResolvedValue({ ok: true }),
  mockScanWorkspaceFiles: vi.fn(),
  mockReconcileCliWorkspaceChanges: vi.fn(),
  mockResolveRegisteredProject: vi.fn(),
  mockListRegisteredProjects: vi.fn(),
}));

const useChatConversationHarness = {
  mockDatabaseExecute,
  mockAgentSessionStart,
  mockAgentSessionCancel,
  mockAgentSessionOnEvent,
  mockAgentCapabilitiesResolve,
  mockConversationLedgerAppendEvent,
  mockScanWorkspaceFiles,
  mockReconcileCliWorkspaceChanges,
  mockResolveRegisteredProject,
  mockListRegisteredProjects,
};

export function getUseChatConversationHarness(): typeof useChatConversationHarness {
  return useChatConversationHarness;
}

export function captureSessionTrace(
  provider: AgentTraceEventShape['transport'],
  unsubscribe = vi.fn()
) {
  let listener: ((payload: AgentSessionEventEnvelopeShape) => void) | undefined;
  mockAgentSessionOnEvent.mockImplementationOnce((handler) => {
    listener = handler;
    return unsubscribe;
  });
  return (sessionId: string, event: Omit<AgentTraceEventShape, 'transport' | 'versions'>) =>
    listener?.({
      sessionId,
      provider,
      type: 'trace',
      event: { transport: provider, ...event, versions: { sdkVersion: null, cliVersion: null } },
    });
}

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  streamText: vi.fn(),
  stepCountIs: vi.fn((n: number) => `stepCountIs(${n})`),
  hasToolCall: vi.fn((name: string) => `hasToolCall(${name})`),
  tool: vi.fn((definition: unknown) => definition),
}));

vi.mock('../../features/ai/orchestration/conversation-title', () => ({
  generateCliConversationTitle: vi.fn().mockResolvedValue(null),
  generateHostedConversationTitle: vi.fn().mockResolvedValue(null),
  generateProviderConversationTitle: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../db', async () => {
  const { conversationRowFixture } = await import('../fixtures/chat-conversation');
  return {
    createConversation: vi.fn<typeof import('../../db').createConversation>(
      async (id, title, workspace_path, provider = null, model = null) =>
        conversationRowFixture({ id, title, workspace_path, provider, model })
    ),
    getConversation: vi.fn(async () => null),
    getConversations: vi.fn(async () => []),
    getConversationHistory: vi.fn(async () => []),
    getMessages: vi.fn(async () => []),
    getMessageAttachmentsForMessages: vi.fn(async () => new Map()),
    getStructuredOutputsForConversation: vi.fn(async () => new Map()),
    getChatTurns: vi.fn(async () => []),
    createChatTurnWithUserMessage: vi.fn(async () => undefined),
    commitChatTurnTerminalState: vi.fn(async () => ({ committed: true })),
    updateChatTurnStatus: vi.fn(async () => undefined),
    addMessage: vi.fn(async () => undefined),
    updateConversationRoute: vi.fn(async () => undefined),
    deleteConversation: vi.fn(async () => undefined),
    updateConversationWithResult: vi.fn(async () => ({ status: 'updated' })),
    updateConversationTitleIfUnchanged: vi.fn(async () => true),
    toggleConversationPinnedWithResult: vi.fn(async () => ({ status: 'updated', pinned: true })),
    deleteMessage: vi.fn(async () => undefined),
    getMessageReferences: vi.fn(async () => []),
    getMessageReferencesForMessages: vi.fn(async () => new Map()),
    setMessageReferences: vi.fn(async () => undefined),
  };
});

vi.mock('../../db/entity-references', () => ({
  getEntityReference: vi.fn().mockResolvedValue(null),
  getEntityReferencesByIds: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../features/ai/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features/ai/providers')>();
  return {
    ...actual,
    createModel: vi.fn().mockReturnValue({ modelId: 'mock-model' }),
  };
});

vi.mock('../../features/ai/permission-catalog', () => ({
  readPermissionCatalog: vi.fn().mockResolvedValue({
    defaults: { claude: 'default', grok: 'default', codex: ':read-only' },
    options: {
      claude: [{ value: 'default', label: 'default' }],
      grok: [{ value: 'default', label: 'default' }],
      codex: [
        { value: ':read-only', label: 'Read Only' },
        { value: ':workspace', label: 'Default' },
        { value: ':danger-full-access', label: 'Full Access' },
      ],
    },
  }),
}));

vi.mock('../../features/ai/settings', () => ({
  DEFAULT_CLI_REASONING_EFFORTS: {
    'codex-sdk': 'high',
    'claude-agent-sdk': 'high',
    'grok-acp': 'high',
  },
  useAISettingsStore: {
    getState: vi.fn().mockReturnValue({
      assistantRoute: {
        kind: 'provider',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
      },
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      agentTransport: null,
      isConfigured: true,
      providerStatuses: {
        anthropic: { isConfigured: true },
        openai: { isConfigured: true },
      },
      getApiKey: vi.fn().mockResolvedValue('sk-test-key'),
    }),
  },
}));

vi.mock('../../platform', () => ({
  platform: vi.fn(() => ({
    db: { execute: mockDatabaseExecute },
    workspace: {
      resolveRegisteredProject: mockResolveRegisteredProject,
      listRegisteredProjects: mockListRegisteredProjects,
    },
    path: { appDataDir: async () => '/app-data' },
    administration: {
      onChanged: vi.fn(() => () => {}),
      execute: vi.fn(async () => ({
        kind: 'settings',
        stateChanged: false,
        snapshot: {
          ownerId: 'chat-test',
          generation: 0,
          revision: 'chat-test:0',
          values: {
            theme: 'light',
            displayZoom: 1,
            assemblyColorScheme: 'tailwind',
            webglPerformance: 'auto',
            rememberedAgentPreferences: '',
          },
          adopted: [],
          persistence: 'saved',
          unsavedKeys: [],
        },
      })),
    },
    agentSession: {
      start: mockAgentSessionStart,
      cancel: mockAgentSessionCancel,
      onEvent: mockAgentSessionOnEvent,
    },
    agentCapabilities: {
      resolve: mockAgentCapabilitiesResolve,
    },
    conversationLedger: {
      appendEvent: mockConversationLedgerAppendEvent,
      unlinkConversation: vi.fn().mockResolvedValue({ ok: true }),
    },
  })),
}));

vi.mock('../../features/ai/cli-workspace-reconcile', () => ({
  scanWorkspaceFiles: mockScanWorkspaceFiles,
  reconcileCliWorkspaceChanges: mockReconcileCliWorkspaceChanges,
}));

export const { streamText } = await import('ai');
export const db = await import('../../db');
export const { getEntityReferencesByIds } = await import('../../db/entity-references');
export const { createModel } = await import('../../features/ai/providers');
export const { useAISettingsStore } = await import('../../features/ai/settings');
export const { decodeAgentActivityMessage } =
  await import('../../features/ai/agent-activity-message');
export const { useChatStore } = await import('../../features/ai/hooks/useChat');
const { createEmptyConversationState, createEmptyChatState } =
  await import('../../features/ai/orchestration/chat-store-types');
export { createEmptyConversationState };
export const { markChatConversationDeleted, resetDeletedChatConversationsForTests } =
  await import('../../features/ai/orchestration/chat-runtime');
export const { useStructure3dStore } = await import('../../features/page/embeds/structure3d/store');
export const { useWorkspaceStore } = await import('../../stores/workspaceStore');

function decodePromptXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function promptDataFenceRecords(
  text: string,
  prefix: string
): Array<Record<string, unknown>> {
  const pattern = new RegExp(
    `<${prefix}-([A-Za-z0-9]+) trust="untrusted-data">([\\s\\S]*?)<\\/${prefix}-\\1>`,
    'g'
  );
  return Array.from(
    text.matchAll(pattern),
    (match) => JSON.parse(decodePromptXml(match[2])) as Record<string, unknown>
  );
}

export function selectionFenceRecords(text: string): Array<Record<string, unknown>> {
  return promptDataFenceRecords(text, 'wp-sel');
}

export function cliConversationMessages(prompt: string): Array<{ role: string; content: string }> {
  const record = promptDataFenceRecords(prompt, 'wp-conversation')[0];
  if (!record) throw new Error('Expected a wp-conversation prompt fence');
  const current = prompt.match(
    /<wp-current-user-request-([A-Za-z0-9]+) role="user">([\s\S]*?)<\/wp-current-user-request-\1>/
  );
  const activeRequest = current ? JSON.parse(decodePromptXml(current[2])) : null;
  return [
    ...(record.messages as Array<{ role: string; content: string }>),
    ...(activeRequest ? [activeRequest] : []),
  ];
}

type SettingsState = ReturnType<typeof useAISettingsStore.getState>;

export function configuredAnthropicSettings(
  assistantRoute: SettingsState['assistantRoute'],
  getApiKey: SettingsState['getApiKey'],
  agentTransport: SettingsState['agentTransport'] = null
) {
  return {
    assistantRoute,
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    agentTransport,
    isConfigured: true,
    providerStatuses: { anthropic: { isConfigured: true }, openai: { isConfigured: true } },
    getApiKey,
  };
}

export { mockTextStream } from './mock-text-stream';

export function mockErrorStream(error: unknown) {
  return {
    fullStream: {
      [Symbol.asyncIterator]: () => ({
        async next() {
          throw error;
        },
      }),
    },
    textStream: {
      [Symbol.asyncIterator]: () => ({
        async next() {
          throw error;
        },
      }),
    },
    text: Promise.resolve(''),
    toolCalls: Promise.resolve([]),
    toolResults: Promise.resolve([]),
    steps: Promise.resolve([]),
    finishReason: Promise.resolve('error' as const),
    usage: Promise.resolve({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }),
    response: Promise.resolve({ messages: [] }),
  };
}

export function resetUseChatConversationHarness(): void {
  vi.clearAllMocks();
  resetDeletedChatConversationsForTests();
  let uuidSuffix = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () =>
      `00000000-0000-0000-0000-${(uuidSuffix++).toString(16).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`
  );

  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 0)
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  useChatStore.setState(createEmptyChatState());
  useWorkspaceStore.setState({
    folders: [],
    lastRemovedFolderPath: null,
    expandedPaths: new Set(),
  });
  const registeredProjects = [
    { path: '/workspace', name: 'Registered workspace', addedAt: 1, pinned: false },
  ];
  mockListRegisteredProjects.mockReset().mockResolvedValue(registeredProjects);
  mockResolveRegisteredProject
    .mockReset()
    .mockImplementation(
      async (reference: string) =>
        registeredProjects.find((project) => project.path === reference) ?? null
    );

  vi.mocked(db.getConversation).mockResolvedValue(null);
  for (const query of Object.values(db)) {
    if (vi.isMockFunction(query)) query.mockReset();
  }
  vi.mocked(getEntityReferencesByIds).mockResolvedValue([]);

  vi.mocked(useAISettingsStore.getState).mockReturnValue({
    assistantRoute: {
      kind: 'provider',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
    },
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    agentTransport: null,
    isConfigured: true,
    providerStatuses: {
      anthropic: { isConfigured: true },
      openai: { isConfigured: true },
    },
    getApiKey: vi.fn().mockResolvedValue('sk-test-key'),
  } as never);
  mockAgentSessionStart.mockResolvedValue({
    transport: 'codex-sdk',
    ok: true,
    text: 'CLI response',
    durationMs: 25,
  });
  mockAgentSessionCancel.mockResolvedValue({ ok: true, cancelled: true });
  mockAgentSessionOnEvent.mockReturnValue(() => {});
  mockAgentCapabilitiesResolve.mockReset();
  mockConversationLedgerAppendEvent.mockResolvedValue({ ok: true });
  mockScanWorkspaceFiles.mockResolvedValue({
    rootPath: '/workspace',
    files: new Map(),
    truncated: false,
    errors: [],
  });
  mockReconcileCliWorkspaceChanges.mockResolvedValue({
    workspaceRoot: '/workspace',
    beforeAvailable: true,
    after: {
      rootPath: '/workspace',
      files: new Map(),
      truncated: false,
      errors: [],
    },
    changes: { created: [], modified: [], deleted: [] },
    representativePath: null,
    openedPath: null,
  });
}

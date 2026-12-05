// @vitest-environment jsdom
import { getChatTransportMocks, resetUUID, resetChatTransportMocks } from './chat-store-test-mocks';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';

const {
  mockAgentSessionStart,
  mockAgentSessionCancel,
  mockAgentSessionOnEvent,
  mockConversationLedgerAppendEvent,
} = getChatTransportMocks();

vi.mock('./conversation-title', () => ({
  generateCliConversationTitle: vi.fn().mockResolvedValue(null),
  generateHostedConversationTitle: vi.fn().mockResolvedValue(null),
  generateProviderConversationTitle: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../db', async () => {
  const { createChatDatabaseMock } = await import('./chat-store-test-mocks');
  return createChatDatabaseMock();
});

vi.mock('../../../platform', async () => {
  const { createRegisteredProjectPlatformFixture } =
    await import('../../../test/ai/registered-project-platform-fixture');
  return {
    platform: vi.fn(() => ({
      workspace: createRegisteredProjectPlatformFixture(),
      path: { appDataDir: async () => '/app-data' },
      agentSession: {
        start: mockAgentSessionStart,
        cancel: mockAgentSessionCancel,
        onEvent: mockAgentSessionOnEvent,
      },
      conversationLedger: {
        appendEvent: mockConversationLedgerAppendEvent,
        unlinkConversation: vi.fn().mockResolvedValue({ ok: true }),
      },
    })),
  };
});

import { streamText } from 'ai';
import * as db from '../../../db';
import { getEntityReferencesByIds } from '../../../db/entity-references';
import { createModel } from '../providers';
import { useAISettingsStore } from '../settings';
import { decodeAgentActivityMessage, encodeAgentActivityMessage } from '../agent-activity-message';
import {
  useChatStore,
  expandReferences,
  expandReferencesFromIds,
  serializeReferenceCoords,
  serializeReferenceDescriptorFence,
  serializeSelectionHandle,
  type ContentBlock,
} from '../hooks/useChat';
import type { DBEntityReference } from '../../../db/entity-references';
import { resolveReference } from '../references/resolver';
import { useStructure3dStore } from '../../../test/ai/structure3d-test-store';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { createEmptyConversationState } from './chat-store-types';
import { mockTextStream, resetChatStoreFixtures } from './chat-store-test-fixtures';

function decodePromptXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function promptDataFenceRecords(text: string, prefix: string): Array<Record<string, unknown>> {
  const pattern = new RegExp(
    `<${prefix}-([A-Za-z0-9]+) trust="untrusted-data">([\\s\\S]*?)<\\/${prefix}-\\1>`,
    'g'
  );
  return Array.from(
    text.matchAll(pattern),
    (match) => JSON.parse(decodePromptXml(match[2])) as Record<string, unknown>
  );
}

function selectionFenceRecords(text: string): Array<Record<string, unknown>> {
  return promptDataFenceRecords(text, 'wp-sel');
}

function cliConversationMessages(prompt: string): Array<{ role: string; content: string }> {
  const record = promptDataFenceRecords(prompt, 'wp-conversation')[0];
  expect(record).toBeDefined();
  const current = prompt.match(
    /<wp-current-user-request-([A-Za-z0-9]+) role="user">([\s\S]*?)<\/wp-current-user-request-\1>/
  );
  const activeRequest = current ? JSON.parse(decodePromptXml(current[2])) : null;
  return [
    ...(record.messages as Array<{ role: string; content: string }>),
    ...(activeRequest ? [activeRequest] : []),
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  resetUUID();

  resetChatStoreFixtures();
  resetChatTransportMocks();
});

describe('sendMessage — structured references ', () => {
  const STRUCT_REF_ID = 'a0000000-0000-0000-0000-000000000050';
  const structRef: DBEntityReference = {
    id: STRUCT_REF_ID,
    entity_type: 'sequence_region',
    display_label: 'pUC19.gb 100–500',
    locator: 'git://workspace/plasmids/pUC19.gb',
    deep_link_params: JSON.stringify({ start: 100, end: 500 }),
    data: JSON.stringify({
      schemaVersion: 2,
      kind: 'sequence_region',
      label: 'pUC19.gb 100–500',
      locator: { path: 'plasmids/pUC19.gb' },
      measured: { start: 100, end: 500, strand: '+' },
      bases: 'not_included',
      fetch: {
        tools: ['selection_translate'],
        rawFallback: { tool: 'get_selection_bases', start: 100, end: 500 },
      },
    }),
    source: 'user',
    status: 'created',
    created_at: 0,
    updated_at: 0,
  };

  const identityCompleteStructureRef: DBEntityReference = {
    ...structRef,
    entity_type: 'structure',
    display_label: '3OAA chain A residues 57, 102, and 195',
    locator: 'entity://structure/data:3oaa',
    data: JSON.stringify({
      schemaVersion: 2,
      kind: 'structure',
      measured: {
        structureRef: 'data:3oaa',
        residueCount: 3,
        residueOmittedCount: 0,
        residueIdentityKnownCount: 3,
        residueIdentityUnknownCount: 0,
        residueIdentityOmittedCount: 0,
        residues: [
          { chain: 'A', authSeqId: 57, labelCompId: 'GLY', identityStatus: 'known' },
          { chain: 'A', authSeqId: 102, labelCompId: 'GLY', identityStatus: 'known' },
          { chain: 'A', authSeqId: 195, labelCompId: 'TYR', identityStatus: 'known' },
        ],
      },
    }),
  };

  it('Direct-API: persists join rows, keeps content pure prose, feeds the model the descriptor fence', async () => {
    vi.mocked(getEntityReferencesByIds).mockResolvedValue([structRef]);
    vi.mocked(db.getMessageReferences).mockResolvedValue([STRUCT_REF_ID]);
    vi.mocked(streamText).mockReturnValue(mockTextStream('Analyzing…') as any);

    await act(async () => {
      await useChatStore
        .getState()
        .sendMessage('What is this region?', '/workspace', undefined, [STRUCT_REF_ID], {
          activateConversation: true,
        });
    });

    const state = useChatStore.getState();
    const userMsg = state.messages[0];

    expect(userMsg.content).toBe('What is this region?');
    expect(userMsg.content).not.toContain('[[ref:');

    expect(db.createChatTurnWithUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ id: userMsg.id }),
        reference_ids: [STRUCT_REF_ID],
      })
    );

    const streamCall = vi.mocked(streamText).mock.calls[0][0] as any;
    const userMessage = streamCall.messages.find((m: any) => m.role === 'user');
    expect(userMessage.content).toContain('What is this region?');
    expect(userMessage.content).toContain('<wp-sel-');
    expect(selectionFenceRecords(userMessage.content)[0]).toMatchObject({
      reference: { refId: STRUCT_REF_ID, source: 'user' },
      descriptor: { kind: 'sequence_region' },
    });
    expect(userMessage.content).not.toContain('[[ref:');
  });

  it('does not write a join row when no references are staged', async () => {
    vi.mocked(streamText).mockReturnValue(mockTextStream('Hi') as any);
    await act(async () => {
      await useChatStore.getState().sendMessage('Plain message', '/workspace', undefined, [], {
        activateConversation: true,
      });
    });
    expect(db.createChatTurnWithUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ reference_ids: [] })
    );
  });

  it('Direct-API: reuses an attached complete selection without forcing a tool round trip', async () => {
    vi.mocked(getEntityReferencesByIds).mockResolvedValue([identityCompleteStructureRef]);
    vi.mocked(db.getMessageReferences).mockResolvedValue([STRUCT_REF_ID]);
    vi.mocked(streamText).mockReturnValue(mockTextStream('Created it.') as any);

    await act(async () => {
      await useChatStore
        .getState()
        .sendMessage(
          'Return this as a clickable selection object.',
          '/workspace',
          undefined,
          [STRUCT_REF_ID],
          {
            activateConversation: true,
          }
        );
    });

    const streamCall = vi.mocked(streamText).mock.calls[0][0] as any;
    expect(streamCall.prepareStep).toBeUndefined();
    expect(streamCall.system).toContain('dnaforge-chat://reference/<reference.refId>');
    expect(streamCall.messages[0].content).toContain(STRUCT_REF_ID);
  });

  it('CLI: staged handle + descriptor blob come from the structured ids param (no token in content)', async () => {
    vi.mocked(getEntityReferencesByIds).mockResolvedValue([structRef]);
    vi.mocked(db.getMessageReferences).mockResolvedValue([STRUCT_REF_ID]);
    vi.mocked(useAISettingsStore.getState).mockReturnValue({
      assistantRoute: { kind: 'cli', transport: 'codex-sdk', permissionMode: 'native-cli' },
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      agentTransport: 'codex-sdk',
      isConfigured: true,
      providerStatuses: {
        anthropic: { isConfigured: true },
        openai: { isConfigured: true },
      },
      getApiKey: vi.fn().mockResolvedValue(null),
    } as any);

    await act(async () => {
      await useChatStore
        .getState()
        .sendMessage('What is this region?', '/workspace', undefined, [STRUCT_REF_ID], {
          activateConversation: true,
        });
    });

    const state = useChatStore.getState();
    expect(state.messages[0].content).toBe('What is this region?');
    expect(state.messages[0].content).not.toContain('[[ref:');
    expect(db.createChatTurnWithUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ id: state.messages[0].id }),
        reference_ids: [STRUCT_REF_ID],
      })
    );

    const prompt = mockAgentSessionStart.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('**Staged selections (resolvable handles):**');
    expect(prompt).toContain(`refId=${STRUCT_REF_ID}`);
    expect(prompt).toContain('<wp-sel-');
  });

  it('Claude Code: passes every persisted structure residue identity in the descriptor fence', async () => {
    vi.mocked(getEntityReferencesByIds).mockResolvedValue([identityCompleteStructureRef]);
    vi.mocked(db.getMessageReferences).mockResolvedValue([STRUCT_REF_ID]);
    vi.mocked(useAISettingsStore.getState).mockReturnValue({
      assistantRoute: {
        kind: 'cli',
        transport: 'claude-agent-sdk',
        permissionMode: 'native-cli',
      },
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      agentTransport: 'claude-agent-sdk',
      isConfigured: true,
      providerStatuses: {
        anthropic: { isConfigured: true },
        openai: { isConfigured: true },
      },
      getApiKey: vi.fn().mockResolvedValue(null),
    } as any);

    await act(async () => {
      await useChatStore
        .getState()
        .sendMessage('What is this selection?', '/workspace', undefined, [STRUCT_REF_ID], {
          activateConversation: true,
        });
    });

    const prompt = mockAgentSessionStart.mock.calls[0][0].prompt as string;
    const transcriptContent = cliConversationMessages(prompt).at(-1)?.content ?? '';
    const [record] = selectionFenceRecords(transcriptContent);
    const descriptor = record.descriptor as {
      measured: {
        residueIdentityKnownCount: number;
        residueIdentityUnknownCount: number;
        residues: Array<{ labelCompId: string; identityStatus: string }>;
      };
    };
    expect(descriptor.measured.residueIdentityKnownCount).toBe(3);
    expect(descriptor.measured.residueIdentityUnknownCount).toBe(0);
    expect(descriptor.measured.residues.map((residue) => residue.labelCompId)).toEqual([
      'GLY',
      'GLY',
      'TYR',
    ]);
    expect(descriptor.measured.residues).not.toContainEqual(
      expect.objectContaining({ identityStatus: 'unknown' })
    );
  });
});

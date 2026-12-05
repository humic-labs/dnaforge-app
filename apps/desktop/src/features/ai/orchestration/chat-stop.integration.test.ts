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

beforeEach(() => {
  vi.clearAllMocks();
  resetUUID();

  resetChatStoreFixtures();
  resetChatTransportMocks();
});

describe('useChatStore', () => {
  describe('stopGeneration', () => {
    it('stops generation and resets loading state', async () => {
      useChatStore.setState({
        isLoading: true,
        isStreaming: true,
        streamingBlocks: [{ type: 'text' as const, content: 'Partial response...' }],
      });

      await act(async () => {
        useChatStore.getState().stopGeneration();
      });

      const state = useChatStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.isStreaming).toBe(false);
    });

    it('saves partial response when user stops mid-stream', async () => {
      let abortedResolve: () => void;
      const abortedPromise = new Promise<void>((r) => {
        abortedResolve = r;
      });

      const slowStream = {
        fullStream: {
          [Symbol.asyncIterator]: () => {
            let yielded = false;
            return {
              async next() {
                if (!yielded) {
                  yielded = true;
                  return {
                    value: { type: 'text-delta', id: 'text-1', text: 'Partial content here' },
                    done: false,
                  };
                }
                await abortedPromise;
                throw new DOMException('The operation was aborted.', 'AbortError');
              },
            };
          },
        },
        textStream: {
          [Symbol.asyncIterator]: () => {
            let yielded = false;
            return {
              async next() {
                if (!yielded) {
                  yielded = true;
                  return { value: 'Partial content here', done: false };
                }
                await abortedPromise;
                throw new DOMException('The operation was aborted.', 'AbortError');
              },
            };
          },
        },
        text: Promise.resolve(''),
        toolCalls: Promise.resolve([]),
        toolResults: Promise.resolve([]),
        steps: Promise.resolve([]),
        finishReason: Promise.resolve('stop' as const),
        usage: Promise.resolve({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }),
        response: Promise.resolve({ messages: [] }),
      };

      vi.mocked(streamText).mockReturnValue(slowStream as any);

      const sendPromise = useChatStore
        .getState()
        .sendMessage('Hello', '/workspace', undefined, [], { activateConversation: true });

      await vi.waitFor(() => {
        expect(useChatStore.getState().isStreaming).toBe(true);
      });

      await act(async () => {
        useChatStore.getState().stopGeneration();
        abortedResolve!();
      });

      await act(async () => {
        await sendPromise;
      });

      const state = useChatStore.getState();

      expect(state.error).toBeNull();
      const assistantMsgs = state.messages.filter((m) => m.role === 'assistant');
      expect(assistantMsgs).toHaveLength(1);
      expect(assistantMsgs[0].content).toContain('Partial content here');
      expect(assistantMsgs[0].content).toContain('[Stopped. Send a follow-up to resume.]');
      expect(mockConversationLedgerAppendEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'provider:vercel',
          stream_event_type: 'turn.stopped',
          payload: expect.objectContaining({
            type: 'turn.stopped',
            status: 'stopped',
            terminal_reason: 'Stopped by user.',
            error: null,
          }),
        })
      );

      expect(db.commitChatTurnTerminalState).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'stopped',
          messages: expect.arrayContaining([
            expect.objectContaining({
              message: expect.objectContaining({
                role: 'assistant',
                content: expect.stringContaining('[Stopped. Send a follow-up to resume.]'),
              }),
            }),
          ]),
        })
      );
    });

    it('propagates stop to an in-flight CLI query and saves a stopped message', async () => {
      vi.mocked(useAISettingsStore.getState).mockReturnValue({
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        agentTransport: 'codex-sdk',
        isConfigured: true,
        providerStatuses: {
          anthropic: { isConfigured: true },
          openai: { isConfigured: true },
        },
        getApiKey: vi.fn().mockResolvedValue('sk-test-key'),
      } as any);

      let resolveCliQuery: ((value: unknown) => void) | null = null;
      mockAgentSessionStart.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCliQuery = resolve;
          })
      );

      const sendPromise = useChatStore
        .getState()
        .sendMessage('Import lambda phage', '/workspace', undefined, [], {
          activateConversation: true,
        });

      await vi.waitFor(() => {
        expect(useChatStore.getState().isStreaming).toBe(true);
      });

      const sessionRequest = mockAgentSessionStart.mock.calls[0][0];
      expect(sessionRequest).toMatchObject({
        provider: 'codex-sdk',
        authorityProfileId: 'codex-sdk:native-workspace-write-dev',
        cwd: '/workspace',
        sessionId: expect.any(String),
      });

      await act(async () => {
        useChatStore.getState().stopGeneration();
      });

      expect(mockAgentSessionCancel).toHaveBeenCalledWith(sessionRequest.sessionId);

      resolveCliQuery?.({
        transport: 'codex-sdk',
        ok: false,
        text: '',
        error: 'Stop requested.',
        durationMs: 1,
        stopState: 'stop_requested',
      });

      await act(async () => {
        await sendPromise;
      });

      const state = useChatStore.getState();
      expect(state.error).toBeNull();
      const assistantMsgs = state.messages.filter((m) => m.role === 'assistant');
      expect(assistantMsgs).toHaveLength(1);
      expect(assistantMsgs[0].content).toContain('[Stopped. Send a follow-up to resume.]');
      expect(db.commitChatTurnTerminalState).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'stopped',
          messages: expect.arrayContaining([
            expect.objectContaining({
              message: expect.objectContaining({
                role: 'assistant',
                content: expect.stringContaining('[Stopped. Send a follow-up to resume.]'),
              }),
            }),
          ]),
        })
      );
    });

    it('persists a pre-start CLI pause without launching a session', async () => {
      vi.mocked(useAISettingsStore.getState).mockReturnValue({
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        agentTransport: 'codex-sdk',
        isConfigured: true,
        providerStatuses: {
          anthropic: { isConfigured: true },
          openai: { isConfigured: true },
        },
        getApiKey: vi.fn().mockResolvedValue('sk-test-key'),
      } as any);

      let releaseReferenceLookup: () => void = () => {};
      const referenceLookupBlocked = new Promise<void>((resolve) => {
        releaseReferenceLookup = resolve;
      });
      vi.mocked(getEntityReferencesByIds).mockImplementationOnce(async () => {
        await referenceLookupBlocked;
        return [];
      });

      const sendPromise = useChatStore
        .getState()
        .sendMessage('Inspect this selection', '/workspace', 'pre-start-pause', [
          '00000000-0000-0000-0000-000000000099',
        ]);

      await vi.waitFor(() => {
        expect(useChatStore.getState()._convStates.get('pre-start-pause')?.isLoading).toBe(true);
        expect(getEntityReferencesByIds).toHaveBeenCalled();
      });

      act(() => {
        useChatStore.getState().stopGeneration('pre-start-pause');
        releaseReferenceLookup();
      });
      await act(async () => {
        await sendPromise;
      });

      expect(mockAgentSessionStart).not.toHaveBeenCalled();
      expect(mockAgentSessionCancel).not.toHaveBeenCalled();
      const conversation = useChatStore.getState()._convStates.get('pre-start-pause');
      expect(conversation?.isLoading).toBe(false);
      expect(conversation?.messages.at(-1)).toMatchObject({
        role: 'assistant',
        content: '*[Stopped. Send a follow-up to resume.]*',
      });
      expect(db.commitChatTurnTerminalState).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'stopped' })
      );
    });

    it('does not carry a pre-start pause into the next send after credential lookup fails', async () => {
      let resolveCredentialLookup: (value: string | null) => void = () => {};
      const credentialLookup = new Promise<string | null>((resolve) => {
        resolveCredentialLookup = resolve;
      });
      const getApiKey = vi
        .fn()
        .mockImplementationOnce(() => credentialLookup)
        .mockResolvedValue('sk-test-key');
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
        getApiKey,
      } as any);

      const firstSend = useChatStore
        .getState()
        .sendMessage('This attempt cannot start', '/workspace', 'credential-pause-owner');

      await vi.waitFor(() => {
        expect(getApiKey).toHaveBeenCalledTimes(1);
      });

      act(() => {
        useChatStore.getState().stopGeneration('credential-pause-owner');
        resolveCredentialLookup(null);
      });
      await act(async () => {
        await firstSend;
      });

      vi.mocked(streamText).mockReturnValue(mockTextStream('The next send completed') as any);
      await act(async () => {
        await useChatStore
          .getState()
          .sendMessage('Run the next attempt', '/workspace', 'credential-pause-owner');
      });

      expect(streamText).toHaveBeenCalledTimes(1);
      const conversation = useChatStore.getState()._convStates.get('credential-pause-owner');
      expect(conversation?.messages.at(-1)).toMatchObject({
        role: 'assistant',
        content: 'The next send completed',
      });
      expect(conversation?.messages.at(-1)?.content).not.toContain(
        '[Stopped. Send a follow-up to resume.]'
      );
    });
  });
});

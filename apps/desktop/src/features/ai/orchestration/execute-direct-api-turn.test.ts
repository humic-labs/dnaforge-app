// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { userMessage } from '@waypoint/user-messages';

import {
  db,
  getEntityReferencesByIds,
  resetUseChatConversationHarness,
  useChatStore,
} from '../../../test/ai/useChat-harness';
import { BUILT_IN_AGENT_PERMISSIONS } from '../../../shared/agent-permissions';
import type { DirectApiTurnBridge, DirectApiTurnEvent } from '../../../shared/direct-api-turn-ipc';
import { chatStoreForTest } from '../../../test/fixtures/chat-state';
import { buildDirectApiAiTurnFinished } from '../../../main/agent-session/terminal-telemetry';
import { createEmptyConversationState } from './chat-store-types';
import {
  DirectApiTurnExecutionError,
  executeDirectApiTurn,
  type ExecuteDirectApiTurnOptions,
} from './execute-direct-api-turn';

function createMockDirectApiBridge(
  handler: (
    request: Parameters<DirectApiTurnBridge['startTurn']>[0],
    emit: (event: DirectApiTurnEvent) => void
  ) => ReturnType<DirectApiTurnBridge['startTurn']>
) {
  const listeners = new Set<(event: DirectApiTurnEvent) => void>();
  const stopTurn = vi.fn(async () => ({ ok: true }));
  const emit = (event: DirectApiTurnEvent) => {
    for (const listener of listeners) {
      listener(event);
    }
  };
  const bridge: DirectApiTurnBridge = {
    startTurn: vi.fn((request) => handler(request, emit)),
    stopTurn,
    onTurnEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { bridge, listeners, stopTurn };
}

describe('executeDirectApiTurn', () => {
  beforeEach(() => {
    resetUseChatConversationHarness();
  });

  afterEach(() => {
    const win = window as unknown as { electronAPI?: Record<string, unknown> };
    if (win.electronAPI) {
      delete win.electronAPI.directApiTurn;
    }
  });

  it('streams inline references, materializes create_reference blocks, and appends completion fallback', async () => {
    const conversationId = 'conv-direct-ref';
    const turnId = 'turn-direct-ref';
    const referenceId = 'e0b34177-a7d4-4cf6-9529-42526df462f5';
    const reference = {
      id: referenceId,
      entity_type: 'sequence',
      display_label: 'pUC19.gb',
      locator: 'git://workspace/pUC19.gb',
      deep_link_params: null,
      data: null,
      source: 'ai',
      status: 'created',
      workspace_scope: null,
      workspace_root_path: '/workspace',
      created_at: 1,
      updated_at: 1,
    };
    vi.mocked(getEntityReferencesByIds).mockResolvedValue([reference]);

    const { set, get } = chatStoreForTest(conversationId, createEmptyConversationState());
    const { bridge, listeners } = createMockDirectApiBridge(async (request, emit) => {
      emit({
        workflowId: request.workflowId,
        runId: request.runId,
        turnId: request.turnId,
        kind: 'tool_completed',
        toolCallId: 'call-create-ref',
        toolName: 'create_reference',
        input: { entityType: 'sequence', displayLabel: 'pUC19.gb', filePath: 'pUC19.gb' },
        output: { referenceId },
        isError: false,
      });
      return { ok: true, outcome: 'completed', text: '' };
    });

    const queueTerminalMessage = vi.fn();
    const queueMaterializedEntityReference = vi.fn();
    const finishTurn = vi.fn().mockResolvedValue(undefined);
    const options: ExecuteDirectApiTurnOptions = {
      bridge,
      set,
      get,
      conversationId,
      turnId,
      provider: 'anthropic',
      modelName: 'claude-sonnet-4-6',
      content: 'Create a reference to pUC19.gb',
      permissions: BUILT_IN_AGENT_PERMISSIONS,
      folders: [],
      expandedMessages: [
        {
          id: 'user-1',
          turnId,
          role: 'user',
          content: 'Create a reference to pUC19.gb',
          createdAt: 1,
        },
      ],
      currentUserMessageId: 'user-1',
      allowedExistingReferenceIds: [],
      workspaceScope: null,
      isWorkspaceScopeCurrent: () => true,
      workspacePath: '/workspace',
      controller: new AbortController(),
      queueTerminalMessage,
      queueProposedEntityReference: vi.fn(),
      queueMaterializedEntityReference,
      finishTurn,
    };

    await expect(executeDirectApiTurn(options)).resolves.toBe('completed');
    expect(listeners.size).toBe(0);
    expect(queueMaterializedEntityReference).toHaveBeenCalledWith(reference);
    expect(finishTurn).toHaveBeenCalledWith('completed', 'completed');

    const messages = get()._convStates.get(conversationId)?.messages ?? [];
    expect(messages.some((m) => m.role === 'tool' && m.toolName === 'create_reference')).toBe(true);
    expect(messages.at(-1)).toMatchObject({
      role: 'assistant',
      content: 'Created the requested clickable reference.',
    });
  });

  it('aborts via bridge.stopTurn and persists the stopped assistant notice with inline references', async () => {
    const conversationId = 'conv-direct-stop';
    const turnId = 'turn-direct-stop';
    const referenceId = 'e0b34177-a7d4-4cf6-9529-42526df462f5';
    const reference = {
      id: referenceId,
      entity_type: 'sequence',
      display_label: 'pUC19.gb',
      locator: 'git://workspace/pUC19.gb',
      deep_link_params: null,
      data: null,
      source: 'ai',
      status: 'created',
      workspace_scope: null,
      workspace_root_path: '/workspace',
      created_at: 1,
      updated_at: 1,
    };
    vi.mocked(getEntityReferencesByIds).mockResolvedValue([reference]);

    const controller = new AbortController();
    const { set, get } = chatStoreForTest(conversationId, createEmptyConversationState());
    const partial = `Partial answer referencing [pUC19](dnaforge-chat://reference/${referenceId}).`;
    const { bridge, stopTurn } = createMockDirectApiBridge(async (request, emit) => {
      emit({
        workflowId: request.workflowId,
        runId: request.runId,
        turnId: request.turnId,
        kind: 'text_delta',
        delta: partial,
      });
      await vi.waitFor(() => {
        const block = get()._convStates.get(conversationId)?.streamingBlocks[0];
        expect(block?.type === 'text' && block.document?.parts[0]?.state.status).toBe('resolved');
      });
      controller.abort('user_stop');
      return { ok: true, outcome: 'stopped', text: partial };
    });

    const finishTurn = vi.fn().mockResolvedValue(undefined);
    await expect(
      executeDirectApiTurn({
        bridge,
        set,
        get,
        conversationId,
        turnId,
        provider: 'openai',
        modelName: 'gpt-4o',
        content: 'Analyze pUC19',
        permissions: BUILT_IN_AGENT_PERMISSIONS,
        folders: [],
        expandedMessages: [
          { id: 'u1', turnId, role: 'user', content: 'Analyze pUC19', createdAt: 1 },
        ],
        currentUserMessageId: 'u1',
        allowedExistingReferenceIds: [referenceId],
        workspaceScope: null,
        isWorkspaceScopeCurrent: () => true,
        workspacePath: '/workspace',
        controller,
        queueTerminalMessage: vi.fn(),
        queueProposedEntityReference: vi.fn(),
        queueMaterializedEntityReference: vi.fn(),
        finishTurn,
      })
    ).resolves.toBe('stopped');

    expect(stopTurn).toHaveBeenCalledWith({
      workflowId: conversationId,
      runId: turnId,
      turnId,
    });
    const lastMessage = get()._convStates.get(conversationId)?.messages.at(-1);
    expect(lastMessage?.content).toBe(`${partial}\n\n*[Stopped. Send a follow-up to resume.]*`);
    expect(lastMessage?.referenceIds).toEqual([referenceId]);
    expect(finishTurn).toHaveBeenCalledWith('stopped', 'Stopped by user.');
  });

  it('routes through window.electronAPI.directApiTurn without crossing apiKey over IPC and preserves exact Direct API telemetry classification', async () => {
    const cases: Array<{
      readonly ipcResult: Extract<
        Awaited<ReturnType<DirectApiTurnBridge['startTurn']>>,
        { ok: false }
      >;
      readonly expectedTerminalReason: string;
      readonly expectedReasonCode: string;
      readonly expectedFailureClass: string;
      readonly expectedStage: string;
    }> = [
      {
        ipcResult: {
          ok: false,
          code: 'provider_error',
          message: 'HTTP 401: Invalid API key',
          statusCode: 401,
        },
        expectedTerminalReason: 'HTTP 401: Invalid API key',
        expectedReasonCode: 'authentication_required',
        expectedFailureClass: 'authentication',
        expectedStage: 'provider_stream',
      },
      {
        ipcResult: {
          ok: false,
          code: 'provider_error',
          message: 'HTTP 429: Rate limit exceeded',
          statusCode: 429,
        },
        expectedTerminalReason: 'HTTP 429: Rate limit exceeded',
        expectedReasonCode: 'provider_capacity',
        expectedFailureClass: 'provider',
        expectedStage: 'provider_stream',
      },
      {
        ipcResult: {
          ok: false,
          code: 'provider_error',
          message: 'Request timed out waiting for upstream model',
        },
        expectedTerminalReason: 'Request timed out waiting for upstream model',
        expectedReasonCode: 'provider_timeout',
        expectedFailureClass: 'timeout',
        expectedStage: 'provider_stream',
      },
      {
        ipcResult: {
          ok: false,
          code: 'provider_error',
          message: 'fetch failed: ECONNREFUSED',
        },
        expectedTerminalReason: 'fetch failed: ECONNREFUSED',
        expectedReasonCode: 'transport_lost',
        expectedFailureClass: 'transport',
        expectedStage: 'provider_stream',
      },
      {
        ipcResult: {
          ok: false,
          code: 'missing_api_key',
          message: 'No API key configured for Anthropic.',
        },
        expectedTerminalReason: 'missing_api_key',
        expectedReasonCode: 'authentication_required',
        expectedFailureClass: 'authentication',
        expectedStage: 'admission',
      },
    ];

    for (const [index, testCase] of cases.entries()) {
      resetUseChatConversationHarness();
      const { bridge } = createMockDirectApiBridge(async () => testCase.ipcResult);
      (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
        directApiTurn: bridge,
      };

      await act(async () => {
        await useChatStore
          .getState()
          .sendMessage(`Prompt ${index}`, '/workspace', `conv-telemetry-${index}`, [], {
            activateConversation: true,
          });
      });

      const startCall = vi.mocked(bridge.startTurn).mock.calls[0]?.[0];
      expect(startCall).toBeDefined();
      expect(startCall).not.toHaveProperty('apiKey');
      expect(startCall?.provider).toBe('anthropic');
      expect(startCall?.model).toBe('claude-sonnet-4-6');

      const terminalCommit = vi.mocked(db.commitChatTurnTerminalState).mock.calls.at(-1)?.[0];
      expect(terminalCommit?.status).toBe('failed');
      expect(terminalCommit?.terminal_reason).toBe(testCase.expectedTerminalReason);
      expect(terminalCommit?.terminal_reason).not.toMatch(/^hosted:/);
      expect(useChatStore.getState().error).toBe(userMessage('assistant.failed'));

      const metrics = buildDirectApiAiTurnFinished({
        turnId: terminalCommit!.turn_id,
        status: 'failed',
        terminalReason: terminalCommit!.terminal_reason,
        durationMs: 250,
        visibleAssistantText: '',
        toolCallCount: 0,
        hadWorkspaceContext: true,
        continuation: false,
      });
      expect(metrics).toMatchObject({
        route: 'direct_api',
        outcome: 'failed',
        reason_code: testCase.expectedReasonCode,
        failure_class: testCase.expectedFailureClass,
        stage: testCase.expectedStage,
      });
    }
  });

  it('preserves DirectApiTurnExecutionError statusCode and partial messages on failure', async () => {
    const conversationId = 'conv-direct-partial-err';
    const turnId = 'turn-direct-partial-err';
    const { set, get } = chatStoreForTest(conversationId, createEmptyConversationState());
    const { bridge } = createMockDirectApiBridge(async (request, emit) => {
      emit({
        workflowId: request.workflowId,
        runId: request.runId,
        turnId: request.turnId,
        kind: 'text_delta',
        delta: 'Started replying before error.',
      });
      return {
        ok: false,
        code: 'provider_error',
        message: 'HTTP 529: Overloaded',
        statusCode: 529,
      };
    });

    const queueTerminalMessage = vi.fn();
    await expect(
      executeDirectApiTurn({
        bridge,
        set,
        get,
        conversationId,
        turnId,
        provider: 'anthropic',
        modelName: 'claude-sonnet-4-6',
        content: 'Hello',
        permissions: BUILT_IN_AGENT_PERMISSIONS,
        folders: [],
        expandedMessages: [{ id: 'u1', turnId, role: 'user', content: 'Hello', createdAt: 1 }],
        currentUserMessageId: 'u1',
        allowedExistingReferenceIds: [],
        workspaceScope: null,
        isWorkspaceScopeCurrent: () => true,
        workspacePath: null,
        controller: new AbortController(),
        queueTerminalMessage,
        queueProposedEntityReference: vi.fn(),
        queueMaterializedEntityReference: vi.fn(),
        finishTurn: vi.fn(),
      })
    ).rejects.toMatchObject({
      name: DirectApiTurnExecutionError.name,
      code: 'provider_error',
      message: 'HTTP 529: Overloaded',
      statusCode: 529,
    });

    expect(get()._convStates.get(conversationId)?.messages).toMatchObject([
      { role: 'assistant', content: 'Started replying before error.' },
    ]);
    expect(queueTerminalMessage).toHaveBeenCalledOnce();
  });
});

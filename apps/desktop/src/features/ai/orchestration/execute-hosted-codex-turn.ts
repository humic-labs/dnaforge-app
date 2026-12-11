import { runDesktopChatExchange, type DesktopChatExchangeOptions } from './desktop-chat-transcript';
import { isUserMessageKey, withUserMessage } from '@waypoint/user-messages';
import type {
  HostedCodexTurnResult,
  HostedCodexTurnStartRequest,
} from '../../../shared/hosted-codex-ipc';
import type { HostedCodexBridge } from '../hosted-gateway';
import { buildHostedCodexTurnInput } from '../prompts/hosted-codex-prompt';
import { writeMolecularTrialSentPromptSnapshot } from '../molecular-prompt-trials';

export class HostedCodexTurnExecutionError extends Error {
  constructor(
    readonly code: Extract<HostedCodexTurnResult, { ok: false }>['code'],
    message: string,
    userMessageKey?: unknown
  ) {
    super(message);
    this.name = 'HostedCodexTurnExecutionError';
    withUserMessage(
      this,
      code === 'response_stream_disconnected'
        ? 'assistant.connectionInterrupted'
        : isUserMessageKey(userMessageKey)
          ? userMessageKey
          : 'assistant.failed'
    );
  }
}

export interface ExecuteHostedCodexTurnOptions extends DesktopChatExchangeOptions {
  readonly bridge: HostedCodexBridge;
  readonly tier: 'auto' | 'deep';
  readonly stagedReferenceIds: readonly string[];
}

export async function executeHostedCodexTurn(
  options: ExecuteHostedCodexTurnOptions
): Promise<'completed' | 'stopped'> {
  const { bridge, conversationId, turnId } = options;
  const turnInput = buildHostedCodexTurnInput({
    folders: options.folders,
    messages: options.expandedMessages,
    currentUserMessageId: options.currentUserMessageId,
    hasWorkspace: options.workspacePath !== null,
    conversationId,
    ...(options.additionalAgentInstructions
      ? { additionalAgentInstructions: options.additionalAgentInstructions }
      : {}),
  });
  writeMolecularTrialSentPromptSnapshot({
    version: 1,
    conversationId,
    turnId,
    channel: 'hosted-codex-developer',
    prompt: turnInput.developerInstructions,
    additionalAgentInstructions: null,
    capturedAt: Date.now(),
  });
  const request: HostedCodexTurnStartRequest = {
    workflowId: conversationId,
    runId: turnId,
    turnId,
    tier: options.tier,
    ...turnInput,
    workspaceOpen: options.workspacePath !== null,
    stagedReferenceIds: [...options.stagedReferenceIds],
    permissions: options.permissions,
  };

  return runDesktopChatExchange(
    options,
    'hosted-codex',
    bridge,
    request,
    (failure) =>
      new HostedCodexTurnExecutionError(failure.code, failure.message, failure.userMessageKey),
    () =>
      new HostedCodexTurnExecutionError(
        'turn_failed',
        'DNAForge AI received an incomplete visible event stream.'
      )
  );
}

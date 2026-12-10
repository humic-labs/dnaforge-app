import { createDesktopChatTranscript, type DesktopChatTranscriptOptions } from './desktop-chat-transcript';
import { isUserMessageKey, withUserMessage } from '@waypoint/user-messages';
import type {
  HostedCodexTurnEvent,
  HostedCodexTurnResult,
  HostedCodexTurnStartRequest,
} from '../../../shared/hosted-codex-ipc';
import type { HostedCodexBridge } from '../hosted-gateway';
import { buildHostedCodexTurnInput } from '../prompts/hosted-codex-prompt';
import { writeMolecularTrialSentPromptSnapshot } from '../molecular-prompt-trials';
import type { ChatMessage } from './chat-types';
import type { ResolvedAgentPermissions } from '../../../shared/agent-permissions';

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

export interface ExecuteHostedCodexTurnOptions extends DesktopChatTranscriptOptions {
  readonly bridge: HostedCodexBridge;
  readonly tier: 'auto' | 'deep';
  readonly permissions: ResolvedAgentPermissions;
  readonly expandedMessages: readonly ChatMessage[];
  readonly currentUserMessageId: string;
  readonly stagedReferenceIds: readonly string[];
  readonly workspacePath: string | null;
  readonly additionalAgentInstructions?: string;
}

function sameTurn(event: HostedCodexTurnEvent, request: HostedCodexTurnStartRequest): boolean {
  return (
    event.workflowId === request.workflowId &&
    event.runId === request.runId &&
    event.turnId === request.turnId
  );
}

export async function executeHostedCodexTurn(
  options: ExecuteHostedCodexTurnOptions
): Promise<'completed' | 'stopped'> {
  const { bridge, conversationId, turnId, controller } = options;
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
    developerInstructions: turnInput.developerInstructions,
    userMessage: turnInput.userMessage,
    priorConversationContext: turnInput.priorConversationContext,
    workspaceOpen: options.workspacePath !== null,
    stagedReferenceIds: [...options.stagedReferenceIds],
    permissions: options.permissions,
  };

  const transcript = createDesktopChatTranscript(options, 'hosted-codex');
  const unsubscribe = bridge.onTurnEvent((event) => {
    if (sameTurn(event, request)) transcript.enqueue(event);
  });
  const stop = (): void => {
    void bridge
      .stopTurn({
        workflowId: request.workflowId,
        runId: request.runId,
        turnId: request.turnId,
      })
      .catch(() => undefined);
  };
  controller.signal.addEventListener('abort', stop, { once: true });

  try {
    const result = await bridge.startTurn(request);
    await transcript.drain();
    if (!result.ok && !controller.signal.aborted) {
      await transcript.keepPartialMessages();
      throw new HostedCodexTurnExecutionError(result.code, result.message, result.userMessageKey);
    }
    if (result.ok && result.text !== transcript.text) {
      await transcript.keepPartialMessages();
      throw new HostedCodexTurnExecutionError(
        'turn_failed',
        'DNAForge AI received an incomplete visible event stream.'
      );
    }
    const stopped = controller.signal.aborted || (result.ok && result.outcome === 'stopped');
    return await transcript.finish(stopped);
  } finally {
    controller.signal.removeEventListener('abort', stop);
    unsubscribe();
  }
}

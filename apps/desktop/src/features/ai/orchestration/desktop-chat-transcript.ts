import type { ResolvedAgentPermissions } from '../../../shared/agent-permissions';
import { getEntityReferencesByIds } from '../../../db/entity-references';
import type {
  DirectApiTurnBridge,
  DirectApiTurnEvent,
  DirectApiTurnIdentity,
  DirectApiTurnResult,
} from '../../../shared/direct-api-turn-ipc';
import type { HostedCodexBridge } from '../../../shared/hosted-ai-bridge';
import type { HostedCodexTurnEvent, HostedCodexTurnResult } from '../../../shared/hosted-codex-ipc';
import { hostedCodexStoppedAnswer } from '../../../shared/hosted-codex-stopped-answer';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { isReferenceCreationTool } from '../references/constants';
import { reprojectInlineTextDocument } from '../references/inline/document';
import { createInlineReferenceSession } from '../references/inline/session';
import { blocksToMessages, createdAtAfter } from './chat-projections';
import {
  chatInterruptionReason,
  chatProviderPhase,
  setConversationState,
  type ChatStoreGet,
  type ChatStoreSet,
} from './chat-runtime';
import { EMPTY_CONV_STATE } from './chat-store-types';
import type { ChatMessage } from './chat-types';
import { referenceCompletionFallback } from './reference-completion';
import {
  createIsolatedTurnEventQueue,
  type QueueMaterializedEntityReference,
  type QueueProposedEntityReference,
  type QueueTerminalMessage,
  type FinishChatTurn,
} from './turn-execution';

type TranscriptEvent = DirectApiTurnEvent | HostedCodexTurnEvent;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const transcriptFormats = {
  'hosted-codex': { logName: 'HostedCodex', completedReason: 'Completed' },
  'direct-api': { logName: 'DirectApi', completedReason: 'completed' },
} as const;

export interface DesktopChatExchangeOptions {
  readonly permissions: ResolvedAgentPermissions;
  readonly expandedMessages: readonly ChatMessage[];
  readonly currentUserMessageId: string;
  readonly workspacePath: string | null;
  readonly additionalAgentInstructions?: string;
  readonly set: ChatStoreSet;
  readonly get: ChatStoreGet;
  readonly conversationId: string;
  readonly turnId: string;
  readonly folders: WorkspaceFolder[];
  readonly allowedExistingReferenceIds: readonly string[];
  readonly workspaceScope: string | null;
  readonly isWorkspaceScopeCurrent: () => boolean;
  readonly controller: AbortController;
  readonly queueTerminalMessage: QueueTerminalMessage;
  readonly queueProposedEntityReference: QueueProposedEntityReference;
  readonly queueMaterializedEntityReference: QueueMaterializedEntityReference;
  readonly finishTurn: FinishChatTurn;
}

type DesktopTurnResult = DirectApiTurnResult | HostedCodexTurnResult;

function isFailedTurn<Result extends DesktopTurnResult>(
  result: Result
): result is Result & { ok: false } {
  return result.ok === false;
}

export async function runDesktopChatExchange<
  Request extends DirectApiTurnIdentity,
  Result extends DesktopTurnResult,
>(
  options: DesktopChatExchangeOptions,
  route: keyof typeof transcriptFormats,
  bridge: Pick<DirectApiTurnBridge | HostedCodexBridge, 'stopTurn' | 'onTurnEvent'> & {
    startTurn(request: Request): Promise<Result>;
  },
  request: Request,
  failureError: (failure: Result & { ok: false }) => Error,
  incompleteStreamError: () => Error
): Promise<'completed' | 'stopped'> {
  const format = transcriptFormats[route];
  const {
    set,
    get,
    conversationId,
    turnId,
    controller,
    queueTerminalMessage,
    queueProposedEntityReference,
    queueMaterializedEntityReference,
    finishTurn,
  } = options;
  chatProviderPhase(set, conversationId, controller, 'streaming');
  setConversationState(set, conversationId, () => ({ streamingBlocks: [] }));
  const inlineReferences = createInlineReferenceSession({
    roots: options.folders,
    workspaceScope: options.workspaceScope,
    allowedExistingReferenceIds: [...options.allowedExistingReferenceIds],
    isScopeCurrent: options.isWorkspaceScopeCurrent,
    onDocument: (blockId, document) => {
      setConversationState(set, conversationId, (previous) => ({
        streamingBlocks: previous.streamingBlocks.map((block) =>
          block.type === 'text' && block.id === blockId ? { ...block, document } : block
        ),
      }));
    },
  });
  let textBuffer = '';
  let completeText = '';
  let textBlockIndex = 0;
  const eventQueue = createIsolatedTurnEventQueue((error) => {
    console.error(`[${format.logName}] Failed to process turn event:`, error);
  });

  const updateText = (delta: string): void => {
    completeText += delta;
    textBuffer += delta;
    const id = `${turnId}:${route}-text:${textBlockIndex}`;
    const document = inlineReferences.update(id, textBuffer);
    setConversationState(set, conversationId, (previous) => {
      const blocks = [...previous.streamingBlocks];
      const last = blocks[blocks.length - 1];
      if (last?.type === 'text' && last.id === id) {
        blocks[blocks.length - 1] = { type: 'text', id, content: textBuffer, document };
      } else if (textBuffer) {
        blocks.push({ type: 'text', id, content: textBuffer, document });
      }
      return { streamingBlocks: blocks };
    });
  };

  const appendTool = async (
    event: Extract<TranscriptEvent, { kind: 'tool_completed' }>
  ): Promise<void> => {
    const toolData = { input: event.input, output: event.output, isError: event.isError };
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      turnId,
      role: 'tool',
      content: JSON.stringify(toolData),
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      createdAt: Date.now(),
    };
    if (
      !event.isError &&
      isReferenceCreationTool(event.toolName) &&
      event.output &&
      typeof event.output === 'object' &&
      !Array.isArray(event.output)
    ) {
      const referenceId = (event.output as Record<string, unknown>).referenceId;
      if (typeof referenceId === 'string' && UUID_PATTERN.test(referenceId)) {
        const references = await getEntityReferencesByIds([referenceId]);
        const reference = references[0];
        if (reference) {
          inlineReferences.registerCreatedReference(reference);
          queueMaterializedEntityReference(reference);
          message.content = JSON.stringify({ ...toolData, referenceData: reference });
          setConversationState(set, conversationId, (previous) => ({
            streamingBlocks: [...previous.streamingBlocks, { type: 'ref', reference, message }],
          }));
          textBuffer = '';
          textBlockIndex += 1;
          return;
        }
      }
    }
    setConversationState(set, conversationId, (previous) => ({
      streamingBlocks: [...previous.streamingBlocks, { type: 'tool', message }],
    }));
    textBuffer = '';
    textBlockIndex += 1;
  };

  const finalizeMessages = async (cancelled: boolean): Promise<ChatMessage[]> => {
    if (cancelled) inlineReferences.cancel();
    const finalized = await inlineReferences.finalize();
    finalized.proposedRows.forEach(queueProposedEntityReference);
    finalized.referencedRows.forEach(queueMaterializedEntityReference);
    const state = get()._convStates.get(conversationId) ?? EMPTY_CONV_STATE;
    const blocks = state.streamingBlocks.map((block) => {
      if (block.type !== 'text') return block;
      const settled = finalized.blocks.get(block.id);
      return settled
        ? {
            ...block,
            content: settled.content,
            document: settled.document,
            referenceIds: settled.referenceIds,
          }
        : block;
    });
    return blocksToMessages(blocks, turnId);
  };

  const keepPartialMessages = async (): Promise<void> => {
    const messages = await finalizeMessages(true);
    if (messages.length === 0) return;
    chatProviderPhase(set, conversationId, controller, 'settling');
    setConversationState(set, conversationId, (previous) => ({
      messages: [...previous.messages, ...messages],
      streamingBlocks: [],
    }));
    messages.forEach((message) => queueTerminalMessage(message, message.referenceIds));
  };

  async function finish(stopped: boolean): Promise<'completed' | 'stopped'> {
    const messages = await finalizeMessages(stopped);
    if (stopped) {
      const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
      if (lastAssistant) {
        lastAssistant.content = hostedCodexStoppedAnswer(lastAssistant.content);
        if (lastAssistant.document) {
          lastAssistant.document = reprojectInlineTextDocument(
            lastAssistant.document,
            lastAssistant.content,
            { streaming: false }
          );
        }
      } else {
        messages.push({
          id: `${turnId}:${route}-stopped`,
          turnId,
          role: 'assistant',
          content: hostedCodexStoppedAnswer(''),
          createdAt: createdAtAfter(messages),
        });
      }
    } else {
      const lastReferenceIndex = messages.reduce(
        (latest, message, index) =>
          message.role === 'tool' && isReferenceCreationTool(message.toolName) ? index : latest,
        -1
      );
      const finalAssistantText = messages
        .slice(lastReferenceIndex + 1)
        .filter((message) => message.role === 'assistant')
        .map((message) => message.content.trim())
        .filter(Boolean)
        .join('\n');
      const fallback = referenceCompletionFallback(messages, finalAssistantText);
      if (fallback && fallback !== finalAssistantText) {
        messages.push({
          id: `${turnId}:${route}-fallback`,
          turnId,
          role: 'assistant',
          content: fallback,
          createdAt: createdAtAfter(messages),
        });
      }
    }
    chatProviderPhase(set, conversationId, controller, 'settling');
    setConversationState(set, conversationId, (previous) => ({
      messages: [...previous.messages, ...messages],
      streamingBlocks: [],
      error: null,
    }));
    messages.forEach((message) => queueTerminalMessage(message, message.referenceIds));
    await finishTurn(
      stopped ? 'stopped' : 'completed',
      stopped ? chatInterruptionReason(controller.signal) : format.completedReason
    );
    return stopped ? 'stopped' : 'completed';
  }

  const { signal } = controller;
  const { workflowId, runId } = request;
  const unsubscribe = bridge.onTurnEvent((event) => {
    if (
      event.workflowId === workflowId &&
      event.runId === runId &&
      event.turnId === request.turnId
    ) {
      eventQueue.enqueue(async () => {
        if (event.kind === 'text_delta') updateText(event.delta);
        else await appendTool(event);
      });
    }
  });
  const stop = () => {
    void bridge.stopTurn({ workflowId, runId, turnId: request.turnId }).catch(() => undefined);
  };
  try {
    signal.addEventListener('abort', stop, { once: true });
    const result = await bridge.startTurn(request);
    await eventQueue.drain();
    if (isFailedTurn(result) && !signal.aborted) {
      await keepPartialMessages();
      throw failureError(result);
    }
    if (result.ok && result.text !== completeText) {
      await keepPartialMessages();
      throw incompleteStreamError();
    }
    return await finish(signal.aborted || (result.ok && result.outcome === 'stopped'));
  } finally {
    signal.removeEventListener('abort', stop);
    unsubscribe();
  }
}

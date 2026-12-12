import {
  cliAssistantText,
  cliAssistantTextDelta,
  isCliTerminalFailureDiagnostic,
  isCodexAccountModelRejection,
} from '../../../shared/cli-assistant-text';
import { isReferenceCreationTool } from '../references/constants';
import type { AgentTraceEventShape } from '../../../platform';
import { isChatVisibleAgentTraceEvent } from '../../../shared/chat-visible-trace';
import type { ChatMessage, ContentBlock } from '../orchestration/chat-types';
import { getEntityReferencesByIds } from '../../../db/entity-references';
import { isHistoryReactivatableTool } from '../../../shared/tool-history-policy';
import {
  reconcileTraceToolCalls,
  shouldReplaceTraceLifecycle,
} from '../../../shared/cli-trace-lifecycle';

export interface CliTranscriptAccumulator {
  readonly blocks: ContentBlock[];
  readonly indexedItems: number;
  append(event: AgentTraceEventShape): void;
  clear(): void;
}

export function createCliTranscriptAccumulator(): CliTranscriptAccumulator {
  type TranscriptBlock = Extract<ContentBlock, { type: 'assistant_text' | 'trace' }>;
  const blocks: TranscriptBlock[] = [];
  const items = new Map<string, { index: number; firstSequence: number }>();
  const keyForBlock = (block: TranscriptBlock) =>
    block.event.providerItemId
      ? `${block.type}:${block.event.transport}:${block.event.providerItemId}`
      : null;
  return {
    blocks,
    get indexedItems() {
      return items.size;
    },
    append(event) {
      const assistantDelta = cliAssistantTextDelta(event);
      const assistantText =
        assistantDelta !== null ? assistantDelta : cliAssistantText(event);
      const block: TranscriptBlock =
        assistantText !== null
          ? {
              type: 'assistant_text',
              id: event.providerItemId
                ? `assistant-text:${event.transport}:${event.providerItemId}`
                : `assistant-text:${event.transport}:sequence-${event.sequence}`,
              event,
              content: assistantText,
            }
          : { type: 'trace', event };
      const key = keyForBlock(block);
      const item = key ? items.get(key) : undefined;
      if (!item) {
        let index = blocks.length;
        while (index > 0) {
          const previous = blocks[index - 1];
          const previousKey = keyForBlock(previous);
          const shiftedItem = previousKey ? items.get(previousKey) : undefined;
          if ((shiftedItem?.firstSequence ?? previous.event.sequence) <= event.sequence) break;
          if (shiftedItem) shiftedItem.index = index;
          index--;
        }
        blocks.splice(index, 0, block);
        if (key) items.set(key, { index, firstSequence: event.sequence });
        return;
      }
      const existing = blocks[item.index];
      if (
        existing.type === 'assistant_text' &&
        block.type === 'assistant_text' &&
        assistantDelta !== null
      ) {
        const combined = existing.content + assistantDelta;
        blocks[item.index] = {
          ...block,
          event: { ...event, display: { ...event.display, text: combined } },
          content: combined,
        };
        return;
      }
      if (existing.type === 'trace' && block.type === 'trace') {
        if (!shouldReplaceTraceLifecycle(existing.event, event)) return;
        const toolCalls = reconcileTraceToolCalls(existing.event.toolCalls, event.toolCalls);
        const mergedEvent =
          event.display.textDelta === true && typeof event.display.text === 'string'
            ? {
                ...event,
                display: {
                  ...event.display,
                  text: `${existing.event.display.text ?? ''}${event.display.text}`,
                },
              }
            : event;
        block.event = toolCalls ? { ...mergedEvent, toolCalls } : mergedEvent;
      }
      blocks[item.index] = block;
    },
    clear() {
      blocks.length = 0;
      items.clear();
    },
  };
}

export function isCliTranscriptTraceEvent(event: AgentTraceEventShape): boolean {
  if (
    isCliTerminalFailureDiagnostic(event) ||
    (event.display.kind === 'error' &&
      !event.toolCalls?.length &&
      isCodexAccountModelRejection(event.display.text ?? ''))
  )
    return false;
  return (
    Boolean(cliAssistantTextDelta(event)) ||
    Boolean(cliAssistantText(event)) ||
    Boolean(event.toolCalls?.length) ||
    isChatVisibleAgentTraceEvent(event)
  );
}

type MaterializedCliCompletion =
  | { kind: 'reference'; toolName: string; callId: string; referenceId: string; input: unknown }
  | { kind: 'history-tool'; callId: string; toolName: string; input: unknown; output: unknown };

export async function materializeCliToolBlocks(
  blocks: ContentBlock[],
  turnId?: string | null
): Promise<ContentBlock[]> {
  const requestsByCallId = new Map<string, { name: string; mcpServer: string; input: unknown }>();
  const completionsByBlock = new Map<number, MaterializedCliCompletion[]>();
  const seenCompletions = new Set<string>();

  blocks.forEach((block, blockIndex) => {
    if (block.type !== 'trace') return;
    for (const call of block.event.toolCalls ?? []) {
      const name = canonicalCliToolName(call.name);
      if (call.mcpServer !== 'dnaforge') continue;
      if (call.status === 'requested' || call.status === 'running') {
        const prior = requestsByCallId.get(call.id);
        requestsByCallId.set(call.id, {
          name,
          mcpServer: call.mcpServer,
          input: call.input ?? prior?.input ?? {},
        });
        continue;
      }
      if (call.status === 'failed') {
        requestsByCallId.delete(call.id);
        continue;
      }
      const request = requestsByCallId.get(call.id);
      requestsByCallId.delete(call.id);
      if (request && (request.name !== name || request.mcpServer !== call.mcpServer)) continue;
      const input = call.input ?? request?.input ?? null;
      const completionKey = `${name}:${call.id}`;
      if (seenCompletions.has(completionKey)) continue;
      const entries = completionsByBlock.get(blockIndex) ?? [];

      if (isReferenceCreationTool(name)) {
        if (!request) continue;
        const referenceId = findReferenceId(call.output);
        if (!referenceId) continue;
        entries.push({ kind: 'reference', toolName: name, callId: call.id, referenceId, input });
      } else if (isHistoryReactivatableTool(name)) {
        entries.push({
          kind: 'history-tool',
          callId: call.id,
          toolName: name,
          input,
          output: call.output ?? null,
        });
      } else {
        continue;
      }

      seenCompletions.add(completionKey);
      completionsByBlock.set(blockIndex, entries);
    }
  });

  const referenceIds = [
    ...new Set(
      [...completionsByBlock.values()].flatMap((entries) =>
        entries.flatMap((entry) => (entry.kind === 'reference' ? [entry.referenceId] : []))
      )
    ),
  ];

  let referencesById = new Map<
    string,
    Awaited<ReturnType<typeof getEntityReferencesByIds>>[number]
  >();
  if (referenceIds.length > 0) {
    try {
      const references = await getEntityReferencesByIds(referenceIds);
      referencesById = new Map(references.map((reference) => [reference.id, reference]));
    } catch (error) {
      console.warn('[Chat] Failed to load completed CLI create_reference rows:', error);
    }
  }
  let createdAtOffset = 0;

  return blocks.flatMap((block, blockIndex): ContentBlock[] => {
    const completions = completionsByBlock.get(blockIndex) ?? [];
    const materializedBlocks = completions.flatMap((completion): ContentBlock[] => {
      if (completion.kind === 'history-tool') {
        const message: ChatMessage = {
          id: crypto.randomUUID(),
          turnId: turnId ?? null,
          role: 'tool',
          toolName: completion.toolName,
          toolCallId: completion.callId,
          content: JSON.stringify({
            input: completion.input,
            output: completion.output,
            isError: false,
          }),
          createdAt: Date.now() + createdAtOffset++,
        };
        return [{ type: 'tool', message }];
      }

      const reference = referencesById.get(completion.referenceId);
      if (!reference) return [];
      const message: ChatMessage = {
        id: crypto.randomUUID(),
        turnId: turnId ?? null,
        role: 'tool',
        toolName: completion.toolName,
        toolCallId: completion.callId,
        content: JSON.stringify({
          input: completion.input,
          output: { referenceId: completion.referenceId },
          isError: false,
          referenceData: reference,
        }),
        createdAt: Date.now() + createdAtOffset++,
      };
      return [{ type: 'ref', reference, message }];
    });
    return [block, ...materializedBlocks];
  });
}

export function findReferenceId(value: unknown, depth = 0): string | null {
  if (depth > 8 || !isRecord(value)) return null;
  if (value.ok === false || value.isError === true) return null;
  if (
    typeof value.referenceId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.referenceId)
  ) {
    return value.referenceId;
  }
  for (const nested of Object.values(value)) {
    const found = findReferenceId(nested, depth + 1);
    if (found) return found;
  }
  return null;
}

function canonicalCliToolName(name: string): string {
  const dnaforgePrefix = 'mcp__dnaforge__';
  return name.startsWith(dnaforgePrefix) ? name.slice(dnaforgePrefix.length) : name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

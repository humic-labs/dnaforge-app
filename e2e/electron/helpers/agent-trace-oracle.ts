import type { ProviderTraceEvent } from '../../../apps/desktop/src/main/agent-sdk/trace-adapter';
import { redactProviderSecrets } from '../../../apps/desktop/src/main/agent-sdk/trace-adapter';

export type { ProviderTraceEvent } from '../../../apps/desktop/src/main/agent-sdk/trace-adapter';
export type ProviderTraceEventLike = ProviderTraceEvent;

export const SHELL_TOOL_RE = /bash|shell|python|biopython|samtools|cat/i;

const DNAFORGE_PREFIX = /^mcp__dnaforge__/;

export function deprefixToolName(name: string): string {
  return name.replace(DNAFORGE_PREFIX, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function toolNamesFromEvent(event: ProviderTraceEvent): string[] {
  if (event.display?.kind !== 'tool') return [];
  const names = new Set<string>();
  const raw = event.raw as
    | {
        item?: { tool?: unknown };
        message?: { content?: Array<{ type?: unknown; name?: unknown }> };
      }
    | undefined;

  const codexTool = raw?.item?.tool;
  if (typeof codexTool === 'string' && codexTool) names.add(codexTool);

  const content = raw?.message?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (
        (block?.type === 'tool_use' || block?.type === 'server_tool_use') &&
        typeof block?.name === 'string' &&
        block.name
      ) {
        names.add(block.name);
      }
    }
  }

  if (typeof event.display?.text === 'string' && event.display.text) {
    for (const part of event.display.text.split(',')) {
      const trimmed = part.trim();
      if (trimmed) names.add(trimmed);
    }
  }

  return [...names].map(deprefixToolName);
}

export function hasCommandEvent(events: ProviderTraceEvent[]): boolean {
  return events.some((e) => e.display?.kind === 'command');
}

const TURN_FAILURE_EVENT_TYPES = new Set(['error', 'turn.failed', 'thread.error']);

export function findTurnFailure(events: ProviderTraceEvent[]): ProviderTraceEvent | undefined {
  return events.find((e) => TURN_FAILURE_EVENT_TYPES.has(String(e.providerEventType ?? '')));
}

export function turnErrored(events: ProviderTraceEvent[]): boolean {
  return findTurnFailure(events) !== undefined;
}

export type ToolCallStatus = 'started' | 'completed' | 'failed' | 'unknown';
export type ToolCallKind = 'tool' | 'command';

export interface CanonicalToolCall {
  name: string;

  args: Record<string, unknown>;

  status: ToolCallStatus;
  kind: ToolCallKind;

  providerItemId?: string;

  sequence: number;

  rawName?: string;
}

const STATUS_RANK: Record<ToolCallStatus, number> = {
  unknown: 0,
  started: 1,
  completed: 2,
  failed: 3,
};

function normalizeStatus(status: unknown, terminal?: 'completed' | 'failed'): ToolCallStatus {
  const s = typeof status === 'string' ? status.toLowerCase().replace(/[-\s]/g, '_') : '';
  if (terminal === 'failed' || s === 'failed' || s === 'error') return 'failed';
  if (s === 'completed' || s === 'success' || s === 'succeeded' || s === 'done') return 'completed';
  if (
    s === 'running' ||
    s === 'in_progress' ||
    s === 'started' ||
    s === 'pending' ||
    s === 'requested'
  )
    return 'started';
  if (terminal === 'completed') return 'completed';
  return 'unknown';
}

function mergeStatus(a: ToolCallStatus, b: ToolCallStatus): ToolCallStatus {
  return STATUS_RANK[b] > STATUS_RANK[a] ? b : a;
}

function commandText(command: unknown): string | undefined {
  if (typeof command === 'string') return command;
  if (Array.isArray(command)) {
    const parts = command
      .map((entry) =>
        typeof entry === 'string'
          ? /\s/.test(entry)
            ? JSON.stringify(entry)
            : entry
          : typeof entry === 'number' || typeof entry === 'boolean'
            ? String(entry)
            : undefined
      )
      .filter((entry): entry is string => Boolean(entry));
    return parts.length > 0 ? parts.join(' ') : undefined;
  }
  return undefined;
}

export function toolCallArgs(source: unknown): Record<string, unknown> {
  if (!isRecord(source)) return {};
  const raw =
    'input' in source && source.input !== undefined
      ? source.input
      : 'arguments' in source
        ? source.arguments
        : undefined;
  if (raw === undefined) return {};
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isRecord(raw) ? raw : {};
}

function upsert(map: Map<string, CanonicalToolCall>, key: string, next: CanonicalToolCall): void {
  const prev = map.get(key);
  if (!prev) {
    map.set(key, next);
    return;
  }

  if (Object.keys(next.args).length > 0) {
    prev.args = { ...prev.args, ...next.args };
  }
  prev.status = mergeStatus(prev.status, next.status);
  if (next.rawName && !prev.rawName) prev.rawName = next.rawName;
}

export function canonicalToolCalls(events: ProviderTraceEvent[]): CanonicalToolCall[] {
  const byKey = new Map<string, CanonicalToolCall>();

  const claudeResultErrors = new Map<string, boolean>();
  for (const event of events) {
    const raw = event.raw;
    if (!isRecord(raw)) continue;
    const message = raw.message;
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (
        isRecord(block) &&
        block.type === 'tool_result' &&
        typeof block.tool_use_id === 'string'
      ) {
        claudeResultErrors.set(block.tool_use_id, block.is_error === true);
      }
    }
  }

  for (const event of events) {
    const seq = event.sequence;
    const raw = event.raw;
    const kind = event.display?.kind;

    if (event.transport === 'grok-acp' && event.toolCalls?.length) {
      for (const [index, call] of event.toolCalls.entries()) {
        const id = call.id || event.providerItemId || `grok-${seq}-${index}`;
        const args = toolCallArgs({ input: call.input });
        const command = kind === 'command' && !call.mcpServer;
        upsert(byKey, `grok:${id}`, {
          name: command ? (commandText(args.command) ?? call.name) : deprefixToolName(call.name),
          rawName: call.name,
          args,
          status: normalizeStatus(call.status, event.terminal),
          kind: command ? 'command' : 'tool',
          providerItemId: id,
          sequence: seq,
        });
      }
      continue;
    }

    if (kind === 'command' && isRecord(raw) && isRecord(raw.item)) {
      const item = raw.item;
      const id = typeof item.id === 'string' ? item.id : `cmd-${seq}`;
      upsert(byKey, `codex-cmd:${id}`, {
        name: commandText(item.command) ?? 'command',
        args: toolCallArgs(item),
        status: normalizeStatus(item.status, event.terminal),
        kind: 'command',
        providerItemId: id,
        sequence: seq,
      });
      continue;
    }

    if (kind !== 'tool') continue;

    if (isRecord(raw) && isRecord(raw.item) && typeof raw.item.tool === 'string') {
      const item = raw.item;
      const tool = item.tool as string;
      const id = typeof item.id === 'string' ? item.id : `tool-${seq}`;
      upsert(byKey, `codex:${id}`, {
        name: deprefixToolName(tool),
        rawName: tool,
        args: toolCallArgs(item),
        status: normalizeStatus(item.status, event.terminal),
        kind: 'tool',
        providerItemId: id,
        sequence: seq,
      });
      continue;
    }

    if (isRecord(raw) && isRecord(raw.message) && Array.isArray(raw.message.content)) {
      let matched = false;
      let sawToolResult = false;
      for (const block of raw.message.content) {
        if (!isRecord(block)) continue;
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          sawToolResult = true;
          continue;
        }
        if (block.type !== 'tool_use' && block.type !== 'server_tool_use') continue;
        if (typeof block.name !== 'string') continue;
        matched = true;
        const id = typeof block.id === 'string' ? block.id : `${block.name}-${seq}`;
        const isErr = claudeResultErrors.get(id);
        const status: ToolCallStatus =
          isErr === true ? 'failed' : isErr === false ? 'completed' : 'started';
        upsert(byKey, `claude:${id}`, {
          name: deprefixToolName(block.name),
          rawName: block.name,
          args: toolCallArgs(block),
          status,
          kind: 'tool',
          providerItemId: id,
          sequence: seq,
        });
      }

      if (matched || sawToolResult) continue;
    }

    for (const name of toolNamesFromEvent(event)) {
      upsert(byKey, `text:${name}:${seq}`, {
        name,
        args: {},
        status: normalizeStatus(undefined, event.terminal),
        kind: 'tool',
        sequence: seq,
      });
    }
  }

  return [...byKey.values()].sort((a, b) => a.sequence - b.sequence);
}

export const SCORED_ARG_KEYS = ['refId', 'start', 'end', 'path'] as const;

export function scoredArgKeysSurviveRedaction(): boolean {
  const probe = {
    refId: 'sel-fmp16-abc123',
    start: 588098,
    end: 588379,
    path: '/w/yeast/chrIV.gb',
  };
  const redacted = redactProviderSecrets(probe);
  return SCORED_ARG_KEYS.every((key) => redacted[key] === probe[key]);
}

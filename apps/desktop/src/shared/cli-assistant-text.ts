interface AssistantTrace {
  transport?: string;
  providerItemId?: string;
  sequence?: number;
  terminal?: string;
  display: { kind: string; text?: string; textDelta?: boolean };
  raw?: unknown;
  toolCalls?: readonly unknown[];
}
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function cliAssistantTextDelta(event: AssistantTrace): string | null {
  if (event.display.kind !== 'assistant_text' || event.display.textDelta !== true) return null;
  return typeof event.display.text === 'string' && event.display.text.length > 0
    ? event.display.text
    : null;
}
export function cliAssistantText(event: AssistantTrace): string | null {
  if (event.display.kind !== 'assistant_text') return null;
  const raw = record(event.raw);
  const item = record(raw?.item);
  const content = record(raw?.message)?.content;
  const claudeText =
    raw?.type === 'assistant' && Array.isArray(content)
      ? content
          .map(record)
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block!.text as string)
          .join('\n')
      : undefined;
  const text = typeof item?.text === 'string' ? item.text : (claudeText ?? event.display.text);
  return text?.trim() || null;
}
export function createCliAssistantTextAccumulator(): {
  append(event: AssistantTrace): void;
  text(): string;
} {
  const items = new Map<string, string>();
  return {
    append(event) {
      const key = `${event.transport}:${event.providerItemId ?? `sequence-${event.sequence}`}`;
      const delta = cliAssistantTextDelta(event);
      if (delta !== null) {
        items.set(key, (items.get(key) ?? '') + delta);
        return;
      }
      const text = cliAssistantText(event);
      if (text) items.set(key, text);
    },
    text: () =>
      [...items.values()]
        .map((value) => value.trim())
        .filter(Boolean)
        .join('\n'),
  };
}

export function isCliTerminalFailureDiagnostic(event: AssistantTrace): boolean {
  return event.terminal === 'failed' && event.display.kind === 'error' && !event.toolCalls?.length;
}

export function isCodexAccountModelRejection(text: string): boolean {
  return (
    /ChatGPT\s+account/iu.test(text) && /model.{0,200}(?:not supported|unsupported)/iu.test(text)
  );
}

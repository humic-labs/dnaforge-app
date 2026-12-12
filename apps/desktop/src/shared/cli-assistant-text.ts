interface AssistantTrace {
  terminal?: string;
  display?: unknown;
  raw?: unknown;
  toolCalls?: readonly unknown[];
}
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function cliAssistantTextDelta(event: AssistantTrace): string | null {
  const display = record(event.display);
  if (display?.kind !== 'assistant_text' || display.textDelta !== true) return null;
  return typeof display.text === 'string' && display.text.length > 0 ? display.text : null;
}
export function cliAssistantText(event: AssistantTrace): string | null {
  const display = record(event.display);
  if (display?.kind !== 'assistant_text') return null;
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
  const text = typeof item?.text === 'string' ? item.text : (claudeText ?? display.text);
  return typeof text === 'string' ? text.trim() || null : null;
}
export function isCliTerminalFailureDiagnostic(event: AssistantTrace): boolean {
  return (
    event.terminal === 'failed' &&
    record(event.display)?.kind === 'error' &&
    !event.toolCalls?.length
  );
}

export function isCodexAccountModelRejection(text: string): boolean {
  return (
    /ChatGPT\s+account/iu.test(text) && /model.{0,200}(?:not supported|unsupported)/iu.test(text)
  );
}

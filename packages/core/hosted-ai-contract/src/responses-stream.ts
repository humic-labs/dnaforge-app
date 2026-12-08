import { createBoundedSseFramer, type HostedSseDecoderLimits } from './sse.js';

export interface ResponsesFrame {
  readonly type: string;
  readonly data: Record<string, unknown>;
}

function parseResponsesSseFrame(raw: string): ResponsesFrame | null {
  let type = '';
  const dataLines: string[] = [];
  for (const line of raw.split('\r\n').join('\n').split('\n')) {
    if (line.startsWith(':') || line.length === 0) continue;
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  const payload = dataLines.join('\n');
  if (payload === '' || payload === '[DONE]') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new ResponsesStreamError('the provider sent a frame that is not JSON');
  }
  return { type, data: parsed as Record<string, unknown> };
}

function wrapStreamError(error: unknown): ResponsesStreamError {
  if (error instanceof ResponsesStreamError) return error;
  return new ResponsesStreamError(
    error instanceof Error ? error.message : 'the provider stream failed'
  );
}

export async function* readResponsesFrames(
  body: ReadableStream<Uint8Array>,
  limits?: HostedSseDecoderLimits
): AsyncGenerator<ResponsesFrame> {
  const decoder = new TextDecoder();
  const framer = createBoundedSseFramer(parseResponsesSseFrame, limits);
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let frames: ResponsesFrame[];
      try {
        frames = framer.push(decoder.decode(value, { stream: true }));
      } catch (error) {
        throw wrapStreamError(error);
      }
      for (const frame of frames) yield frame;
    }
    let tailFrames: ResponsesFrame[];
    try {
      const trailingText = decoder.decode();
      tailFrames = [
        ...(trailingText.length > 0 ? framer.push(trailingText) : []),
        ...framer.finish(),
      ];
    } catch (error) {
      throw wrapStreamError(error);
    }
    for (const frame of tailFrames) yield frame;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class ResponsesStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResponsesStreamError';
  }
}

export interface ReportedUsage {
  readonly status: 'reported' | 'missing';
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly reasoningTokens: number | null;
}

export function readUsage(response: unknown): ReportedUsage {
  const usage = (response as { usage?: Record<string, unknown> } | null)?.usage ?? {};
  const asNonNegativeSafeInteger = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value === 0
        ? 0
        : value
      : null;
  const inputDetails = usage.input_tokens_details as Record<string, unknown> | undefined;
  const outputDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
  const inputTokens = asNonNegativeSafeInteger(usage.input_tokens);
  const outputTokens = asNonNegativeSafeInteger(usage.output_tokens);
  return {
    status: inputTokens !== null || outputTokens !== null ? 'reported' : 'missing',
    inputTokens,
    outputTokens,
    cacheReadTokens: asNonNegativeSafeInteger(inputDetails?.cached_tokens),
    reasoningTokens: asNonNegativeSafeInteger(outputDetails?.reasoning_tokens),
  };
}

export interface AssembledToolCall {
  readonly callId: string;
  readonly name: string;
  readonly input: unknown;
}

export class ToolCallAssembler {
  private readonly open = new Map<string, { callId: string; name: string; args: string }>();

  private resolveItemKey(item: Record<string, unknown>): string {
    if (typeof item.id === 'string' && item.id.length > 0) return item.id;
    if (typeof item.call_id === 'string' && item.call_id.length > 0) return item.call_id;
    throw new ResponsesStreamError('the provider sent a tool call with no item id or call id');
  }

  opened(data: Record<string, unknown>): void {
    const item = data.item as Record<string, unknown> | null;
    if (item?.type !== 'function_call' && item?.type !== 'custom_tool_call') return;
    const key = this.resolveItemKey(item);
    this.open.set(key, {
      callId: typeof item.call_id === 'string' ? item.call_id : '',
      name: typeof item.name === 'string' ? item.name : '',
      args:
        typeof item.arguments === 'string'
          ? item.arguments
          : typeof item.input === 'string'
            ? item.input
            : '',
    });
  }

  delta(data: Record<string, unknown>): void {
    const key =
      typeof data.item_id === 'string' && data.item_id.length > 0
        ? data.item_id
        : typeof data.call_id === 'string' && data.call_id.length > 0
          ? data.call_id
          : null;
    if (!key) return;
    const entry = this.open.get(key);
    if (entry && typeof data.delta === 'string') entry.args += data.delta;
  }

  closed(data: Record<string, unknown>): AssembledToolCall | null {
    const item = data.item as Record<string, unknown> | null;
    if (item?.type !== 'function_call' && item?.type !== 'custom_tool_call') return null;
    const itemKey = this.resolveItemKey(item);
    const entry = this.open.get(itemKey);
    this.open.delete(itemKey);
    const callId = entry?.callId || (typeof item.call_id === 'string' ? item.call_id : '');
    const name = entry?.name || (typeof item.name === 'string' ? item.name : '');
    const complete =
      typeof item.arguments === 'string'
        ? item.arguments
        : typeof item.input === 'string'
          ? item.input
          : '';
    const raw = complete !== '' ? complete : (entry?.args ?? '');
    if (callId === '' || name === '') {
      throw new ResponsesStreamError('the provider sent a tool call with no call id or no name');
    }
    let input: unknown = {};
    try {
      input = raw === '' ? {} : JSON.parse(raw);
    } catch {
      throw new ResponsesStreamError('the provider sent tool arguments that are not JSON');
    }
    return { callId, name, input };
  }
}

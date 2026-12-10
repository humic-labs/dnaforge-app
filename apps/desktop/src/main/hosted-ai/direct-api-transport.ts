import { app } from 'electron';
import {
  jsonSchema,
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import type { JSONSchema7, JSONValue } from '@ai-sdk/provider';
import {
  HOSTED_TOOL_DISCOVERY_NAME,
  hostedResponsesFunctionWireName,
  type HostedFinishReason,
  type HostedResponsesTool,
  type HostedToolChoice,
  type HostedUsage,
} from '@waypoint/hosted-ai-contract';

import {
  CUSTOM_PROVIDERS_SETTING_KEY,
  PROVIDERS,
  createModelFromProviderMeta,
  customProviderMeta,
  normalizeCustomProviderDefinition,
  type CustomProviderDefinition,
  type ProviderMeta,
  type ProviderName,
} from '../../shared/ai-providers';
import { resolveDevAiEnvKey } from '../../shared/dev-ai-env-keys';
import {
  formatProviderErrorMessage,
  nestedErrorMessage,
  providerResponseMessage,
} from '../../shared/provider-error-message';
import { isUnknownRecord } from '../../shared/unknown-record';
import { KEYRING_SERVICE } from '../../shared/keyring-service';
import type { HostedResponsesStepInput } from '../hosted-codex/hosted-gateway-workflow';
import { getDb } from '../ipc/database';
import { readCredential } from '../ipc/keyring';
import {
  NativeRunnerStepError,
  type ModelStepTransport,
  type NativeRunnerStepEvent,
} from './model-step-transport';

const DISCOVERY_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);
const REQUEST_USER_INPUT_TOOL_NAME = 'request_user_input';

type AssistantMessagePart =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool-call';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly input: unknown;
    };

type ToolResultOutputShape =
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'json'; readonly value: JSONValue };

type ToolMessagePart = {
  readonly type: 'tool-result';
  readonly toolCallId: string;
  readonly toolName: string;
  readonly output: ToolResultOutputShape;
};

export interface DirectApiTransportOptions {
  readonly provider: ProviderName;
  readonly model: string;
  readonly readCredential?: (service: string, account: string) => Promise<string | null>;
  readonly readSetting?: (key: string) => string | null;
  readonly createModel?: (
    provider: ProviderMeta,
    apiKey: string,
    modelId?: string
  ) => LanguageModel;
  readonly streamTextFn?: typeof streamText;
  readonly env?: Record<string, string | undefined>;
  readonly isPackaged?: boolean;
}

function isTruthyEnv(value: string | undefined): boolean {
  return ['1', 'true', 'yes'].includes((value ?? '').trim().toLowerCase());
}

function looksLikeRealKey(key: string): boolean {
  if (key.length < 10) return false;
  const lower = key.toLowerCase();
  return !lower.includes('your-') && !lower.includes('paste-') && !lower.includes('-here');
}

function defaultReadSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value?: unknown }
    | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

function defaultIsPackaged(): boolean {
  try {
    return app.isPackaged;
  } catch {
    return false;
  }
}

function resolveProviderMeta(
  providerName: ProviderName,
  readSetting: (key: string) => string | null
): ProviderMeta {
  const builtIn = PROVIDERS.find((provider) => provider.name === providerName);
  if (builtIn) return builtIn;
  if (!providerName.startsWith('custom:')) {
    throw new NativeRunnerStepError('invalid_request', `Unknown provider "${providerName}".`);
  }
  const raw = readSetting(CUSTOM_PROVIDERS_SETTING_KEY);
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const candidate of parsed) {
          if (!isUnknownRecord(candidate)) continue;
          try {
            const normalized = normalizeCustomProviderDefinition(
              candidate as unknown as CustomProviderDefinition
            );
            if (normalized.id === providerName) {
              return customProviderMeta(normalized);
            }
          } catch {}
        }
      }
    } catch {}
  }
  throw new NativeRunnerStepError(
    'invalid_request',
    `No configuration found for provider "${providerName}".`
  );
}

async function resolveProviderApiKey(
  meta: ProviderMeta,
  deps: {
    readonly readCredential: (service: string, account: string) => Promise<string | null>;
    readonly env: Record<string, string | undefined>;
    readonly isPackaged: boolean;
  }
): Promise<string> {
  const stored = await deps.readCredential(KEYRING_SERVICE, meta.credential.keyringAccount);
  if (stored && stored.trim().length > 0) {
    return stored.trim();
  }
  const devEnvEnabled =
    !deps.isPackaged &&
    deps.env.NODE_ENV !== 'production' &&
    isTruthyEnv(deps.env.VITE_DNAFORGE_ENABLE_DEV_AI_ENV_KEYS);
  if (devEnvEnabled) {
    const devKey = resolveDevAiEnvKey(meta.credential.envVar, {
      enabled: true,
      fileEnv: {},
      processEnv: deps.env,
    }).trim();
    if (devKey && looksLikeRealKey(devKey)) {
      return devKey;
    }
  }
  throw new NativeRunnerStepError('missing_api_key', `No API key configured for ${meta.label}.`);
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
      continue;
    }
    if (!isUnknownRecord(part)) continue;
    if (typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join('');
}

function parseFunctionArguments(raw: unknown): unknown {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      return JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  return raw ?? {};
}

function toToolResultOutput(raw: unknown): ToolResultOutputShape {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object') {
        return { type: 'json', value: parsed as JSONValue };
      }
    } catch {}
    return { type: 'text', value: raw };
  }
  if (raw !== null && typeof raw === 'object') {
    return { type: 'json', value: raw as JSONValue };
  }
  return { type: 'text', value: raw === undefined ? '' : String(raw) };
}

function translateStepInputToMessages(input: unknown): ModelMessage[] {
  if (!Array.isArray(input)) {
    throw new NativeRunnerStepError('invalid_request', 'Direct API step input must be an array.');
  }

  const messages: ModelMessage[] = [];
  const callIdToToolName = new Map<string, string>();
  let openAssistantParts: AssistantMessagePart[] | null = null;
  let openToolParts: ToolMessagePart[] | null = null;

  const flushAssistant = (): void => {
    if (!openAssistantParts) return;
    if (openAssistantParts.length > 0) {
      messages.push({ role: 'assistant', content: openAssistantParts });
    }
    openAssistantParts = null;
  };

  const flushTool = (): void => {
    if (!openToolParts) return;
    if (openToolParts.length > 0) {
      messages.push({ role: 'tool', content: openToolParts });
    }
    openToolParts = null;
  };

  for (const item of input) {
    if (!isUnknownRecord(item)) continue;
    const itemType = item.type;

    if (itemType === 'reasoning') {
      continue;
    }

    if (itemType === 'message') {
      const role = item.role;
      const text = extractMessageText(item.content);
      if (role === 'user') {
        flushAssistant();
        flushTool();
        messages.push({ role: 'user', content: text });
      } else if (role === 'assistant') {
        flushTool();
        if (!openAssistantParts) openAssistantParts = [];
        if (text.length > 0) {
          openAssistantParts.push({ type: 'text', text });
        }
      } else if (role === 'system') {
        flushAssistant();
        flushTool();
        messages.push({ role: 'system', content: text });
      }
      continue;
    }

    if (itemType === 'function_call') {
      const callId = typeof item.call_id === 'string' ? item.call_id : '';
      const name = typeof item.name === 'string' ? item.name : '';
      if (!callId || !name) continue;
      flushTool();
      callIdToToolName.set(callId, name);
      if (!openAssistantParts) openAssistantParts = [];
      openAssistantParts.push({
        type: 'tool-call',
        toolCallId: callId,
        toolName: name,
        input: parseFunctionArguments(item.arguments),
      });
      continue;
    }

    if (itemType === 'function_call_output') {
      const callId = typeof item.call_id === 'string' ? item.call_id : '';
      if (!callId) continue;
      flushAssistant();
      const toolName = callIdToToolName.get(callId) ?? 'unknown_tool';
      if (!openToolParts) openToolParts = [];
      openToolParts.push({
        type: 'tool-result',
        toolCallId: callId,
        toolName,
        output: toToolResultOutput(item.output),
      });
    }
  }

  flushAssistant();
  flushTool();
  return messages;
}

function buildToolSet(tools: readonly HostedResponsesTool[] | undefined): ToolSet | undefined {
  if (!tools || tools.length === 0) return undefined;
  const toolSet: ToolSet = {};
  for (const definition of tools) {
    if (definition.type !== 'function' || typeof definition.name !== 'string' || !definition.name) {
      continue;
    }
    toolSet[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(
        (definition.parameters ?? { type: 'object', properties: {} }) as JSONSchema7
      ),
    });
  }
  return Object.keys(toolSet).length > 0 ? toolSet : undefined;
}

function translateToolChoice(
  toolChoice: HostedToolChoice | undefined
): 'auto' | 'none' | 'required' | { type: 'tool'; toolName: string } | undefined {
  if (!toolChoice) return undefined;
  if (toolChoice.type === 'tool') {
    return { type: 'tool', toolName: toolChoice.toolName };
  }
  return toolChoice.type;
}

function isChildToolName(name: string): boolean {
  return (
    name === HOSTED_TOOL_DISCOVERY_NAME ||
    name === DISCOVERY_WIRE_NAME ||
    name === REQUEST_USER_INPUT_TOOL_NAME
  );
}

function normalizeFinishReason(
  finishReason: unknown,
  rawFinishReason: unknown
): HostedFinishReason {
  const unified =
    finishReason === 'stop' ||
    finishReason === 'length' ||
    finishReason === 'content-filter' ||
    finishReason === 'tool-calls' ||
    finishReason === 'error' ||
    finishReason === 'other'
      ? finishReason
      : 'other';
  const raw =
    typeof rawFinishReason === 'string'
      ? rawFinishReason.slice(0, 1_000)
      : typeof finishReason === 'string'
        ? finishReason.slice(0, 1_000)
        : null;
  return { unified, raw };
}

function toHostedUsage(usage: LanguageModelUsage | undefined): HostedUsage {
  const safeInt = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const inputTokens = safeInt(usage?.inputTokens);
  const outputTokens = safeInt(usage?.outputTokens);
  const cacheReadTokens = safeInt(usage?.inputTokenDetails?.cacheReadTokens);
  const cacheWriteTokens = safeInt(usage?.inputTokenDetails?.cacheWriteTokens);
  const reasoningTokens = safeInt(usage?.outputTokenDetails?.reasoningTokens);
  return {
    status: inputTokens !== null || outputTokens !== null ? 'reported' : 'missing',
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
  };
}

function firstProviderErrorField<T>(
  value: unknown,
  read: (record: Record<string, unknown>) => T | null,
  seen = new Set<object>(),
  depth = 0
): T | null {
  if (depth > 4 || !value || typeof value !== 'object' || seen.has(value)) return null;
  seen.add(value);
  const record = value as Record<string, unknown>;
  const direct = read(record);
  if (direct !== null) return direct;
  for (const field of ['lastError', 'cause', 'error'] as const) {
    const result = firstProviderErrorField(record[field], read, seen, depth + 1);
    if (result !== null) return result;
  }
  if (Array.isArray(record.errors)) {
    for (const candidate of [...record.errors].reverse()) {
      const result = firstProviderErrorField(candidate, read, seen, depth + 1);
      if (result !== null) return result;
    }
  }
  return null;
}

function readHttpStatus(record: Record<string, unknown>): number | null {
  for (const field of ['statusCode', 'status'] as const) {
    const candidate = record[field];
    if (
      typeof candidate === 'number' &&
      Number.isInteger(candidate) &&
      candidate >= 100 &&
      candidate <= 599
    ) {
      return candidate;
    }
  }
  return null;
}

function formatProviderError(error: unknown): {
  readonly message: string;
  readonly httpStatusCode: number | null;
} {
  const httpStatusCode = firstProviderErrorField(error, readHttpStatus);
  const detail =
    firstProviderErrorField(error, (record) => providerResponseMessage(record.responseBody)) ||
    nestedErrorMessage(error);
  return {
    message: formatProviderErrorMessage(detail, httpStatusCode, 'Provider request failed.'),
    httpStatusCode,
  };
}

export function createDirectApiTransport(options: DirectApiTransportOptions): ModelStepTransport {
  const readCred = options.readCredential ?? readCredential;
  const readSetting = options.readSetting ?? defaultReadSetting;
  const createModel =
    options.createModel ??
    ((provider, apiKey, modelId) =>
      createModelFromProviderMeta(provider, apiKey, modelId, { directBrowserAccess: false }));
  const streamTextImpl = options.streamTextFn ?? streamText;
  const env = options.env ?? process.env;
  const isPackaged = options.isPackaged ?? defaultIsPackaged();

  return {
    kind: 'direct-api',
    async *step(
      request: HostedResponsesStepInput,
      signal?: AbortSignal
    ): AsyncIterable<NativeRunnerStepEvent> {
      const meta = resolveProviderMeta(options.provider, readSetting);
      const apiKey = await resolveProviderApiKey(meta, {
        readCredential: readCred,
        env,
        isPackaged,
      });
      const messages = translateStepInputToMessages(request.input);
      const tools = buildToolSet(request.tools);
      const toolChoice = tools ? translateToolChoice(request.toolChoice) : undefined;
      const model = createModel(meta, apiKey, options.model);

      let seq = 0;
      const nextSeq = (): number => seq++;

      yield { event: 'accepted', seq: nextSeq() };

      let finished = false;
      let lastStepUsage: LanguageModelUsage | undefined;
      let lastStepFinishReason: unknown;
      let lastStepRawFinishReason: unknown;

      try {
        const result = streamTextImpl({
          model,
          ...(typeof request.instructions === 'string' && request.instructions.length > 0
            ? { system: request.instructions }
            : {}),
          messages,
          ...(tools ? { tools } : {}),
          ...(toolChoice ? { toolChoice } : {}),
          ...(typeof request.maxOutputTokens === 'number'
            ? { maxOutputTokens: request.maxOutputTokens }
            : {}),
          ...(signal ? { abortSignal: signal } : {}),
          stopWhen: stepCountIs(1),
        });

        for await (const part of result.fullStream) {
          if (signal?.aborted) return;
          const record = part as unknown as Record<string, unknown>;
          switch (part.type) {
            case 'text-delta': {
              const delta =
                typeof record.text === 'string'
                  ? record.text
                  : typeof record.delta === 'string'
                    ? record.delta
                    : '';
              if (delta.length > 0) {
                yield { event: 'text_delta', seq: nextSeq(), delta };
              }
              break;
            }
            case 'tool-call': {
              const toolCallId = String(part.toolCallId);
              const toolName = String(part.toolName);
              const input = part.input;
              if (isChildToolName(toolName)) {
                yield {
                  event: 'child_tool_call',
                  seq: nextSeq(),
                  toolCallId,
                  name: toolName,
                  input,
                };
              } else {
                yield {
                  event: 'tool_call',
                  seq: nextSeq(),
                  toolCallId,
                  name: toolName,
                  input,
                };
              }
              break;
            }
            case 'finish-step': {
              lastStepUsage = part.usage;
              lastStepFinishReason = part.finishReason;
              lastStepRawFinishReason = part.rawFinishReason;
              break;
            }
            case 'finish': {
              finished = true;
              yield {
                event: 'finish',
                seq: nextSeq(),
                outcome: 'completed',
                usage: toHostedUsage(part.totalUsage ?? lastStepUsage),
                finishReason: normalizeFinishReason(
                  part.finishReason ?? lastStepFinishReason,
                  part.rawFinishReason ?? lastStepRawFinishReason
                ),
              };
              return;
            }
            case 'abort': {
              if (signal?.aborted) return;
              yield {
                event: 'error',
                seq: nextSeq(),
                code: 'provider_error',
                message:
                  typeof part.reason === 'string' && part.reason.trim().length > 0
                    ? part.reason.trim()
                    : 'Provider request was aborted.',
                httpStatusCode: null,
              };
              return;
            }
            case 'error': {
              if (signal?.aborted) return;
              const formatted = formatProviderError(part.error);
              yield {
                event: 'error',
                seq: nextSeq(),
                code: 'provider_error',
                message: formatted.message,
                httpStatusCode: formatted.httpStatusCode,
              };
              return;
            }
            default:
              break;
          }
        }

        if (signal?.aborted) return;
        if (!finished && (lastStepUsage !== undefined || lastStepFinishReason !== undefined)) {
          yield {
            event: 'finish',
            seq: nextSeq(),
            outcome: 'completed',
            usage: toHostedUsage(lastStepUsage),
            finishReason: normalizeFinishReason(lastStepFinishReason, lastStepRawFinishReason),
          };
        }
      } catch (cause) {
        if (signal?.aborted) return;
        const formatted = formatProviderError(cause);
        yield {
          event: 'error',
          seq: nextSeq(),
          code: 'provider_error',
          message: formatted.message,
          httpStatusCode: formatted.httpStatusCode,
        };
      }
    },
  };
}

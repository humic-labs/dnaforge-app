import { createHash, randomUUID } from 'node:crypto';
import {
  HOSTED_CODEX_RESERVED_TOOLS,
  HOSTED_REQUEST_SIZE_WARNING_BYTES,
  HOSTED_RESPONSES_MAX_TOOLS,
  HOSTED_TOOL_DISCOVERY_NAME,
  HOSTED_TOOL_TRANSPORT_DEFINITIONS,
  MAX_HOSTED_WHOLE_REQUEST_BYTES,
  hostedResponsesFunctionWireName,
  isHostedNativeToolName,
  type HostedResponsesTool,
} from '@waypoint/hosted-ai-contract';
import {
  NativeRunnerStepError,
  type ModelStepTransport,
  type NativeRunnerStepEvent,
} from './model-step-transport';

import type { HostedCodexTurnResult } from '../../shared/hosted-codex-ipc';
import type { DiscoveryRanker } from '../../shared/discovery-ranking';
import {
  answerCodexRequestUserInput,
  type RequestAgentUserInput,
} from '../agent-sdk/agent-user-input-adapters';
import type { AgentStateCapsuleStore } from '../hosted-codex/agent-state-capsule';
import {
  buildHostedCodexToolCatalog,
  hostedCodexCanonicalToolName,
  hostedCodexWireInputSchema,
  HostedCodexToolCatalogError,
  type HostedCodexTool,
  type HostedCodexToolCatalog,
  type ToolEffect,
} from '../hosted-codex/dynamic-tool-catalog';
import {
  HostedCodexGatewayWorkflowError,
  type HostedResponsesStepInput,
} from '../hosted-codex/hosted-gateway-workflow';
import { createHostedToolDiscovery } from '../hosted-codex/hosted-tool-discovery';
import {
  HostedCodexStreamFailure,
  ResponsesStepFailure,
  type HostedTurnFailure,
  type ResponsesRequestSizeTrace,
  type ResponsesTransportEventShape,
  type ResponsesTransportTrace,
  type ResponsesTransportValueShape,
} from '../hosted-codex/hosted-transport-types';
import { createRunBudget, type RunBudgetLimits } from '../hosted-codex/run-budget';
import {
  dispatchToolCall,
  ToolDispatchError,
  type ToolApprover,
  type ToolExecutor,
} from '../hosted-codex/tool-dispatch';
import {
  observeHostedToolInventory,
  type HostedToolInventoryObservation,
  type HostedToolInventorySummaryCounts,
} from '../hosted-codex/tool-inventory-observation';
import {
  createTurnCoordinator,
  TurnCoordinatorError,
  type TurnCoordinator,
  type TurnOutcome,
} from '../hosted-codex/turn-coordinator';
import { createRecordingTurn, recoverTurn } from '../hosted-codex/turn-recovery';

export const DEFAULT_HOSTED_RUN_BUDGET: RunBudgetLimits = {
  providerAttempts: 24,
  totalTokens: 2_000_000,
  spendMicros: 5_000_000,
  toolCalls: 200,
  mutations: 50,
  parallelEffects: 4,
  compactions: 8,
  recoveries: 3,
  deadlineMs: 30 * 60_000,
};

export const DEFAULT_TOOL_OUTPUT_MAX_BYTES = 10_000;
export const MAX_RETAINED_DISCOVERED_TOOLS = 32;
export const HOSTED_REQUEST_USER_INPUT_TOOL_NAME = 'request_user_input' as const;

const WORKFLOW_ENVELOPE_RESERVE_BYTES = 4_096;
const MAX_TRANSPORT_TRACE_EVENTS = 512;
const MAX_DISCOVERY_PAGE_SIZE = 8;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const DISCOVERY_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);

const DISCOVERY_GUIDANCE =
  'Discover only the next needed application action. Do not enumerate the catalog. ' +
  'When you know an action name, query that exact name. Natural-language searches rank action names, descriptions and operation schemas; ' +
  'use separate queries for separate action names. Invoke returned canonical functions directly. ' +
  'Recent discovered functions remain offered across pages; rediscover an action if it is no longer offered.';

export const HOSTED_REQUEST_USER_INPUT_TOOL_DEFINITION: HostedResponsesTool = Object.freeze({
  type: 'function',
  name: HOSTED_REQUEST_USER_INPUT_TOOL_NAME,
  description:
    'Request user input for one to three short questions and wait for the response. This tool is only available in Default or Plan mode.',
  strict: false,
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: 'Questions to show the user. Prefer 1 and do not exceed 3',
        items: {
          type: 'object',
          properties: {
            header: {
              type: 'string',
              description: 'Short header label shown in the UI (12 or fewer chars).',
            },
            id: {
              type: 'string',
              description: 'Stable identifier for mapping answers (snake_case).',
            },
            options: {
              type: 'array',
              description:
                'Provide 2-3 mutually exclusive choices. Put the recommended option first and suffix its label with "(Recommended)". Do not include an "Other" option in this list; the client will add a free-form "Other" option automatically.',
              items: {
                type: 'object',
                properties: {
                  description: {
                    type: 'string',
                    description: 'One short sentence explaining impact/tradeoff if selected.',
                  },
                  label: {
                    type: 'string',
                    description: 'User-facing label (1-5 words).',
                  },
                },
                required: ['label', 'description'],
                additionalProperties: false,
              },
            },
            question: {
              type: 'string',
              description: 'Single-sentence prompt shown to the user.',
            },
          },
          required: ['id', 'header', 'question', 'options'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  },
});

export type HostedTurnRunnerEvent =
  | { readonly type: 'text_delta'; readonly delta: string }
  | {
      readonly type: 'tool_completed';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly effects: readonly ToolEffect[];
      readonly input: unknown;
      readonly output: unknown;
      readonly isError: boolean;
    };

export interface HostedTurnRunnerResult {
  readonly outcome: TurnOutcome;
  readonly text: string;
  readonly failure?: HostedTurnFailure;
  readonly errorCode?: Extract<HostedCodexTurnResult, { ok: false }>['code'];
  readonly errorMessage?: string;
  readonly httpStatusCode?: number | null;
  readonly stepErrorCode?: string;
}

export interface HostedTurnRunnerOptions {
  readonly workflowId: string;
  readonly runId: string;
  readonly turnId: string;
  readonly store: AgentStateCapsuleStore;
  readonly transport?: ModelStepTransport;
  readonly step?: (
    request: HostedResponsesStepInput,
    signal?: AbortSignal
  ) => AsyncIterable<NativeRunnerStepEvent>;
  readonly developerInstructions?: string;
  readonly priorConversationContext?: string | null;
  readonly attachmentProjection?: string | null;
  readonly allowEffects?: readonly ToolEffect[];
  readonly omitToolNames?: readonly string[];
  readonly catalog?: HostedCodexToolCatalog;
  readonly limits?: RunBudgetLimits;
  readonly maxRequestBytes?: number;
  readonly maxToolOutputBytes?: number;
  readonly promptCacheKey?: string;
  readonly now?: () => number;
  readonly discoverRanker?: DiscoveryRanker;
  readonly onTransportTrace?: (trace: ResponsesTransportTrace) => void;
  readonly onRequestSizeTrace?: (trace: ResponsesRequestSizeTrace) => void;
}

export interface RunHostedNativeTurnOptions {
  readonly message: string;
  readonly conversationId?: string | null;
  readonly signal?: AbortSignal;
  readonly requestUserInput?: RequestAgentUserInput;
  readonly approve: ToolApprover;
  readonly execute: ToolExecutor;
  readonly onEvent?: (event: HostedTurnRunnerEvent) => void;
}

type StreamContractCode =
  | 'event_before_accepted'
  | 'duplicate_accepted'
  | 'sequence_not_advancing'
  | 'event_after_terminal'
  | 'unterminated_stream'
  | 'ill_formed_text'
  | 'provider_continuity_missing'
  | 'provider_continuity_mismatch'
  | 'unknown_event';

class NativeStreamContractError extends Error {
  constructor(
    readonly code: StreamContractCode,
    message: string
  ) {
    super(message);
    this.name = 'NativeStreamContractError';
  }
}

type CollectedStepCall =
  | {
      readonly kind: 'tool_call';
      readonly toolCallId: string;
      readonly canonicalName: string;
      readonly wireName: string;
      readonly input: unknown;
    }
  | {
      readonly kind: 'child_tool_call';
      readonly toolCallId: string;
      readonly name: string;
      readonly wireName: string;
      readonly input: unknown;
    };

type RequestUserInputParams = Parameters<typeof answerCodexRequestUserInput>[0]['params'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
}

function transportValueShape(value: unknown): ResponsesTransportValueShape {
  if (value === null) return { type: 'null' };
  if (typeof value === 'string') {
    return { type: 'string', utf8Bytes: Buffer.byteLength(value, 'utf8') };
  }
  if (typeof value === 'number') return { type: 'number' };
  if (typeof value === 'boolean') return { type: 'boolean' };
  if (Array.isArray(value)) return { type: 'array', length: value.length };
  if (typeof value === 'object') {
    return { type: 'object', fieldCount: Object.keys(value as Record<string, unknown>).length };
  }
  return { type: 'object', fieldCount: 0 };
}

function transportEventShape(type: string, value: unknown): ResponsesTransportEventShape {
  const fields = isRecord(value)
    ? Object.fromEntries(
        Object.entries(value)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([name, fieldValue]) => [name, transportValueShape(fieldValue)])
      )
    : { value: transportValueShape(value) };
  return { type, fields };
}

function toWireFunctionTool(tool: HostedCodexTool): HostedResponsesTool {
  return {
    type: 'function',
    name: hostedResponsesFunctionWireName(tool.name),
    description: tool.description,
    strict: false,
    parameters: hostedCodexWireInputSchema(tool.inputSchema),
  };
}

function buildDiscoveryWireTool(): HostedResponsesTool {
  const definition = HOSTED_TOOL_TRANSPORT_DEFINITIONS.find(
    (entry) => entry.name === HOSTED_TOOL_DISCOVERY_NAME
  );
  if (!definition) {
    throw new HostedCodexToolCatalogError(
      'missing_discovery_tool',
      'Hosted tool discovery definition is missing.'
    );
  }
  return {
    type: 'function',
    name: DISCOVERY_WIRE_NAME,
    description: definition.description,
    strict: false,
    parameters: hostedCodexWireInputSchema(definition.inputSchema),
  };
}

function resolveCanonicalToolName(tools: readonly HostedCodexTool[], incomingName: string): string {
  if (tools.some((tool) => tool.name === incomingName)) return incomingName;
  return hostedCodexCanonicalToolName(tools, incomingName) ?? incomingName;
}

function extractReasoningItemId(
  metadata: Extract<NativeRunnerStepEvent, { event: 'reasoning_delta' }>['providerMetadata']
): string | null {
  if (!metadata) return null;
  if ('azure' in metadata && typeof metadata.azure.itemId === 'string') {
    return metadata.azure.itemId;
  }
  if ('openai' in metadata && typeof metadata.openai.itemId === 'string') {
    return metadata.openai.itemId;
  }
  return null;
}

function safeUtf16Boundary(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index - 1);
  return code >= 0xd800 && code <= 0xdbff ? index - 1 : index;
}

function sliceUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const end = safeUtf16Boundary(text, mid);
    if (Buffer.byteLength(text.slice(0, end), 'utf8') <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return text.slice(0, safeUtf16Boundary(text, low));
}

export function encodeBoundedToolOutput(
  value: unknown,
  maxBytes: number = DEFAULT_TOOL_OUTPUT_MAX_BYTES
): string {
  let raw: string;
  if (typeof value === 'string') {
    raw = value;
  } else {
    try {
      const encoded = JSON.stringify(value ?? null);
      raw = encoded ?? 'null';
    } catch {
      raw = JSON.stringify({ error: 'Tool output could not be serialized as JSON.' });
    }
  }
  const totalBytes = Buffer.byteLength(raw, 'utf8');
  if (totalBytes <= maxBytes) return raw;

  const buildEnvelope = (preview: string): string => {
    const previewBytes = Buffer.byteLength(preview, 'utf8');
    return JSON.stringify({
      truncated: true,
      originalUtf8Bytes: totalBytes,
      omittedUtf8Bytes: Math.max(0, totalBytes - previewBytes),
      preview,
    });
  };
  if (Buffer.byteLength(buildEnvelope(''), 'utf8') > maxBytes) {
    return sliceUtf8Bytes(raw, maxBytes);
  }

  let low = 0;
  let high = raw.length;
  let best = buildEnvelope('');
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = buildEnvelope(raw.slice(0, safeUtf16Boundary(raw, mid)));
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function parseRequestUserInputParams(
  input: unknown,
  context: { readonly workflowId: string; readonly turnId: string; readonly toolCallId: string }
): RequestUserInputParams | null {
  if (!isRecord(input) || !Array.isArray(input.questions) || input.questions.length === 0) {
    return null;
  }
  const questions: RequestUserInputParams['questions'] = [];
  for (const candidate of input.questions) {
    if (!isRecord(candidate)) return null;
    if (
      typeof candidate.id !== 'string' ||
      candidate.id.trim().length === 0 ||
      typeof candidate.header !== 'string' ||
      candidate.header.trim().length === 0 ||
      typeof candidate.question !== 'string' ||
      candidate.question.trim().length === 0
    ) {
      return null;
    }
    let options: Array<{ label: string; description: string }> | null = null;
    if (candidate.options !== undefined && candidate.options !== null) {
      if (!Array.isArray(candidate.options)) return null;
      options = [];
      for (const option of candidate.options) {
        if (
          !isRecord(option) ||
          typeof option.label !== 'string' ||
          option.label.trim().length === 0 ||
          typeof option.description !== 'string'
        ) {
          return null;
        }
        options.push({ label: option.label, description: option.description });
      }
    }
    questions.push({
      id: candidate.id,
      header: candidate.header,
      question: candidate.question,
      isOther: typeof candidate.isOther === 'boolean' ? candidate.isOther : true,
      isSecret: typeof candidate.isSecret === 'boolean' ? candidate.isSecret : false,
      options,
    });
  }
  return {
    threadId: context.workflowId,
    turnId: context.turnId,
    itemId: context.toolCallId,
    isBlocking: true,
    autoResolutionMs: null,
    questions,
  };
}

function buildInitialInput(
  priorConversationContext: string | null | undefined,
  userMessage: string,
  attachmentProjection?: string | null
): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  const prior = priorConversationContext?.trim();
  if (prior) {
    items.push({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: prior }],
    });
  }
  const attachments = attachmentProjection?.trim();
  const text = attachments ? `${userMessage}\n\n${attachments}` : userMessage;
  items.push({
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text }],
  });
  return items;
}

function finishTurnIfOpen(turn: TurnCoordinator, requested: TurnOutcome): TurnOutcome {
  if (turn.phase !== 'finished') {
    turn.finish(requested);
  }
  return turn.outcome ?? requested;
}

function isToolErrorOutput(output: unknown): boolean {
  return Boolean(isRecord(output) && 'error' in output);
}

export class HostedTurnRunner {
  readonly catalog: HostedCodexToolCatalog;
  readonly turn: TurnCoordinator;

  readonly #options: HostedTurnRunnerOptions;
  readonly #baseTools: readonly HostedResponsesTool[];
  readonly #recentDiscovered = new Map<string, HostedCodexTool>();
  readonly #discoveredCapacity: number;
  readonly #unresolvedFromRecovery: readonly string[];
  readonly #promptCacheKey: string;
  readonly #maxRequestBytes: number;
  readonly #warningBytes: number;
  readonly #envelopeReserveBytes: number;
  readonly #maxToolOutputBytes: number;
  readonly #instructions: string;
  readonly #abortController = new AbortController();

  #acceptedDiscoveryPageCount = 0;
  #lastAcceptedDiscoveryPageDefinitionCount = 0;
  #maxAcceptedDiscoveryPageDefinitionCount = 0;
  #maxRetainedDefinitionCount = 0;
  #projectionSequence = 0;
  #requestSequence = 0;
  #responseSequence = 0;
  #acceptedRequestCount = 0;
  #started = false;

  constructor(options: HostedTurnRunnerOptions) {
    if (!options.transport && !options.step) {
      throw new Error('HostedTurnRunner requires a transport or step implementation.');
    }
    this.#options = options;
    const omitNames = [
      ...new Set([...HOSTED_CODEX_RESERVED_TOOLS, ...(options.omitToolNames ?? [])]),
    ];
    this.catalog =
      options.catalog ??
      buildHostedCodexToolCatalog({
        allowEffects: options.allowEffects,
        omitNames,
      });

    if (
      this.catalog.tools.some(
        (tool) =>
          tool.name === HOSTED_TOOL_DISCOVERY_NAME ||
          tool.name === HOSTED_REQUEST_USER_INPUT_TOOL_NAME
      )
    ) {
      throw new HostedCodexToolCatalogError(
        'tool_name_collision',
        'A canonical Hosted tool collides with a reserved transport tool name.'
      );
    }

    const nativeTools = this.catalog.tools
      .filter((tool) => isHostedNativeToolName(tool.name))
      .map(toWireFunctionTool);
    this.#baseTools = [
      buildDiscoveryWireTool(),
      ...nativeTools,
      HOSTED_REQUEST_USER_INPUT_TOOL_DEFINITION,
    ];
    if (this.#baseTools.length > HOSTED_RESPONSES_MAX_TOOLS) {
      throw new HostedCodexToolCatalogError(
        'tool_limit_exceeded',
        `Hosted tool catalog has ${this.#baseTools.length} base tools; the request limit is ${HOSTED_RESPONSES_MAX_TOOLS}`
      );
    }

    this.#discoveredCapacity = Math.min(
      MAX_RETAINED_DISCOVERED_TOOLS,
      HOSTED_RESPONSES_MAX_TOOLS - this.#baseTools.length
    );

    const recovered = recoverTurn(options.store.readActive(options.runId));
    this.#unresolvedFromRecovery = recovered.unknownEffects;
    const budget = createRunBudget({
      limits: options.limits ?? DEFAULT_HOSTED_RUN_BUDGET,
      now: options.now ?? (() => Date.now()),
      spent: recovered.spentBudget,
    });
    this.turn = createRecordingTurn({
      runId: options.runId,
      store: options.store,
      coordinator: createTurnCoordinator({ budget }),
      generations: { catalog: this.catalog.digest, runner: 'native-ts' },
    });

    this.#promptCacheKey = options.promptCacheKey ?? randomUUID();
    this.#maxRequestBytes = options.maxRequestBytes ?? MAX_HOSTED_WHOLE_REQUEST_BYTES;
    this.#warningBytes =
      this.#maxRequestBytes === MAX_HOSTED_WHOLE_REQUEST_BYTES
        ? HOSTED_REQUEST_SIZE_WARNING_BYTES
        : Math.floor((this.#maxRequestBytes * 3) / 4);
    this.#envelopeReserveBytes = Math.min(
      WORKFLOW_ENVELOPE_RESERVE_BYTES,
      Math.floor(this.#maxRequestBytes / 4)
    );
    this.#maxToolOutputBytes = options.maxToolOutputBytes ?? DEFAULT_TOOL_OUTPUT_MAX_BYTES;
    this.#instructions = [options.developerInstructions?.trim(), DISCOVERY_GUIDANCE]
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .join('\n\n');
  }

  stop(): void {
    this.turn.stop();
    if (!this.#abortController.signal.aborted) {
      this.#abortController.abort(new DOMException('Stop requested.', 'AbortError'));
    }
  }

  getToolInventorySummary(): HostedToolInventorySummaryCounts {
    return {
      projectionCount: this.#projectionSequence,
      authorizationCatalogDefinitionCount: this.catalog.tools.length,
      registeredChildDefinitionCount: this.#baseTools.length,
      retainedDefinitionCount: this.#recentDiscovered.size,
      maxRetainedDefinitionCount: this.#maxRetainedDefinitionCount,
      acceptedDiscoveryPageCount: this.#acceptedDiscoveryPageCount,
      lastAcceptedDiscoveryPageDefinitionCount: this.#lastAcceptedDiscoveryPageDefinitionCount,
      maxAcceptedDiscoveryPageDefinitionCount: this.#maxAcceptedDiscoveryPageDefinitionCount,
    };
  }

  async runTurn(options: RunHostedNativeTurnOptions): Promise<HostedTurnRunnerResult> {
    if (this.#started) {
      throw new Error('A HostedTurnRunner instance may run only one turn.');
    }
    this.#started = true;

    const onExternalAbort = (): void => {
      this.turn.stop();
      if (!this.#abortController.signal.aborted) {
        this.#abortController.abort(options.signal?.reason);
      }
    };
    if (options.signal) {
      if (options.signal.aborted) onExternalAbort();
      else options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const isStopped = (): boolean =>
      this.turn.stopRequested || this.#abortController.signal.aborted;
    const discoverTools = createHostedToolDiscovery(this.catalog, this.#options.discoverRanker);
    const inputItems = buildInitialInput(
      this.#options.priorConversationContext,
      options.message,
      this.#options.attachmentProjection
    );
    let accumulatedText = '';

    try {
      for (;;) {
        if (isStopped()) {
          return { outcome: finishTurnIfOpen(this.turn, 'stopped'), text: accumulatedText };
        }
        if (this.turn.outcome === 'outcome_unknown') {
          return { outcome: finishTurnIfOpen(this.turn, 'outcome_unknown'), text: accumulatedText };
        }

        const prepared = this.#prepareStepInput(inputItems);
        if (!prepared.ok) {
          return {
            outcome: finishTurnIfOpen(this.turn, 'failed'),
            text: accumulatedText,
            errorCode: 'request_too_large',
          };
        }

        try {
          this.turn.beginProviderStep();
        } catch (cause) {
          return this.#handleCoordinatorFailure(cause, accumulatedText, isStopped());
        }

        const stepResult = await this.#executeStep(
          prepared.stepInput,
          prepared.requestSequence,
          prepared.inventory,
          isStopped,
          (delta) => {
            accumulatedText += delta;
            options.onEvent?.({ type: 'text_delta', delta });
          }
        );

        if (stepResult.kind === 'stopped') {
          return { outcome: finishTurnIfOpen(this.turn, 'stopped'), text: accumulatedText };
        }
        if (stepResult.kind === 'failed') {
          if (this.turn.phase === 'streaming') {
            this.turn.failProviderStep(stepResult.reason);
          }
          return {
            outcome: finishTurnIfOpen(this.turn, 'failed'),
            text: accumulatedText,
            ...(stepResult.failure ? { failure: stepResult.failure } : {}),
            ...(stepResult.errorCode ? { errorCode: stepResult.errorCode } : {}),
            ...(stepResult.errorMessage ? { errorMessage: stepResult.errorMessage } : {}),
            ...(stepResult.httpStatusCode !== undefined
              ? { httpStatusCode: stepResult.httpStatusCode }
              : {}),
            ...(stepResult.stepErrorCode ? { stepErrorCode: stepResult.stepErrorCode } : {}),
          };
        }

        if (isStopped()) {
          return { outcome: finishTurnIfOpen(this.turn, 'stopped'), text: accumulatedText };
        }

        try {
          const { inputTokens, outputTokens, reasoningTokens } = stepResult.finish.usage;
          const tokens = (inputTokens ?? 0) + (outputTokens ?? 0) + (reasoningTokens ?? 0);
          if (tokens > 0) this.turn.chargeUsage({ tokens });
          this.turn.finishProviderStep();
        } catch (cause) {
          if (this.turn.phase === 'streaming') {
            this.turn.failProviderStep(
              cause instanceof Error ? cause.message : 'the provider step failed'
            );
          }
          return this.#handleCoordinatorFailure(cause, accumulatedText, isStopped());
        }

        if (stepResult.finish.outcome === 'reconciliation_required') {
          return {
            outcome: finishTurnIfOpen(this.turn, 'outcome_unknown'),
            text: accumulatedText,
          };
        }

        if (stepResult.calls.length === 0) {
          const unified = stepResult.finish.finishReason.unified;
          if (unified === 'error') {
            return { outcome: finishTurnIfOpen(this.turn, 'failed'), text: accumulatedText };
          }
          if (unified === 'content-filter') {
            return {
              outcome: finishTurnIfOpen(this.turn, 'failed'),
              text: accumulatedText,
              failure: { code: 'policy_blocked', httpStatusCode: null, willRetry: false },
              errorCode: 'policy_blocked',
            };
          }
          return { outcome: finishTurnIfOpen(this.turn, 'completed'), text: accumulatedText };
        }

        inputItems.push(...stepResult.outputItems);

        for (const call of stepResult.calls) {
          if (isStopped()) {
            return { outcome: finishTurnIfOpen(this.turn, 'stopped'), text: accumulatedText };
          }

          const toolOutcome = await this.#executeCollectedCall(
            call,
            options,
            discoverTools,
            this.#abortController.signal,
            isStopped
          );

          if (toolOutcome.kind === 'stopped') {
            return { outcome: finishTurnIfOpen(this.turn, 'stopped'), text: accumulatedText };
          }
          if (toolOutcome.kind === 'outcome_unknown') {
            return {
              outcome: finishTurnIfOpen(this.turn, 'outcome_unknown'),
              text: accumulatedText,
            };
          }
          if (toolOutcome.kind === 'failed') {
            return {
              outcome: finishTurnIfOpen(this.turn, 'failed'),
              text: accumulatedText,
              ...(toolOutcome.failure ? { failure: toolOutcome.failure } : {}),
              ...(toolOutcome.errorCode ? { errorCode: toolOutcome.errorCode } : {}),
            };
          }

          inputItems.push({
            type: 'function_call_output',
            call_id: call.toolCallId,
            output: encodeBoundedToolOutput(toolOutcome.output, this.#maxToolOutputBytes),
          });
        }
      }
    } finally {
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  #rememberDiscoveredTools(page: readonly HostedCodexTool[]): void {
    if (
      page.length > MAX_DISCOVERY_PAGE_SIZE ||
      new Set(page.map((tool) => tool.name)).size !== page.length
    ) {
      throw new Error('The Hosted discovery page exceeds its bounded inventory.');
    }
    const trusted: HostedCodexTool[] = [];
    for (const candidate of page) {
      const admitted = this.catalog.tools.find(
        (tool) => tool.name === candidate.name && !isHostedNativeToolName(tool.name)
      );
      if (!admitted) {
        throw new Error('The requested action is unavailable in this Hosted turn.');
      }
      trusted.push(admitted);
    }
    for (const tool of trusted) {
      this.#recentDiscovered.delete(tool.name);
      this.#recentDiscovered.set(tool.name, tool);
    }
    while (this.#recentDiscovered.size > this.#discoveredCapacity) {
      this.#recentDiscovered.delete(this.#recentDiscovered.keys().next().value!);
    }
    this.#acceptedDiscoveryPageCount += 1;
    this.#lastAcceptedDiscoveryPageDefinitionCount = trusted.length;
    this.#maxAcceptedDiscoveryPageDefinitionCount = Math.max(
      this.#maxAcceptedDiscoveryPageDefinitionCount,
      trusted.length
    );
    this.#maxRetainedDefinitionCount = Math.max(
      this.#maxRetainedDefinitionCount,
      this.#recentDiscovered.size
    );
  }

  #recordRequestSize(trace: ResponsesRequestSizeTrace): void {
    try {
      this.#options.onRequestSizeTrace?.(trace);
    } catch {}
  }

  #recordTransportTrace(trace: ResponsesTransportTrace): void {
    try {
      this.#options.onTransportTrace?.(trace);
    } catch {}
  }

  #prepareStepInput(inputItems: readonly Record<string, unknown>[]):
    | {
        readonly ok: true;
        readonly stepInput: HostedResponsesStepInput;
        readonly requestSequence: number;
        readonly inventory: HostedToolInventoryObservation;
      }
    | { readonly ok: false } {
    const requestSequence = this.#requestSequence++;
    const phase = this.#acceptedRequestCount === 0 ? 'initial' : 'continuation';
    const effectiveLimit = this.#maxRequestBytes - this.#envelopeReserveBytes;

    while (this.#recentDiscovered.size > this.#discoveredCapacity) {
      this.#recentDiscovered.delete(this.#recentDiscovered.keys().next().value!);
    }

    for (;;) {
      const tools: HostedResponsesTool[] = [
        ...this.#baseTools,
        ...[...this.#recentDiscovered.values()].map(toWireFunctionTool),
      ];
      const stepInput: HostedResponsesStepInput = {
        input: [...inputItems],
        ...(this.#instructions ? { instructions: this.#instructions } : {}),
        tools,
        toolChoice: { type: 'auto' },
        promptCacheKey: this.#promptCacheKey,
        parallelToolCalls: true,
        reasoning: { effort: 'medium', summary: 'auto' },
        include: ['reasoning.encrypted_content'],
      };
      const measuredBytes = Buffer.byteLength(JSON.stringify(stepInput), 'utf8');
      if (measuredBytes <= effectiveLimit) {
        this.#acceptedRequestCount += 1;
        this.#recordRequestSize({
          requestSequence,
          phase,
          measuredBytes,
          warningBytes: this.#warningBytes,
          maximumBytes: this.#maxRequestBytes,
          threshold: measuredBytes >= this.#warningBytes ? 'warning' : 'normal',
          disposition: 'accepted',
          gatewayAttempted: true,
        });
        const inventory = observeHostedToolInventory(requestSequence, {
          projectionSequence: this.#projectionSequence++,
          authorizationCatalogDefinitionCount: this.catalog.tools.length,
          registeredChildDefinitionCount: this.#baseTools.length,
          childOfferedDefinitionCount: this.#baseTools.length,
          gatewayBaseDefinitionCount: this.#baseTools.length,
          gatewayForwardedDefinitionCount: tools.length,
          retainedDefinitionCount: this.#recentDiscovered.size,
          maxRetainedDefinitionCount: this.#maxRetainedDefinitionCount,
          acceptedDiscoveryPageCount: this.#acceptedDiscoveryPageCount,
          lastAcceptedDiscoveryPageDefinitionCount: this.#lastAcceptedDiscoveryPageDefinitionCount,
          maxAcceptedDiscoveryPageDefinitionCount: this.#maxAcceptedDiscoveryPageDefinitionCount,
        });
        return { ok: true, stepInput, requestSequence, inventory };
      }
      if (this.#recentDiscovered.size === 0) {
        this.#recordRequestSize({
          requestSequence,
          phase,
          measuredBytes,
          warningBytes: this.#warningBytes,
          maximumBytes: this.#maxRequestBytes,
          threshold: 'maximum',
          disposition: 'rejected',
          gatewayAttempted: false,
        });
        return { ok: false };
      }
      this.#recentDiscovered.delete(this.#recentDiscovered.keys().next().value!);
    }
  }

  async #executeStep(
    stepInput: HostedResponsesStepInput,
    requestSequence: number,
    inventory: HostedToolInventoryObservation,
    isStopped: () => boolean,
    onTextDelta: (delta: string) => void
  ): Promise<
    | {
        readonly kind: 'completed';
        readonly finish: Extract<NativeRunnerStepEvent, { event: 'finish' }>;
        readonly outputItems: readonly Record<string, unknown>[];
        readonly calls: readonly CollectedStepCall[];
      }
    | { readonly kind: 'stopped' }
    | {
        readonly kind: 'failed';
        readonly reason: string;
        readonly failure?: HostedTurnFailure;
        readonly errorCode?: Extract<HostedCodexTurnResult, { ok: false }>['code'];
        readonly errorMessage?: string;
        readonly httpStatusCode?: number | null;
        readonly stepErrorCode?: string;
      }
  > {
    const responseSequence = this.#responseSequence++;
    const gatewayEvents: ResponsesTransportEventShape[] = [];
    let gatewayEventTotal = 0;
    const digest = createHash('sha256');
    let traceOutcome: ResponsesTransportTrace['outcome'] = 'completed';
    let traceErrorCode: string | null = null;

    let accepted = false;
    let terminal = false;
    let lastSeq: number | null = null;
    let pendingReasoningText = '';
    let pendingReasoningItemId: string | null = null;
    let reasoningPending = false;
    const sealedReasoningItemIds = new Set<string>();
    const outputItems: Record<string, unknown>[] = [];
    const calls: CollectedStepCall[] = [];
    let openMessageText = '';
    let finishEvent: Extract<NativeRunnerStepEvent, { event: 'finish' }> | null = null;
    let errorEvent: Extract<NativeRunnerStepEvent, { event: 'error' }> | null = null;

    const flushOpenMessage = (): void => {
      if (openMessageText.length === 0) return;
      outputItems.push({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: openMessageText }],
      });
      openMessageText = '';
    };

    const assertWellFormedText = (text: string): void => {
      if (LONE_SURROGATE.test(text)) {
        throw new NativeStreamContractError(
          'ill_formed_text',
          'the gateway delta is not well-formed text'
        );
      }
    };

    const assertReasoningSealed = (): void => {
      if (!reasoningPending) return;
      throw new NativeStreamContractError(
        'provider_continuity_missing',
        'the gateway exposed output after reasoning without sealing its provider continuation'
      );
    };

    try {
      const stepStream = this.#options.transport
        ? this.#options.transport.step(stepInput, this.#abortController.signal)
        : this.#options.step!(stepInput, this.#abortController.signal);
      for await (const event of stepStream) {
        gatewayEventTotal += 1;
        if (gatewayEvents.length < MAX_TRANSPORT_TRACE_EVENTS) {
          gatewayEvents.push(transportEventShape(event.event, event));
        }
        digest.update(`${event.event}\n${stableJson(event)}\n`, 'utf8');

        if (terminal) {
          throw new NativeStreamContractError(
            'event_after_terminal',
            `the gateway emitted "${event.event}" after the stream had already ended`
          );
        }
        if (event.event === 'accepted') {
          if (accepted) {
            throw new NativeStreamContractError(
              'duplicate_accepted',
              'the gateway accepted the same step twice'
            );
          }
          accepted = true;
        } else if (!accepted) {
          throw new NativeStreamContractError(
            'event_before_accepted',
            `the gateway emitted "${event.event}" before accepting the step`
          );
        }
        if (lastSeq !== null && event.seq <= lastSeq) {
          throw new NativeStreamContractError(
            'sequence_not_advancing',
            `gateway sequence ${event.seq} does not advance past ${lastSeq}`
          );
        }
        lastSeq = event.seq;

        switch (event.event) {
          case 'accepted':
            break;
          case 'text_delta':
            assertReasoningSealed();
            assertWellFormedText(event.delta);
            if (event.delta.length > 0) {
              openMessageText += event.delta;
              onTextDelta(event.delta);
            }
            break;
          case 'reasoning_delta': {
            assertWellFormedText(event.delta);
            flushOpenMessage();
            const itemId = extractReasoningItemId(event.providerMetadata);
            if (itemId !== null) {
              if (pendingReasoningItemId !== null && pendingReasoningItemId !== itemId) {
                throw new NativeStreamContractError(
                  'provider_continuity_mismatch',
                  `provider reasoning item ${JSON.stringify(itemId)} does not match ${JSON.stringify(pendingReasoningItemId)}`
                );
              }
              pendingReasoningItemId = itemId;
            }
            reasoningPending = true;
            pendingReasoningText += event.delta;
            break;
          }
          case 'reasoning_continuation': {
            if (event.itemId.length === 0 || event.encryptedContent.length === 0) {
              throw new NativeStreamContractError(
                'provider_continuity_missing',
                'the gateway omitted reasoning item identity or encrypted continuation'
              );
            }
            if (sealedReasoningItemIds.has(event.itemId)) {
              throw new NativeStreamContractError(
                'provider_continuity_mismatch',
                `provider reasoning item ${JSON.stringify(event.itemId)} was sealed more than once`
              );
            }
            if (pendingReasoningItemId !== null && pendingReasoningItemId !== event.itemId) {
              throw new NativeStreamContractError(
                'provider_continuity_mismatch',
                `provider reasoning item ${JSON.stringify(event.itemId)} does not match ${JSON.stringify(pendingReasoningItemId)}`
              );
            }
            flushOpenMessage();
            const summaryText = pendingReasoningText;
            pendingReasoningText = '';
            pendingReasoningItemId = null;
            reasoningPending = false;
            sealedReasoningItemIds.add(event.itemId);
            outputItems.push({
              type: 'reasoning',
              id: event.itemId,
              summary: summaryText.length > 0 ? [{ type: 'summary_text', text: summaryText }] : [],
              encrypted_content: event.encryptedContent,
            });
            break;
          }
          case 'tool_call': {
            assertReasoningSealed();
            flushOpenMessage();
            const canonicalName = resolveCanonicalToolName(this.catalog.tools, event.name);
            const wireName = hostedResponsesFunctionWireName(canonicalName);
            calls.push({
              kind: 'tool_call',
              toolCallId: event.toolCallId,
              canonicalName,
              wireName,
              input: event.input,
            });
            outputItems.push({
              type: 'function_call',
              call_id: event.toolCallId,
              name: wireName,
              arguments: JSON.stringify(event.input ?? {}),
            });
            break;
          }
          case 'child_tool_call': {
            assertReasoningSealed();
            flushOpenMessage();
            const isDiscovery =
              event.name === HOSTED_TOOL_DISCOVERY_NAME || event.name === DISCOVERY_WIRE_NAME;
            const wireName = isDiscovery ? DISCOVERY_WIRE_NAME : event.name;
            calls.push({
              kind: 'child_tool_call',
              toolCallId: event.toolCallId,
              name: event.name,
              wireName,
              input: event.input,
            });
            outputItems.push({
              type: 'function_call',
              call_id: event.toolCallId,
              name: wireName,
              arguments: JSON.stringify(event.input ?? {}),
            });
            break;
          }
          case 'finish':
            assertReasoningSealed();
            flushOpenMessage();
            terminal = true;
            finishEvent = event;
            break;
          case 'error':
            terminal = true;
            errorEvent = event;
            break;
          default: {
            const unknown: never = event;
            throw new NativeStreamContractError(
              'unknown_event',
              `unrecognized gateway event ${JSON.stringify(unknown)}`
            );
          }
        }
      }

      if (isStopped()) {
        return { kind: 'stopped' };
      }

      if (errorEvent) {
        return {
          kind: 'failed',
          reason: errorEvent.message,
          errorMessage: errorEvent.message,
          ...(errorEvent.httpStatusCode !== undefined
            ? { httpStatusCode: errorEvent.httpStatusCode }
            : {}),
          ...(errorEvent.code ? { stepErrorCode: errorEvent.code } : {}),
        };
      }

      assertReasoningSealed();
      if (!terminal || !finishEvent) {
        throw new NativeStreamContractError(
          'unterminated_stream',
          'the gateway stream ended without a finish or error event'
        );
      }

      return { kind: 'completed', finish: finishEvent, outputItems, calls };
    } catch (cause) {
      if (isStopped()) {
        return { kind: 'stopped' };
      }
      if (cause instanceof NativeStreamContractError) {
        traceOutcome = 'translation_error';
        traceErrorCode = `stream_${cause.code}`;
        const continuityCode =
          cause.code === 'provider_continuity_missing' ||
          cause.code === 'provider_continuity_mismatch'
            ? cause.code
            : undefined;
        return {
          kind: 'failed',
          reason: cause.message,
          ...(continuityCode ? { errorCode: continuityCode } : {}),
        };
      }
      if (cause instanceof NativeRunnerStepError) {
        traceOutcome = 'step_error';
        traceErrorCode = cause.code;
        return {
          kind: 'failed',
          reason: cause.message,
          errorCode:
            cause.code === 'invalid_request'
              ? 'invalid_request'
              : cause.code === 'missing_api_key'
                ? 'unauthorized'
                : 'provider_stream_failed',
          errorMessage: cause.message,
          ...(cause.httpStatusCode !== null ? { httpStatusCode: cause.httpStatusCode } : {}),
          stepErrorCode: cause.code,
        };
      }
      if (cause instanceof ResponsesStepFailure) {
        traceOutcome = 'step_error';
        traceErrorCode = cause.code;
        return { kind: 'failed', reason: cause.message };
      }
      if (cause instanceof HostedCodexStreamFailure) {
        traceOutcome = 'step_error';
        traceErrorCode =
          cause.code === 'gateway_unavailable' ? 'gateway_unavailable' : 'stream_failed';
        return { kind: 'failed', reason: cause.message, errorCode: cause.code };
      }
      if (cause instanceof HostedCodexGatewayWorkflowError) {
        traceOutcome = 'step_error';
        traceErrorCode = 'stream_failed';
        return {
          kind: 'failed',
          reason: cause.message,
          errorCode: cause.code === 'invalid_gateway_request' ? 'invalid_request' : 'turn_failed',
        };
      }
      traceOutcome = 'step_error';
      traceErrorCode = 'stream_failed';
      return {
        kind: 'failed',
        reason: cause instanceof Error ? cause.message : 'the provider step failed',
        errorCode: 'gateway_unavailable',
      };
    } finally {
      this.#recordTransportTrace({
        responseSequence,
        requestSequence,
        toolInventory: inventory,
        gatewayEventTotal,
        gatewayEvents,
        responsesEventTotal: 0,
        responsesEvents: [],
        outcome: traceOutcome,
        errorCode: traceErrorCode,
        responseDigest: digest.copy().digest('hex'),
      });
    }
  }

  async #executeCollectedCall(
    call: CollectedStepCall,
    options: RunHostedNativeTurnOptions,
    discoverTools: ReturnType<typeof createHostedToolDiscovery>,
    signal: AbortSignal,
    isStopped: () => boolean
  ): Promise<
    | { readonly kind: 'ok'; readonly output: unknown }
    | { readonly kind: 'stopped' }
    | { readonly kind: 'outcome_unknown' }
    | {
        readonly kind: 'failed';
        readonly failure?: HostedTurnFailure;
        readonly errorCode?: Extract<HostedCodexTurnResult, { ok: false }>['code'];
      }
  > {
    if (call.kind === 'child_tool_call') {
      try {
        this.turn.chargeToolCall();
      } catch (cause) {
        return this.#toCallCoordinatorFailure(cause, isStopped());
      }

      if (call.name === HOSTED_TOOL_DISCOVERY_NAME || call.name === DISCOVERY_WIRE_NAME) {
        if (isStopped()) return { kind: 'stopped' };
        try {
          const result = await discoverTools(call.input, signal);
          if (isStopped()) return { kind: 'stopped' };
          this.#rememberDiscoveredTools(result.tools);
          return { kind: 'ok', output: result };
        } catch {
          if (isStopped()) return { kind: 'stopped' };
          return { kind: 'ok', output: { error: 'invalid_discovery_arguments' } };
        }
      }

      if (call.name === HOSTED_REQUEST_USER_INPUT_TOOL_NAME) {
        if (!options.requestUserInput) {
          return { kind: 'ok', output: { error: 'this Hosted turn has no question surface' } };
        }
        const params = parseRequestUserInputParams(call.input, {
          workflowId: this.#options.workflowId,
          turnId: this.#options.turnId,
          toolCallId: call.toolCallId,
        });
        if (!params) {
          return { kind: 'ok', output: { error: 'invalid_request_user_input_arguments' } };
        }
        try {
          const response = await answerCodexRequestUserInput({
            params,
            conversationId: options.conversationId ?? null,
            signal,
            requestUserInput: options.requestUserInput,
            provider: 'hosted-codex',
          });
          if (isStopped()) return { kind: 'stopped' };
          return { kind: 'ok', output: response };
        } catch (cause) {
          if (isStopped()) return { kind: 'stopped' };
          return {
            kind: 'ok',
            output: { error: cause instanceof Error ? cause.message : 'the question failed' },
          };
        }
      }

      return {
        kind: 'ok',
        output: { error: 'The requested action is unavailable in this Hosted turn.' },
      };
    }

    let workflowFailure: HostedCodexGatewayWorkflowError | null = null;
    try {
      const result = await dispatchToolCall(
        {
          callId: call.toolCallId,
          name: call.canonicalName,
          input: call.input,
        },
        {
          catalog: this.catalog,
          turn: this.turn,
          approve: options.approve,
          unresolvedFromRecovery: this.#unresolvedFromRecovery,
          execute: async (tool, toolRequest) => {
            try {
              const executed = await options.execute(tool, toolRequest);
              const isError = isToolErrorOutput(executed.output);
              options.onEvent?.({
                type: 'tool_completed',
                toolCallId: toolRequest.callId,
                toolName: tool.name,
                effects: tool.effects,
                input: toolRequest.input,
                output: executed.output,
                isError,
              });
              return executed;
            } catch (cause) {
              if (cause instanceof HostedCodexGatewayWorkflowError) {
                workflowFailure = cause;
              }
              options.onEvent?.({
                type: 'tool_completed',
                toolCallId: toolRequest.callId,
                toolName: tool.name,
                effects: tool.effects,
                input: toolRequest.input,
                output: {
                  error:
                    cause instanceof Error ? cause.message : 'The DNAForge tool did not complete.',
                },
                isError: true,
              });
              throw cause;
            }
          },
        }
      );
      if (this.turn.outcome === 'outcome_unknown') return { kind: 'outcome_unknown' };
      return { kind: 'ok', output: result.output };
    } catch (cause) {
      if (this.turn.outcome === 'outcome_unknown') return { kind: 'outcome_unknown' };
      if (isStopped()) return { kind: 'stopped' };
      if (workflowFailure !== null || cause instanceof HostedCodexGatewayWorkflowError) {
        return { kind: 'failed', errorCode: 'tool_failed' };
      }
      if (cause instanceof ToolDispatchError) {
        if (cause.code === 'outcome_unknown') return { kind: 'outcome_unknown' };
        if (cause.code === 'budget_exhausted') {
          return {
            kind: 'failed',
            failure: { code: 'session_budget_exceeded', httpStatusCode: null, willRetry: false },
            errorCode: 'session_budget_exceeded',
          };
        }
        return { kind: 'ok', output: { error: cause.code } };
      }
      if (cause instanceof TurnCoordinatorError) {
        return this.#toCallCoordinatorFailure(cause, isStopped());
      }
      return { kind: 'failed', errorCode: 'tool_failed' };
    }
  }

  #handleCoordinatorFailure(
    cause: unknown,
    text: string,
    stopped: boolean
  ): HostedTurnRunnerResult {
    if (stopped || (cause instanceof TurnCoordinatorError && cause.code === 'stopped')) {
      return { outcome: finishTurnIfOpen(this.turn, 'stopped'), text };
    }
    if (cause instanceof TurnCoordinatorError && cause.code === 'budget_exhausted') {
      return {
        outcome: finishTurnIfOpen(this.turn, 'failed'),
        text,
        failure: { code: 'session_budget_exceeded', httpStatusCode: null, willRetry: false },
        errorCode: 'session_budget_exceeded',
      };
    }
    return {
      outcome: finishTurnIfOpen(this.turn, 'failed'),
      text,
      errorCode: 'turn_failed',
    };
  }

  #toCallCoordinatorFailure(
    cause: unknown,
    stopped: boolean
  ):
    | { readonly kind: 'stopped' }
    | {
        readonly kind: 'failed';
        readonly failure?: HostedTurnFailure;
        readonly errorCode?: Extract<HostedCodexTurnResult, { ok: false }>['code'];
      } {
    if (stopped || (cause instanceof TurnCoordinatorError && cause.code === 'stopped')) {
      return { kind: 'stopped' };
    }
    if (cause instanceof TurnCoordinatorError && cause.code === 'budget_exhausted') {
      return {
        kind: 'failed',
        failure: { code: 'session_budget_exceeded', httpStatusCode: null, willRetry: false },
        errorCode: 'session_budget_exceeded',
      };
    }
    return { kind: 'failed', errorCode: 'turn_failed' };
  }
}

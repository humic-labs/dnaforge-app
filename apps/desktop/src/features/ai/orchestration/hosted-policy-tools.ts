import {
  userMessageWithValues,
  userMessageValue,
  userToolLabel,
  userMessage,
} from '@waypoint/user-messages';
import type { ToolSet } from 'ai';
import { hasRequiredCapabilities } from '@waypoint/agent-tools';
import type { JSONValue, LanguageModelV3ToolResultOutput } from '@ai-sdk/provider';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { confirmDialog } from '../../../components/confirm-dialog-store';
import {
  callRendererTool,
  createConsoleRendererAuditSink,
  type RendererToolCallError,
  type RendererToolCallRequest,
} from '../../agent-bridge/public/renderer-bridge';
import {
  ALLOWED_RENDERER_TOOLS,
  getAllowedRendererTool,
  hostedToolNameForRenderer,
  rendererToolNameForHosted,
  rendererToolSdkInputSchema,
  type RendererToolName,
} from '../../agent-bridge/public/renderer-tools';
import { resolveSidecarApiClient } from '../tools/sidecar-client';
import { callMcpToolMcpCallPost, isApiError } from '@waypoint/api-client';
import { resolveCurrentAgentCaller } from '../../../services/agent-caller';
import type { AgentCaller } from '../../../shared/agent-caller';
import { HOSTED_NATIVE_TOOL_DEFINITIONS } from '@waypoint/hosted-ai-contract';
import {
  isHostedToolExecutionDenied,
  isHostedToolExecutionFailure,
  type HostedToolExecutionDenied,
  type HostedToolExecutionFailureResult,
} from './hosted-tool-execution-results';

interface HostedPolicyToolOptions {
  turnId: string;
  toolNameFormat?: 'canonical' | 'provider-safe';
}

const PROVIDER_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function toHostedProviderToolName(canonicalName: string): string {
  if (getAllowedRendererTool(canonicalName)) {
    return hostedToolNameForRenderer(canonicalName as RendererToolName);
  }
  if (PROVIDER_TOOL_NAME_PATTERN.test(canonicalName)) return canonicalName;
  const providerName = canonicalName.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!PROVIDER_TOOL_NAME_PATTERN.test(providerName)) {
    throw new Error(
      `Canonical tool name cannot be represented for a Hosted provider: ${canonicalName}`
    );
  }
  return providerName;
}

const CANONICAL_HOSTED_TOOL_NAMES: readonly string[] = [
  ...Object.values(ALLOWED_RENDERER_TOOLS)
    .filter((definition) => definition.exposure.kind === 'shared')
    .map((definition) => definition.name),
  ...HOSTED_NATIVE_TOOL_DEFINITIONS.map((definition) => definition.name),
];
const PROVIDER_TO_CANONICAL_TOOL_NAME = new Map<string, string>();
for (const canonicalName of CANONICAL_HOSTED_TOOL_NAMES) {
  const providerName = toHostedProviderToolName(canonicalName);
  const collision = PROVIDER_TO_CANONICAL_TOOL_NAME.get(providerName);
  if (collision && collision !== canonicalName) {
    throw new Error(
      `Hosted provider tool alias collision: ${collision} and ${canonicalName} both map to ${providerName}`
    );
  }
  PROVIDER_TO_CANONICAL_TOOL_NAME.set(providerName, canonicalName);
}

export function toCanonicalHostedToolName(providerOrCanonicalName: string): string {
  if (CANONICAL_HOSTED_TOOL_NAMES.includes(providerOrCanonicalName)) {
    return providerOrCanonicalName;
  }
  const rendererName = rendererToolNameForHosted(providerOrCanonicalName);
  if (rendererName) return rendererName;
  return PROVIDER_TO_CANONICAL_TOOL_NAME.get(providerOrCanonicalName) ?? providerOrCanonicalName;
}

export interface HostedToolExecutionContext {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export function normalizeHostedRendererToolInput(toolName: string, input: unknown): unknown {
  const tool = getAllowedRendererTool(rendererToolNameForHosted(toolName) ?? toolName);
  if (!tool) return input;
  const parsed = tool.inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Renderer tool input failed canonical schema validation: ${toolName}.`);
  }
  return parsed.data;
}

interface NormalizedToolFailure {
  code: string;
  message: string;
  retriable: boolean;
  details: Record<string, unknown> | null;
  actionId: string | null;
  auditId: string | null;
}

const USER_DECLINED_REASON = 'The user declined this project change.';
const STOPPED_BEFORE_TOOL_REASON = 'Stopped before this tool ran.';

function deniedToolExecution(reason = USER_DECLINED_REASON): HostedToolExecutionDenied {
  return {
    __dnaforgeHostedExecutionDenied: true,
    code: 'USER_DECLINED',
    reason,
  };
}

function stoppedToolExecution(): HostedToolExecutionFailureResult {
  return {
    __dnaforgeHostedExecutionFailure: true,
    code: 'STOPPED',
    message: STOPPED_BEFORE_TOOL_REASON,
  };
}

export class HostedToolExecutionError extends Error {
  readonly code: string;
  readonly retriable: boolean;
  readonly details: Record<string, unknown> | null;
  readonly actionId: string | null;
  readonly auditId: string | null;

  constructor(failure: NormalizedToolFailure) {
    const modelVisibleFailure = {
      code: failure.code,
      message: failure.message,
      retriable: failure.retriable,
      ...(failure.details ? { details: failure.details } : {}),
      ...(failure.actionId ? { actionId: failure.actionId } : {}),
      ...(failure.auditId ? { auditId: failure.auditId } : {}),
    };
    super(
      `${failure.code}: ${failure.message}\nDNAFORGE_TOOL_FAILURE=${JSON.stringify(modelVisibleFailure)}`
    );
    this.name = 'HostedToolExecutionError';
    this.code = failure.code;
    this.retriable = failure.retriable;
    this.details = failure.details;
    this.actionId = failure.actionId;
    this.auditId = failure.auditId;
  }
}

function logHostedToolFailure(
  transport: 'local' | 'sidecar',
  toolName: string,
  failure: NormalizedToolFailure
): void {
  console.error('[hosted-policy-tools] tool dispatch failed', {
    transport,
    toolName,
    code: failure.code,
    retriable: failure.retriable,
    actionId: failure.actionId,
    auditId: failure.auditId,
  });
}

interface SidecarToolResponse {
  ok?: boolean;
  status?: string;
  jobId?: unknown;
  result?: unknown;
  error?: {
    code?: unknown;
    domain?: unknown;
    message?: unknown;
    retriable?: unknown;
    details?: unknown;
  };
}

function normalizeSidecarFailure(
  payload: SidecarToolResponse,
  status: number
): NormalizedToolFailure {
  const code = typeof payload.error?.code === 'string' ? payload.error.code : 'TOOL_FAILED';
  const message =
    typeof payload.error?.message === 'string'
      ? payload.error.message
      : `Shared agent dispatcher returned HTTP ${status}.`;
  const details =
    payload.error?.details &&
    typeof payload.error.details === 'object' &&
    !Array.isArray(payload.error.details)
      ? (payload.error.details as Record<string, unknown>)
      : null;
  const actionId = typeof payload.jobId === 'string' ? payload.jobId : null;
  const rendererAuditId = details?.renderer_audit_id;
  const auditId = typeof rendererAuditId === 'string' ? rendererAuditId : null;
  return {
    code,
    message,
    retriable: payload.error?.retriable === true,
    details,
    actionId,
    auditId,
  };
}

function unwrapRendererResult(payload: SidecarToolResponse, toolName: string): unknown {
  if (!payload.ok || payload.status !== 'completed') {
    const failure = normalizeSidecarFailure(payload, 200);
    logHostedToolFailure('sidecar', toolName, failure);
    throw new HostedToolExecutionError(failure);
  }
  const jobResult = payload.result;
  if (
    jobResult &&
    typeof jobResult === 'object' &&
    (jobResult as { ok?: unknown }).ok === true &&
    'result' in jobResult
  ) {
    return (jobResult as { result: unknown }).result;
  }
  return jobResult;
}

export const SIDECAR_ROUTED_TOOLS = new Set<RendererToolName>(
  (
    Object.entries(ALLOWED_RENDERER_TOOLS) as Array<
      [RendererToolName, (typeof ALLOWED_RENDERER_TOOLS)[RendererToolName]]
    >
  )
    .filter(
      ([, definition]) =>
        'sidecarOrchestrated' in definition && definition.sidecarOrchestrated === true
    )
    .map(([name]) => name)
);

export async function dispatchViaSidecar(
  toolName: string,
  args: unknown,
  options: HostedPolicyToolOptions,
  context: HostedToolExecutionContext
): Promise<unknown> {
  const caller = await resolveCurrentAgentCaller(context.abortSignal);
  if (context.abortSignal?.aborted) {
    throw new DOMException('The AI turn was stopped.', 'AbortError');
  }
  const apiClient = await resolveSidecarApiClient(toolName);
  const headers: Record<string, string> = {
    'X-DNAForge-Agent-Identity': caller.agentIdentityId,
    'X-DNAForge-Agent-Capabilities': JSON.stringify(caller.effectiveCapabilities),
    'X-DNAForge-Turn-Id': options.turnId,
  };
  if (context.toolCallId) {
    headers['Idempotency-Key'] = `hosted:${options.turnId}:${toolName}:${context.toolCallId}`;
  }
  let payload: SidecarToolResponse;
  let responseStatus: number;
  try {
    const response = await callMcpToolMcpCallPost(
      {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: toolName, arguments: args ?? {} },
      },
      apiClient.options({ headers, signal: context.abortSignal })
    );
    payload = response.data as SidecarToolResponse;
    responseStatus = response.status;
  } catch (error) {
    if (isApiError(error)) {
      payload = (error.body ?? {}) as SidecarToolResponse;
      const failure = normalizeSidecarFailure(payload, error.status);
      logHostedToolFailure('sidecar', toolName, failure);
      throw new HostedToolExecutionError(failure);
    }
    throw error;
  }
  if (!payload.ok || payload.status !== 'completed') {
    const failure = normalizeSidecarFailure(payload, responseStatus);
    logHostedToolFailure('sidecar', toolName, failure);
    throw new HostedToolExecutionError(failure);
  }
  return unwrapRendererResult(payload, toolName);
}

export function hostedToolRequiresUserApproval(toolName: string): boolean {
  const tool = getAllowedRendererTool(toolName);
  if (tool === null) return true;
  return tool.required_capabilities.some(
    (capability) => capability === 'finalize-protocol' || capability === 'finalize-assembly'
  );
}

function hostedToolIsMutation(toolName: string): boolean {
  return getAllowedRendererTool(toolName)?.effects.includes('mutating') ?? false;
}

function normalizeRendererFailure(
  error: RendererToolCallError,
  auditId: string | null
): NormalizedToolFailure {
  return {
    code: error.code,
    message: error.message,
    retriable: error.retriable,
    details: error.details ?? null,
    actionId: null,
    auditId,
  };
}

export async function dispatchLocally(
  toolName: string,
  args: unknown,
  context: HostedToolExecutionContext,
  verifiedCaller?: AgentCaller
): Promise<unknown> {
  const caller = verifiedCaller ?? (await resolveCurrentAgentCaller(context.abortSignal));
  if (context.abortSignal?.aborted) {
    throw new DOMException('The AI turn was stopped.', 'AbortError');
  }
  const request: RendererToolCallRequest = {
    tool_name: toolName,
    args,
    agent_identity: caller.agentIdentityId,
    action_id: context.toolCallId ?? crypto.randomUUID(),
  };
  const response = await callRendererTool(request, {
    agentCapabilities: [...caller.effectiveCapabilities],
    folders: useWorkspaceStore.getState().folders,
    auditSink: createConsoleRendererAuditSink(),
    abortSignal: context.abortSignal,
  });
  if (!response.ok) {
    const failure = normalizeRendererFailure(response.error, response.audit_id ?? null);
    logHostedToolFailure('local', toolName, failure);
    throw new HostedToolExecutionError(failure);
  }
  return response.result;
}

export function createHostedPolicyTools(
  folders: WorkspaceFolder[],
  options: HostedPolicyToolOptions
): ToolSet {
  const hostedTools: ToolSet = {};
  let localApprovalTail: Promise<void> = Promise.resolve();
  let localMutationTail: Promise<void> = Promise.resolve();
  const requestLocalMutationApproval = async (
    toolName: string,
    signal: AbortSignal | undefined
  ): Promise<boolean> => {
    const previousApproval = localApprovalTail;
    let releaseApproval: () => void = () => undefined;
    localApprovalTail = new Promise<void>((resolve) => {
      releaseApproval = resolve;
    });

    await previousApproval;
    try {
      if (signal?.aborted) return false;
      return await confirmDialog({
        title: userMessage('dialog.allow-this-change'),
        message: userMessageWithValues(
          'dialog.the-assistant-wants-to-run-value-this-can-change-files-or-designs-in-t',
          { value0: userMessageValue(userToolLabel(toolName)) }
        ),
        confirmLabel: userMessage('dialog.allow'),
        cancelLabel: userMessage('dialog.deny'),
        tone: 'danger',
        safeDefault: true,
        signal,
      });
    } finally {
      releaseApproval();
    }
  };
  const registrations = Object.entries(ALLOWED_RENDERER_TOOLS)
    .filter(([, definition]) => definition.exposure.kind === 'shared')
    .map(([rendererToolName, definition]) => {
      const canonicalRendererToolName = rendererToolName as RendererToolName;
      return {
        toolName: canonicalRendererToolName,
        description: definition.description,
        inputSchema: rendererToolSdkInputSchema(definition),
        localMutation: hostedToolIsMutation(canonicalRendererToolName),
        localApprovalRequired: hostedToolRequiresUserApproval(canonicalRendererToolName),
        dispatch: SIDECAR_ROUTED_TOOLS.has(canonicalRendererToolName)
          ? (args: unknown, context: HostedToolExecutionContext) =>
              dispatchViaSidecar(canonicalRendererToolName, args, options, context)
          : (args: unknown, context: HostedToolExecutionContext) =>
              dispatchLocally(canonicalRendererToolName, args, context),
      };
    });
  for (const registration of registrations) {
    const { toolName, description, inputSchema, localMutation, localApprovalRequired, dispatch } =
      registration;
    const toModelOutput = async (input: {
      toolCallId: string;
      input: unknown;
      output: unknown;
    }): Promise<LanguageModelV3ToolResultOutput> => {
      if (isHostedToolExecutionDenied(input.output)) {
        return { type: 'execution-denied', reason: input.output.reason };
      }
      if (isHostedToolExecutionFailure(input.output)) {
        return { type: 'error-text', value: input.output.message };
      }
      return typeof input.output === 'string'
        ? { type: 'text', value: input.output }
        : { type: 'json', value: input.output as JSONValue };
    };
    const execute = async (args: unknown, context: HostedToolExecutionContext) => {
      const earlierMutation = localMutation ? localMutationTail : undefined;
      let releaseMutation: () => void = () => undefined;
      if (localMutation)
        localMutationTail = new Promise<void>((resolve) => {
          releaseMutation = resolve;
        });
      try {
        if (context.abortSignal?.aborted) {
          return stoppedToolExecution();
        }
        if (localApprovalRequired) {
          const caller = await resolveCurrentAgentCaller(context.abortSignal);
          const definition = getAllowedRendererTool(toolName);
          if (
            !definition ||
            !hasRequiredCapabilities(caller.effectiveCapabilities, definition.required_capabilities)
          ) {
            return await dispatchLocally(toolName, args, context, caller);
          }
          const confirmed = await requestLocalMutationApproval(toolName, context.abortSignal);
          if (!confirmed) {
            return deniedToolExecution('You declined this operation. No local change was made.');
          }
        }
        await earlierMutation;
        if (context.abortSignal?.aborted) {
          return stoppedToolExecution();
        }
        return await dispatch(args, context);
      } finally {
        releaseMutation();
      }
    };
    const providerToolName =
      options.toolNameFormat === 'canonical' ? toolName : toHostedProviderToolName(toolName);
    hostedTools[providerToolName] = {
      description:
        providerToolName === toolName
          ? description
          : `${description} Canonical DNAForge tool: ${toolName}.`,
      inputSchema,
      execute,
      toModelOutput,
    } as ToolSet[string];
  }
  return hostedTools;
}

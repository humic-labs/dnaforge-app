import { app, BrowserWindow, shell } from 'electron';
import { join } from 'node:path';
import {
  isHostedNativeToolName,
  MAX_HOSTED_WHOLE_REQUEST_BYTES,
} from '@waypoint/hosted-ai-contract';
import { userMessagePayload, userMessageValue, userToolLabel } from '@waypoint/user-messages';

import {
  AGENT_ATTACHMENT_MAX_COUNT,
  AGENT_ATTACHMENT_MAX_TOTAL_BYTES,
  isAgentAttachmentManifest,
  type AgentAttachmentManifest,
} from '../../shared/agent-attachments';
import { approvalChoiceAllows } from '../../shared/agent-approval';
import {
  dnaforgeSupervision,
  launchAgentPermissions,
  parseAgentPermissions,
} from '../../shared/agent-permissions';
import { PROVIDERS, type ProviderName } from '../../shared/ai-providers';
import {
  DIRECT_API_TURN_EVENT_CHANNEL,
  type DirectApiTurnEvent,
  type DirectApiTurnIdentity,
  type DirectApiTurnResult,
  type DirectApiTurnStartRequest,
  type DirectApiTurnStopRequest,
  type DirectApiTurnStopResult,
} from '../../shared/direct-api-turn-ipc';
import { handleGroup, sendRendererIpc } from '../../shared/ipc-contract';
import { directApiTurnContract } from '../../shared/ipc/direct-api-turn.contract';
import {
  confirmDestructiveFileWithRenderer,
  requestAgentUserInputWithRenderer,
} from '../agent-confirm';
import { getRuntimeAgentAttachmentStore } from '../agent-capabilities/attachment-ipc';
import { readAgentPermissionCatalog } from '../agent-sdk/agent-permission-catalog';
import type { AgentToolsBridgeServer } from '../agent-tools-bridge';
import { createDirectApiTransport } from '../hosted-ai/direct-api-transport';
import { DirectApiTurnAuthority } from '../hosted-ai/direct-api-turn-authority';
import type { ModelStepTransport } from '../hosted-ai/model-step-transport';
import { HostedTurnRunner } from '../hosted-ai/native-turn-runner';
import { AgentStateCapsuleStore } from '../hosted-codex/agent-state-capsule';
import type { HostedCodexLocalToolResponse } from '../hosted-codex/hosted-gateway-workflow';
import { executeHostedCodexLocalTool } from '../hosted-codex/local-tool-executor';
import { parseHostedCodexIdentity } from '../hosted-codex/turn-request';
import { prepareHostedNativeShellLaunch } from '../hosted-native-shell-confinement';
import { HostedNativeToolBroker } from '../hosted-native-tool-broker';
import { toHostedAiNativeToolFailure } from '../hosted-native-tool-request';
import { HostedNativeWebClient } from '../hosted-native-web-client';
import { withHostedNativeWritablePaths } from '../hosted-native-write-admission';
import { resolveActiveHostedWorkspacePath } from '../hosted-workspace-authority';
import { assertSystemTrashAllowed } from '../saved-entity-file-retention';
import { getDb } from './database';
import { assertSafePath, assertSafeWritablePath } from './path-allowlist';

const BUILT_IN_PROVIDER_NAMES = new Set<string>(PROVIDERS.map((provider) => provider.name));
const CUSTOM_PROVIDER_ID_PATTERN = /^custom:[a-z0-9][a-z0-9._-]{0,79}$/;
const ALLOWED_START_KEYS = new Set([
  'workflowId',
  'runId',
  'turnId',
  'provider',
  'model',
  'developerInstructions',
  'userMessage',
  'priorConversationContext',
  'workspacePath',
  'permissions',
  'attachments',
]);

let shutdownDirectApiTurnRef: (() => Promise<void>) | null = null;

export async function shutdownDirectApiTurnHandlers(): Promise<void> {
  const shutdown = shutdownDirectApiTurnRef;
  shutdownDirectApiTurnRef = null;
  await shutdown?.();
}

type DirectApiTurnEventPayload =
  | { readonly kind: 'text_delta'; readonly delta: string }
  | {
      readonly kind: 'tool_completed';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly input: unknown;
      readonly output: unknown;
      readonly isError: boolean;
    };

function isValidProviderName(value: unknown): value is ProviderName {
  return (
    typeof value === 'string' &&
    (BUILT_IN_PROVIDER_NAMES.has(value) || CUSTOM_PROVIDER_ID_PATTERN.test(value))
  );
}

function parseAttachments(value: unknown): readonly AgentAttachmentManifest[] | null {
  if (!Array.isArray(value) || value.length > AGENT_ATTACHMENT_MAX_COUNT) return null;
  let totalBytes = 0;
  const manifests: AgentAttachmentManifest[] = [];
  for (const item of value) {
    if (!isAgentAttachmentManifest(item)) return null;
    totalBytes += item.size;
    if (totalBytes > AGENT_ATTACHMENT_MAX_TOTAL_BYTES) return null;
    manifests.push(item);
  }
  return manifests;
}

function parseDirectApiTurnStartRequest(value: unknown): DirectApiTurnStartRequest | null {
  const identity = parseHostedCodexIdentity(value);
  if (!identity || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (!Object.keys(candidate).every((key) => ALLOWED_START_KEYS.has(key))) return null;
  if (!isValidProviderName(candidate.provider)) return null;
  if (
    typeof candidate.model !== 'string' ||
    candidate.model.trim().length === 0 ||
    candidate.model.length > 256
  ) {
    return null;
  }
  if (
    typeof candidate.developerInstructions !== 'string' ||
    candidate.developerInstructions.trim().length === 0
  ) {
    return null;
  }
  if (typeof candidate.userMessage !== 'string' || candidate.userMessage.trim().length === 0) {
    return null;
  }
  if (
    candidate.priorConversationContext !== null &&
    typeof candidate.priorConversationContext !== 'string'
  ) {
    return null;
  }
  if (
    candidate.workspacePath !== null &&
    (typeof candidate.workspacePath !== 'string' || candidate.workspacePath.length > 32_768)
  ) {
    return null;
  }
  const permissions =
    candidate.permissions === undefined ? undefined : parseAgentPermissions(candidate.permissions);
  if (candidate.permissions !== undefined && !permissions) return null;
  const attachments =
    candidate.attachments === undefined ? undefined : parseAttachments(candidate.attachments);
  if (candidate.attachments !== undefined && !attachments) return null;
  if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > MAX_HOSTED_WHOLE_REQUEST_BYTES) {
    return null;
  }
  return {
    ...identity,
    provider: candidate.provider,
    model: candidate.model.trim(),
    developerInstructions: candidate.developerInstructions,
    userMessage: candidate.userMessage,
    priorConversationContext: candidate.priorConversationContext,
    workspacePath: candidate.workspacePath,
    ...(permissions ? { permissions } : {}),
    ...(attachments ? { attachments } : {}),
  };
}

function parseDirectApiTurnStopRequest(value: unknown): DirectApiTurnStopRequest | null {
  const identity = parseHostedCodexIdentity(value);
  if (!identity || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.keys(value as Record<string, unknown>).length === 3 ? identity : null;
}

function directApiTurnKey(ownerId: number, identity: DirectApiTurnIdentity): string {
  return `${ownerId}:${identity.workflowId}:${identity.runId}:${identity.turnId}`;
}

function mayHaveChanged(response: Extract<HostedCodexLocalToolResponse, { ok: false }>): boolean {
  return (
    response.error.details?.stateChanged === true ||
    response.error.details?.stateMayHaveChanged === true ||
    (Array.isArray(response.error.details?.partialEffects) &&
      (response.error.details.partialEffects.length > 0 ||
        response.error.details.stateChanged !== false))
  );
}

function mapFailureResult(
  result: Awaited<ReturnType<HostedTurnRunner['runTurn']>>
): Extract<DirectApiTurnResult, { ok: false }> {
  if (result.outcome === 'outcome_unknown') {
    return {
      ok: false,
      code: 'turn_failed',
      message:
        'A local tool mutation ended in an unknown state. Check your workspace before retrying.',
    };
  }
  if (result.stepErrorCode === 'missing_api_key') {
    return {
      ok: false,
      code: 'missing_api_key',
      message: result.errorMessage || 'API key is not configured for the selected provider.',
    };
  }
  if (result.stepErrorCode === 'invalid_request' || result.errorCode === 'invalid_request') {
    return {
      ok: false,
      code: 'invalid_request',
      message: result.errorMessage || 'The Direct API turn request was invalid.',
    };
  }
  if (result.errorCode === 'request_too_large') {
    return {
      ok: false,
      code: 'request_too_large',
      message: 'The conversation request exceeds the maximum allowed size.',
    };
  }
  if (result.errorCode === 'session_budget_exceeded') {
    return {
      ok: false,
      code: 'session_budget_exceeded',
      message: 'The turn reached its execution budget limit.',
    };
  }
  if (result.errorCode === 'policy_blocked') {
    return {
      ok: false,
      code: 'policy_blocked',
      message: 'The provider blocked this response due to content policy.',
    };
  }
  if (result.errorCode === 'tool_failed') {
    return {
      ok: false,
      code: 'tool_failed',
      message: 'A local DNAForge tool failed during this turn.',
    };
  }
  if (result.errorMessage) {
    return {
      ok: false,
      code: 'provider_error',
      message: result.errorMessage,
      ...(typeof result.httpStatusCode === 'number' ? { statusCode: result.httpStatusCode } : {}),
    };
  }
  return {
    ok: false,
    code: 'turn_failed',
    message: 'The provider request did not complete.',
  };
}

export interface RegisterDirectApiTurnHandlersDeps {
  readonly getAgentToolsBridge?: () => AgentToolsBridgeServer | null;
  readonly createTransport?: (options: {
    readonly provider: ProviderName;
    readonly model: string;
  }) => ModelStepTransport;
  readonly resolveAttachmentText?: (
    attachments: readonly AgentAttachmentManifest[]
  ) => Promise<string>;
}

export function registerDirectApiTurnHandlers(deps: RegisterDirectApiTurnHandlersDeps = {}): void {
  const nativeWebClient = new HostedNativeWebClient();
  const owners = new Map<number, Electron.WebContents>();
  const activeTurns = new Map<
    string,
    {
      runner: HostedTurnRunner | null;
      readonly turnBindingToken: string;
      readonly approvalController: AbortController;
      stopping: boolean;
    }
  >();
  const turnAuthority = new DirectApiTurnAuthority();
  const nativeToolBroker = new HostedNativeToolBroker({
    prepareShellProcess: (request) =>
      prepareHostedNativeShellLaunch({
        db: getDb(),
        request,
        privateRoot: join(app.getPath('userData'), 'direct-api-native-shell'),
      }),
    authorizeTurn: async (ownerId, request) =>
      turnAuthority.authorizeScope(ownerId, request.turnBindingToken, request),
    confirmDestructiveFile: (ownerId, request, signal) => {
      const owner = owners.get(ownerId);
      const window = owner && !owner.isDestroyed() ? BrowserWindow.fromWebContents(owner) : null;
      return confirmDestructiveFileWithRenderer(window, request, undefined, signal);
    },
    resolveSafePath: assertSafePath,
    resolveSafeWritablePath: assertSafeWritablePath,
    withSafeWritablePaths: (paths, operation) =>
      withHostedNativeWritablePaths(getDb(), paths, operation),
    trashPath: async (path) => {
      await assertSystemTrashAllowed(getDb(), path);
      await shell.trashItem(path);
    },
    fetchWeb: (url, signal) => nativeWebClient.fetch(url, signal),
    scratchBase: join(app.getPath('userData'), 'direct-api-scratch'),
  });

  const drainTurnBinding = async (
    ownerId: number,
    token: string,
    identity: DirectApiTurnIdentity
  ): Promise<void> => {
    turnAuthority.beginDrain(ownerId, token, identity);
    try {
      await nativeToolBroker.cancelTurnBinding(token);
      turnAuthority.release(ownerId, token);
    } catch (error) {
      void nativeToolBroker.waitForTurnBindingCleanup(token).then(() => {
        turnAuthority.release(ownerId, token);
      });
      throw error;
    }
  };

  const registerOwner = (owner: Electron.WebContents): void => {
    if (owners.has(owner.id)) return;
    owners.set(owner.id, owner);
    owner.once('destroyed', () => {
      for (const [key, active] of activeTurns) {
        if (!key.startsWith(`${owner.id}:`)) continue;
        active.stopping = true;
        active.approvalController.abort();
        active.runner?.stop();
        activeTurns.delete(key);
      }
      turnAuthority.cancelOwner(owner.id);
      void nativeToolBroker.cancelOwner(owner.id).catch((error: unknown) => {
        console.error(
          '[direct-api-native] owner cleanup did not confirm process termination',
          error
        );
      });
      owners.delete(owner.id);
    });
  };

  const createTransport =
    deps.createTransport ??
    ((options: { readonly provider: ProviderName; readonly model: string }) =>
      createDirectApiTransport(options));
  const resolveAttachmentText =
    deps.resolveAttachmentText ??
    ((attachments: readonly AgentAttachmentManifest[]) =>
      getRuntimeAgentAttachmentStore().projectText(attachments));

  handleGroup(directApiTurnContract, {
    startTurn: async (event, raw: unknown): Promise<DirectApiTurnResult> => {
      registerOwner(event.sender);
      const request = parseDirectApiTurnStartRequest(raw);
      if (!request) {
        return {
          ok: false,
          code: 'invalid_request',
          message: 'The Direct API turn request was invalid.',
        };
      }
      const key = directApiTurnKey(event.sender.id, request);
      if (activeTurns.has(key)) {
        return {
          ok: false,
          code: 'invalid_request',
          message: 'A Direct API turn with this identity is already active.',
        };
      }

      let authorizedWorkspacePath: string | null = null;
      if (request.workspacePath !== null) {
        try {
          authorizedWorkspacePath = await resolveActiveHostedWorkspacePath(
            getDb(),
            request.workspacePath,
            assertSafePath
          );
        } catch (cause) {
          return {
            ok: false,
            code: 'invalid_request',
            message:
              cause instanceof Error
                ? cause.message
                : 'The selected workspace path is unavailable.',
          };
        }
      }

      let turnBindingToken: string;
      try {
        turnBindingToken = turnAuthority.issue(event.sender.id, request, authorizedWorkspacePath);
      } catch (cause) {
        return {
          ok: false,
          code: 'invalid_request',
          message:
            cause instanceof Error ? cause.message : 'Could not bind the Direct API turn scope.',
        };
      }

      const active = {
        runner: null as HostedTurnRunner | null,
        turnBindingToken,
        approvalController: new AbortController(),
        stopping: false,
      };
      activeTurns.set(key, active);

      const emit = (payload: DirectApiTurnEventPayload): void => {
        if (!event.sender.isDestroyed()) {
          sendRendererIpc(event.sender, DIRECT_API_TURN_EVENT_CHANNEL, {
            workflowId: request.workflowId,
            runId: request.runId,
            turnId: request.turnId,
            ...payload,
          } as DirectApiTurnEvent);
        }
      };

      try {
        const bridge = deps.getAgentToolsBridge?.() ?? null;
        if (!bridge) {
          return {
            ok: false,
            code: 'app_server_unavailable',
            message: 'DNAForge local tools are unavailable.',
          };
        }

        const permissions = launchAgentPermissions(
          await readAgentPermissionCatalog(),
          request.permissions
        );
        const supervision = dnaforgeSupervision('codex', permissions);
        const attachmentProjection = request.attachments?.length
          ? await resolveAttachmentText(request.attachments)
          : null;

        const approvedCalls = new Set<string>();
        const transport = createTransport({
          provider: request.provider,
          model: request.model,
        });

        const runner = new HostedTurnRunner({
          workflowId: request.workflowId,
          runId: request.runId,
          turnId: request.turnId,
          store: new AgentStateCapsuleStore(getDb()),
          transport,
          developerInstructions: request.developerInstructions,
          priorConversationContext: request.priorConversationContext,
          attachmentProjection,
          allowEffects: ['read-only', 'ui-bound', 'mutating'],
        });
        active.runner = runner;

        let result: Awaited<ReturnType<HostedTurnRunner['runTurn']>>;
        if (active.stopping) {
          runner.stop();
          result = { outcome: 'stopped', text: '' };
        } else {
          result = await runner.runTurn({
            message: request.userMessage,
            conversationId: request.workflowId,
            signal: active.approvalController.signal,
            requestUserInput: (question, signal) => {
              const owner = event.sender.isDestroyed()
                ? null
                : BrowserWindow.fromWebContents(event.sender);
              return requestAgentUserInputWithRenderer(owner, question, undefined, signal);
            },
            approve: async (tool, toolRequest) => {
              const scope = turnAuthority.authorizeScope(
                event.sender.id,
                turnBindingToken,
                request
              );
              if (!tool.effects.includes('mutating')) {
                return 'approved';
              }
              if (supervision.skipConfirmations) {
                approvedCalls.add(toolRequest.callId);
                return 'approved';
              }
              const owner = event.sender.isDestroyed()
                ? null
                : BrowserWindow.fromWebContents(event.sender);
              try {
                if (isHostedNativeToolName(tool.name)) {
                  if (
                    !toolRequest.input ||
                    typeof toolRequest.input !== 'object' ||
                    Array.isArray(toolRequest.input)
                  ) {
                    return 'declined';
                  }
                  const confirmationRequest = await nativeToolBroker.describeApproval(
                    event.sender.id,
                    {
                      turnBindingToken,
                      workflowId: request.workflowId,
                      runId: request.runId,
                      turnId: request.turnId,
                      operationId: toolRequest.callId,
                      toolName: tool.name,
                      input: toolRequest.input as Record<string, unknown>,
                      shellSupervision: supervision.shellSupervision,
                      permissions,
                    }
                  );
                  const allowed = approvalChoiceAllows(
                    await confirmDestructiveFileWithRenderer(
                      owner,
                      confirmationRequest,
                      undefined,
                      active.approvalController.signal
                    )
                  );
                  if (allowed) approvedCalls.add(toolRequest.callId);
                  return allowed ? 'approved' : 'declined';
                }
                const choice = await confirmDestructiveFileWithRenderer(
                  owner,
                  {
                    conversationId: request.workflowId,
                    toolName: tool.name,
                    operation: `Allow DNAForge AI to run ${tool.name}`,
                    operationMessage: userMessagePayload('approval.runTool', {
                      tool: userMessageValue(userToolLabel(tool.name)),
                    }),
                    resolvedPath: scope.workspacePath ?? app.getPath('userData'),
                    risk: 'mutating',
                    riskSummary: 'This tool can change your DNAForge workspace.',
                  },
                  undefined,
                  active.approvalController.signal
                );
                const allowed = approvalChoiceAllows(choice);
                if (allowed) approvedCalls.add(toolRequest.callId);
                return allowed ? 'approved' : 'declined';
              } catch {
                return 'declined';
              }
            },
            execute: async (tool, toolRequest) => {
              const userApproved = approvedCalls.has(toolRequest.callId);
              const response = await executeHostedCodexLocalTool(
                {
                  turnId: request.turnId,
                  toolName: tool.name,
                  input: toolRequest.input,
                  actionId: toolRequest.callId,
                  effects: tool.effects,
                  ...(userApproved ? { userApproved: true } : {}),
                },
                {
                  callNativeTool: async ({ toolName, input, actionId, userApproved: approved }) => {
                    if (!input || typeof input !== 'object' || Array.isArray(input)) {
                      return {
                        ok: false,
                        code: 'invalid_request',
                        message: 'Direct API returned invalid local tool arguments.',
                      };
                    }
                    try {
                      const nativeResult = await nativeToolBroker.execute(
                        event.sender.id,
                        {
                          turnBindingToken,
                          workflowId: request.workflowId,
                          runId: request.runId,
                          turnId: request.turnId,
                          operationId: actionId,
                          toolName,
                          input: input as Record<string, unknown>,
                          shellSupervision: supervision.shellSupervision,
                          permissions,
                        },
                        { preapprovedByWorkflow: approved === true }
                      );
                      return { ok: true, ...nativeResult };
                    } catch (cause) {
                      return toHostedAiNativeToolFailure(cause);
                    }
                  },
                  callRendererTool: async ({ turnId, toolName, input, actionId }) => {
                    const scope = turnAuthority.authorizeScope(
                      event.sender.id,
                      turnBindingToken,
                      request
                    );
                    const projectScope = {
                      kind: 'project-roots' as const,
                      roots: scope.workspacePath ? [scope.workspacePath] : [],
                    };
                    const boundWorkspaceId = scope.workspacePath
                      ? `folder:${JSON.stringify(scope.workspacePath)}`
                      : '';
                    return bridge.callTool({
                      turnId,
                      toolName,
                      args: input,
                      actionId,
                      boundWorkspaceId,
                      projectScope,
                    });
                  },
                }
              );
              const mutating = tool.effects.includes('mutating');
              if (response.ok) {
                return { outcome: mutating ? 'applied' : 'no_effect', output: response.result };
              }
              if (mutating && mayHaveChanged(response)) {
                return { outcome: 'outcome_unknown', output: { error: response.error } };
              }
              return { outcome: 'no_effect', output: { error: response.error } };
            },
            onEvent: (turnEvent) => {
              if (turnEvent.type === 'text_delta') {
                emit({ kind: 'text_delta', delta: turnEvent.delta });
                return;
              }
              emit({
                kind: 'tool_completed',
                toolCallId: turnEvent.toolCallId,
                toolName: turnEvent.toolName,
                input: turnEvent.input,
                output: turnEvent.output,
                isError: turnEvent.isError,
              });
            },
          });
        }

        if (result.outcome !== 'completed' && result.outcome !== 'stopped') {
          return mapFailureResult(result);
        }
        return {
          ok: true,
          outcome: result.outcome,
          text: result.text,
        };
      } catch (cause) {
        return {
          ok: false,
          code: 'turn_failed',
          message: cause instanceof Error ? cause.message : 'The Direct API turn failed.',
        };
      } finally {
        active.approvalController.abort();
        active.runner?.stop();
        await drainTurnBinding(event.sender.id, turnBindingToken, request).catch(
          (error: unknown) => {
            console.error('[direct-api-native] completed turn cleanup is still pending', error);
          }
        );
        activeTurns.delete(key);
      }
    },
    stopTurn: async (event, raw: unknown): Promise<DirectApiTurnStopResult> => {
      const request = parseDirectApiTurnStopRequest(raw);
      if (!request) return { ok: false };
      const active = activeTurns.get(directApiTurnKey(event.sender.id, request));
      if (!active) return { ok: false };
      active.stopping = true;
      active.approvalController.abort();
      active.runner?.stop();
      return { ok: true };
    },
  });

  shutdownDirectApiTurnRef = async () => {
    for (const active of activeTurns.values()) {
      active.stopping = true;
      active.approvalController.abort();
      active.runner?.stop();
    }
    turnAuthority.clear();
    await nativeToolBroker.shutdown();
    activeTurns.clear();
    owners.clear();
  };
}

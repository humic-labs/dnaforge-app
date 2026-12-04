import type { ModelMessage } from 'ai';
import type {
  AgentCliModelPersonality,
  AgentCliModelReasoningEffort,
  AgentCliPermissionMode,
  AgentTransport,
} from '../../../platform';
import type { AgentAttachmentManifest } from '../../../shared/agent-attachments';
import type {
  AgentCapabilityControl,
  AgentCapabilitySelection,
} from '../../../shared/agent-capability-controls';
import type { ResolvedAgentPermissions } from '../../../shared/agent-permissions';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import type { HostedCodexBridge } from '../hosted-gateway';
import type { ProviderName } from '../providers';
import type { CliTranscriptAccumulator } from '../transports/cli';
import type { ChatStoreGet, ChatStoreSet } from './chat-runtime';
import type { ChatMessage } from './chat-types';
import { executeCliTurn } from './execute-cli-turn';
import { executeHostedCodexTurn } from './execute-hosted-codex-turn';
import { executeHostedTurn } from './execute-hosted-turn';
import type {
  FinishChatTurn,
  QueueMaterializedEntityReference,
  QueueProposedEntityReference,
  QueueTerminalMessage,
  TrackShadowLedgerAppend,
} from './turn-execution';

export type AgentTurnEngineId =
  | 'claude-agent-sdk'
  | 'codex-sdk'
  | 'grok-acp'
  | 'hosted-codex'
  | 'byok-provider';

export type AgentTurnEngineKind = 'cli' | 'hosted-codex' | 'byok';

export type AgentTurnDisposition = 'completed' | 'failed' | 'cancelled' | 'stopped';

export interface AgentTurnCommonContext {
  readonly set: ChatStoreSet;
  readonly get: ChatStoreGet;
  readonly conversationId: string;
  readonly turnId: string;
  readonly folders: WorkspaceFolder[];
  readonly content: string;
  readonly expandedMessages: ChatMessage[];
  readonly allowedExistingReferenceIds: string[];
  readonly workspaceScope: string | null;
  readonly isWorkspaceScopeCurrent: () => boolean;
  readonly workspacePath: string | null;
  readonly additionalAgentInstructions?: string;
  readonly controller: AbortController;
  readonly queueTerminalMessage: QueueTerminalMessage;
  readonly queueProposedEntityReference: QueueProposedEntityReference;
  readonly queueMaterializedEntityReference: QueueMaterializedEntityReference;
  readonly finishTurn: FinishChatTurn;
}

export interface CliAgentTurnRequest {
  readonly kind: 'cli';
  readonly common: AgentTurnCommonContext;
  readonly transport: AgentTransport;
  readonly requireCodexChatGptDefault?: true;
  readonly binaryPathOverride?: string;
  readonly permissionMode: AgentCliPermissionMode;
  readonly permissions: ResolvedAgentPermissions;
  readonly cliModelSettings?: {
    model: string | null;
    reasoningEffort: AgentCliModelReasoningEffort | null;
    serviceTier?: string | null;
    personality?: AgentCliModelPersonality | null;
  };
  readonly stagedReferenceIds: string[];
  readonly transcript?: CliTranscriptAccumulator;
  readonly capability?: AgentCapabilityControl | null;
  readonly capabilitySelection?: AgentCapabilitySelection;
  readonly attachments?: AgentAttachmentManifest[];
}

export interface HostedCodexAgentTurnRequest {
  readonly kind: 'hosted-codex';
  readonly common: AgentTurnCommonContext;
  readonly bridge: HostedCodexBridge;
  readonly tier: 'auto' | 'deep';
  readonly permissions: ResolvedAgentPermissions;
  readonly currentUserMessageId: string;
  readonly stagedReferenceIds: readonly string[];
}

export interface ByokAgentTurnRequest {
  readonly kind: 'byok';
  readonly common: AgentTurnCommonContext;
  readonly provider: ProviderName;
  readonly modelName: string;
  readonly apiKey: string;
  readonly modelMessages: ModelMessage[];
  readonly trackShadowLedgerAppend: TrackShadowLedgerAppend;
}

export type AgentTurnExecutionRequest =
  | CliAgentTurnRequest
  | HostedCodexAgentTurnRequest
  | ByokAgentTurnRequest;

export interface AgentTurnEngineAdapter<TKind extends AgentTurnEngineKind> {
  readonly kind: TKind;
  executeTurn(
    request: Extract<AgentTurnExecutionRequest, { kind: TKind }>
  ): Promise<AgentTurnDisposition>;
}

export interface AgentTurnEngineAdapters {
  readonly cli: AgentTurnEngineAdapter<'cli'>;
  readonly 'hosted-codex': AgentTurnEngineAdapter<'hosted-codex'>;
  readonly byok: AgentTurnEngineAdapter<'byok'>;
}

export interface AgentTurnExecutionResult {
  readonly engineId: AgentTurnEngineId;
  readonly disposition: AgentTurnDisposition;
}

export interface AgentTurnEngine {
  resolveEngineId(request: AgentTurnExecutionRequest): AgentTurnEngineId;
  executeTurn(request: AgentTurnExecutionRequest): Promise<AgentTurnExecutionResult>;
}

export function resolveAgentTurnEngineId(request: AgentTurnExecutionRequest): AgentTurnEngineId {
  if (request.kind === 'cli') return request.transport;
  if (request.kind === 'hosted-codex') return 'hosted-codex';
  return 'byok-provider';
}

export const defaultCliTurnEngineAdapter: AgentTurnEngineAdapter<'cli'> = {
  kind: 'cli',
  executeTurn: async (request) =>
    executeCliTurn({
      set: request.common.set,
      conversationId: request.common.conversationId,
      turnId: request.common.turnId,
      transport: request.transport,
      ...(request.requireCodexChatGptDefault ? { requireCodexChatGptDefault: true } : {}),
      ...(request.binaryPathOverride ? { binaryPathOverride: request.binaryPathOverride } : {}),
      permissionMode: request.permissionMode,
      permissions: request.permissions,
      additionalAgentInstructions: request.common.additionalAgentInstructions,
      cliModelSettings: request.cliModelSettings,
      folders: request.common.folders,
      expandedMessages: request.common.expandedMessages,
      content: request.common.content,
      stagedReferenceIds: request.stagedReferenceIds,
      allowedExistingReferenceIds: request.common.allowedExistingReferenceIds,
      workspaceScope: request.common.workspaceScope,
      isWorkspaceScopeCurrent: request.common.isWorkspaceScopeCurrent,
      workspacePath: request.common.workspacePath,
      controller: request.common.controller,
      transcript: request.transcript,
      queueTerminalMessage: request.common.queueTerminalMessage,
      queueProposedEntityReference: request.common.queueProposedEntityReference,
      queueMaterializedEntityReference: request.common.queueMaterializedEntityReference,
      capability: request.capability,
      capabilitySelection: request.capabilitySelection,
      attachments: request.attachments,
      finishTurn: request.common.finishTurn,
    }),
};

export const defaultHostedCodexTurnEngineAdapter: AgentTurnEngineAdapter<'hosted-codex'> = {
  kind: 'hosted-codex',
  executeTurn: async (request) =>
    executeHostedCodexTurn({
      bridge: request.bridge,
      set: request.common.set,
      get: request.common.get,
      conversationId: request.common.conversationId,
      turnId: request.common.turnId,
      tier: request.tier,
      permissions: request.permissions,
      folders: request.common.folders,
      expandedMessages: request.common.expandedMessages,
      currentUserMessageId: request.currentUserMessageId,
      stagedReferenceIds: request.stagedReferenceIds,
      allowedExistingReferenceIds: request.common.allowedExistingReferenceIds,
      workspaceScope: request.common.workspaceScope,
      isWorkspaceScopeCurrent: request.common.isWorkspaceScopeCurrent,
      workspacePath: request.common.workspacePath,
      additionalAgentInstructions: request.common.additionalAgentInstructions,
      controller: request.common.controller,
      queueTerminalMessage: request.common.queueTerminalMessage,
      queueProposedEntityReference: request.common.queueProposedEntityReference,
      queueMaterializedEntityReference: request.common.queueMaterializedEntityReference,
      finishTurn: request.common.finishTurn,
    }),
};

export const defaultByokTurnEngineAdapter: AgentTurnEngineAdapter<'byok'> = {
  kind: 'byok',
  executeTurn: async (request) =>
    executeHostedTurn({
      set: request.common.set,
      get: request.common.get,
      conversationId: request.common.conversationId,
      turnId: request.common.turnId,
      provider: request.provider,
      modelName: request.modelName,
      apiKey: request.apiKey,
      folders: request.common.folders,
      modelMessages: request.modelMessages,
      content: request.common.content,
      allowedExistingReferenceIds: request.common.allowedExistingReferenceIds,
      workspaceScope: request.common.workspaceScope,
      isWorkspaceScopeCurrent: request.common.isWorkspaceScopeCurrent,
      workspacePath: request.common.workspacePath,
      additionalAgentInstructions: request.common.additionalAgentInstructions,
      controller: request.common.controller,
      queueTerminalMessage: request.common.queueTerminalMessage,
      queueProposedEntityReference: request.common.queueProposedEntityReference,
      queueMaterializedEntityReference: request.common.queueMaterializedEntityReference,
      finishTurn: request.common.finishTurn,
      trackShadowLedgerAppend: request.trackShadowLedgerAppend,
    }),
};

export function createAgentTurnEngine(
  adapters: Partial<AgentTurnEngineAdapters> = {}
): AgentTurnEngine {
  const resolved: AgentTurnEngineAdapters = {
    cli: adapters.cli ?? defaultCliTurnEngineAdapter,
    'hosted-codex': adapters['hosted-codex'] ?? defaultHostedCodexTurnEngineAdapter,
    byok: adapters.byok ?? defaultByokTurnEngineAdapter,
  };

  return {
    resolveEngineId: resolveAgentTurnEngineId,
    async executeTurn(request): Promise<AgentTurnExecutionResult> {
      const engineId = resolveAgentTurnEngineId(request);
      if (request.kind === 'cli') {
        const disposition = await resolved.cli.executeTurn(request);
        return { engineId, disposition };
      }
      if (request.kind === 'hosted-codex') {
        const disposition = await resolved['hosted-codex'].executeTurn(request);
        return { engineId, disposition };
      }
      const disposition = await resolved.byok.executeTurn(request);
      return { engineId, disposition };
    },
  };
}

export const defaultAgentTurnEngine: AgentTurnEngine = createAgentTurnEngine();

export { createIsolatedTurnEventQueue, type IsolatedTurnEventQueue } from './turn-execution';

import type { AgentAttachmentManifest } from './agent-attachments';
import type { AgentPermissions } from './agent-permissions';
import type { ProviderName } from './ai-providers';

export interface DirectApiTurnIdentity {
  readonly workflowId: string;
  readonly runId: string;
  readonly turnId: string;
}

export interface DirectApiTurnStartRequest extends DirectApiTurnIdentity {
  readonly provider: ProviderName;
  readonly model: string;
  readonly developerInstructions: string;
  readonly userMessage: string;
  readonly priorConversationContext: string | null;
  readonly workspacePath: string | null;
  readonly permissions?: AgentPermissions;
  readonly attachments?: readonly AgentAttachmentManifest[];
}

export type DirectApiTurnResult =
  | {
      readonly ok: true;
      readonly outcome: 'completed' | 'stopped';
      readonly text: string;
    }
  | {
      readonly ok: false;
      readonly code:
        | 'invalid_request'
        | 'missing_api_key'
        | 'app_server_unavailable'
        | 'request_too_large'
        | 'session_budget_exceeded'
        | 'policy_blocked'
        | 'tool_failed'
        | 'provider_error'
        | 'turn_failed';
      readonly message: string;
      readonly statusCode?: number;
    };

export type DirectApiTurnStopRequest = DirectApiTurnIdentity;

export interface DirectApiTurnStopResult {
  readonly ok: boolean;
}

export type DirectApiTurnEvent =
  | (DirectApiTurnIdentity & {
      readonly kind: 'text_delta';
      readonly delta: string;
    })
  | (DirectApiTurnIdentity & {
      readonly kind: 'tool_completed';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly input: unknown;
      readonly output: unknown;
      readonly isError: boolean;
    });

export interface DirectApiTurnBridge {
  startTurn(request: DirectApiTurnStartRequest): Promise<DirectApiTurnResult>;
  stopTurn(request: DirectApiTurnStopRequest): Promise<DirectApiTurnStopResult>;
  onTurnEvent(callback: (event: DirectApiTurnEvent) => void): () => void;
}

export const DIRECT_API_TURN_EVENT_CHANNEL = 'directApiTurn:turnEvent';

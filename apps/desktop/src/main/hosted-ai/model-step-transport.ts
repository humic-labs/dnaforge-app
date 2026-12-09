import type {
  HostedFinishReason,
  HostedStreamEvent,
  HostedUsage,
} from '@waypoint/hosted-ai-contract';
import type {
  HostedCodexGatewayWorkflow,
  HostedResponsesStepInput,
} from '../hosted-codex/hosted-gateway-workflow';

export type NativeRunnerStepEvent =
  | { readonly event: 'accepted'; readonly seq: number }
  | { readonly event: 'text_delta'; readonly seq: number; readonly delta: string }
  | {
      readonly event: 'reasoning_delta';
      readonly seq: number;
      readonly summary: true;
      readonly delta: string;
      readonly providerMetadata?: Extract<
        HostedStreamEvent,
        { event: 'reasoning_delta' }
      >['providerMetadata'];
    }
  | {
      readonly event: 'reasoning_continuation';
      readonly seq: number;
      readonly itemId: string;
      readonly encryptedContent: string;
    }
  | {
      readonly event: 'tool_call';
      readonly seq: number;
      readonly toolCallId: string;
      readonly name: string;
      readonly input?: unknown;
    }
  | {
      readonly event: 'child_tool_call';
      readonly seq: number;
      readonly toolCallId: string;
      readonly name: string;
      readonly input?: unknown;
    }
  | {
      readonly event: 'finish';
      readonly seq: number;
      readonly outcome: 'completed' | 'reconciliation_required';
      readonly usage: HostedUsage;
      readonly finishReason: HostedFinishReason;
    }
  | {
      readonly event: 'error';
      readonly seq: number;
      readonly code?: string;
      readonly message: string;
      readonly httpStatusCode?: number | null;
    };

export type NativeRunnerStepErrorCode = 'missing_api_key' | 'invalid_request' | 'provider_error';

export class NativeRunnerStepError extends Error {
  constructor(
    readonly code: NativeRunnerStepErrorCode,
    message: string,
    readonly httpStatusCode: number | null = null
  ) {
    super(message);
    this.name = 'NativeRunnerStepError';
  }
}

export interface ModelStepTransport {
  readonly kind: 'hosted-gateway' | 'direct-api';
  step(
    request: HostedResponsesStepInput,
    signal?: AbortSignal
  ): AsyncIterable<NativeRunnerStepEvent>;
}

export function createHostedGatewayTransport(
  workflow: Pick<HostedCodexGatewayWorkflow, 'step'>
): ModelStepTransport {
  return {
    kind: 'hosted-gateway',
    step(request) {
      return workflow.step(request);
    },
  };
}

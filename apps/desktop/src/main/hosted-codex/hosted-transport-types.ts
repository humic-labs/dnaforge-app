import type { HostedCodexTurnResult, HostedTurnFailureCode } from '../../shared/hosted-codex-ipc';
import type { HostedToolInventoryObservation } from './tool-inventory-observation';

export interface ResponsesTransportValueShape {
  readonly type: 'array' | 'boolean' | 'null' | 'number' | 'object' | 'string';
  readonly utf8Bytes?: number;
  readonly length?: number;
  readonly fieldCount?: number;
}

export interface ResponsesTransportEventShape {
  readonly type: string;
  readonly fields: Readonly<Record<string, ResponsesTransportValueShape>>;
}

export interface ResponsesTransportTrace {
  readonly responseSequence: number;
  readonly requestSequence?: number;
  readonly toolInventory?: HostedToolInventoryObservation;
  readonly gatewayEventTotal: number;
  readonly gatewayEvents: readonly ResponsesTransportEventShape[];
  readonly responsesEventTotal: number;
  readonly responsesEvents: readonly ResponsesTransportEventShape[];
  readonly outcome: 'completed' | 'step_error' | 'translation_error';
  readonly errorCode: string | null;
  readonly responseDigest: string;
}

export interface ResponsesRequestSizeTrace {
  readonly requestSequence: number;
  readonly phase: 'initial' | 'continuation';
  readonly measuredBytes: number;
  readonly warningBytes: number;
  readonly maximumBytes: number;
  readonly threshold: 'normal' | 'warning' | 'maximum';
  readonly disposition: 'accepted' | 'rejected';
  readonly gatewayAttempted: boolean;
}

export type ResponsesStepFailureCode =
  | 'gateway_not_configured'
  | 'gateway_signed_out'
  | 'gateway_invalid_request'
  | 'gateway_request_too_large'
  | 'gateway_paused'
  | 'gateway_allowance_exhausted'
  | 'gateway_rate_limited'
  | 'gateway_provider_exposure_reconciliation_required'
  | 'gateway_allowance_or_policy_rejected'
  | 'gateway_unavailable';

export class ResponsesStepFailure extends Error {
  constructor(readonly code: ResponsesStepFailureCode) {
    super('the gateway step was refused');
    this.name = 'ResponsesStepFailure';
  }
}

export class HostedCodexStreamFailure extends Error {
  constructor(
    readonly code: Extract<HostedCodexTurnResult, { ok: false }>['code'],
    message: string
  ) {
    super(message);
    this.name = 'HostedCodexStreamFailure';
  }
}

export interface HostedTurnFailure {
  readonly code: HostedTurnFailureCode;
  readonly httpStatusCode: number | null;
  readonly willRetry: boolean;
}

import { isCommonRendererEventProperty } from '@waypoint/analytics-policy';
import { CLOSED_BETA_EVENT_PROPERTIES, type ClosedBetaEvent } from './analytics-registry.generated';

export interface TelemetryContractViolation {
  process: 'main' | 'renderer';
  event: string;
  reason: string;
  keys: readonly string[];
}

export function telemetryContractViolationMessage(violation: TelemetryContractViolation): string {
  const keys = violation.keys.length > 0 ? ` [${violation.keys.join(', ')}]` : '';
  return (
    `[TELEMETRY CONTRACT VIOLATION] ${violation.process} ${violation.event}: ` +
    `${violation.reason}${keys}. Production silently drops this. Register the ` +
    'event/property in tools/devops/analytics/registry.json and give it a sanitizer ' +
    'rule in apps/desktop/src/shared/analytics-allowlist.ts.'
  );
}

export function failLoudlyOnTelemetryContractViolation(
  violation: TelemetryContractViolation,
  isDevelopment: boolean
): void {
  const error = new Error(telemetryContractViolationMessage(violation));
  console.error(error);
  if (!isDevelopment) return;
  setTimeout(() => {
    throw error;
  }, 0);
}

type PropertyRejectionReason = 'unknown_property' | 'invalid_property' | 'mixed_property';
export type PayloadRejectionReason = 'unknown_event' | PropertyRejectionReason;

export function classifyRejectedProperties(
  process: TelemetryContractViolation['process'],
  event: ClosedBetaEvent,
  input: Record<string, unknown> | undefined,
  sanitized: Record<string, unknown>
): { keys: string[]; reason: PropertyRejectionReason } | null {
  if (event === 'telemetry_payload_rejected' || !input) return null;
  const eventKeys = new Set<string>(CLOSED_BETA_EVENT_PROPERTIES[event]);
  const unknownKeys: string[] = [];
  const invalidKeys: string[] = [];
  for (const key of Object.keys(input)) {
    const declared = eventKeys.has(key);
    if (process === 'main' && !declared && key === '$insert_id') continue;
    if (!declared && !(process === 'renderer' && isCommonRendererEventProperty(key))) {
      unknownKeys.push(key);
    } else if (!(key in sanitized)) {
      invalidKeys.push(key);
    }
  }
  const keys = [...unknownKeys, ...invalidKeys];
  if (keys.length === 0) return null;
  const reason =
    unknownKeys.length > 0 && invalidKeys.length > 0
      ? 'mixed_property'
      : unknownKeys.length > 0
        ? 'unknown_property'
        : 'invalid_property';
  return { keys, reason };
}

export function payloadRejectionProperties(
  rejectedEvent: string,
  rejectedPropertyKeys: string[],
  reason: PayloadRejectionReason
) {
  return {
    feature_area: 'telemetry',
    rejected_event: rejectedEvent,
    rejected_property_keys: rejectedPropertyKeys.sort().join(','),
    rejected_property_count: rejectedPropertyKeys.length,
    rejection_reason: reason,
    occurred_at_ms: Date.now(),
  };
}

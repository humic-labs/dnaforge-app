import { isUnknownRecord } from './unknown-record';

const DIAGNOSTIC_TRACE_KINDS = new Set(['assistant_text', 'lifecycle', 'result', 'unknown']);
const DIAGNOSTIC_PROVIDER_EVENTS = new Set(['thread.started', 'turn.started', 'turn.completed']);

export function isChatVisibleAgentTraceEvent(event: {
  display?: unknown;
  providerEventType?: unknown;
}): boolean {
  if (!isUnknownRecord(event.display)) return false;
  if (event.display.visibility === 'chat') return true;
  if (event.display.visibility === 'diagnostic') return false;
  if (
    typeof event.providerEventType === 'string' &&
    DIAGNOSTIC_PROVIDER_EVENTS.has(event.providerEventType)
  )
    return false;
  const kind = event.display.kind;
  return typeof kind === 'string' && kind.length > 0 && !DIAGNOSTIC_TRACE_KINDS.has(kind);
}

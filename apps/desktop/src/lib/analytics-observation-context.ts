import { getAnalyticsIdentifiedAccountId, isAnalyticsCaptureReady } from './analytics';
import { getTelemetryCorrelationContext } from './telemetry-correlation';

export interface ObservationContext {
  account: string | null;
  session: string;
  episode: string;
}

export function createObservationId(): string | null {
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 15) | 64;
    bytes[8] = (bytes[8]! & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } catch {
    return null;
  }
}

export function captureObservationContext(): ObservationContext | null {
  try {
    if (!isAnalyticsCaptureReady()) return null;
    const current = getTelemetryCorrelationContext();
    return {
      account: getAnalyticsIdentifiedAccountId(),
      session: current.appSessionId,
      episode: current.episodeCorrelationId,
    };
  } catch {
    return null;
  }
}

export function isObservationContextCurrent(context: ObservationContext): boolean {
  if (!isAnalyticsCaptureReady() || getAnalyticsIdentifiedAccountId() !== context.account)
    return false;
  const current = getTelemetryCorrelationContext();
  return (
    current.appSessionId === context.session && current.episodeCorrelationId === context.episode
  );
}

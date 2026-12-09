import { resolveSidecarBaseUrl, sidecarFetch } from '../../services/sidecar-session';
import {
  isValidOriginFailureClass,
  isValidOriginPhase,
  type OriginFailureClass,
  type OriginLifecycleEvent,
  type OriginPhase,
} from '../../shared/genome/remote-origin-errors';

export {
  BbiOriginError,
  canonicalOriginFromUri,
  extractOriginErrorMeta,
  isOriginAdjudicatedBackoff,
  parseRetryAfterHeaderMs,
  parseSidecarOriginErrorDetail,
  type OriginFailureClass,
  type OriginLifecycleEvent,
  type OriginPhase,
  type RemoteOriginErrorMeta,
} from '../../shared/genome/remote-origin-errors';

export interface RemoteOriginHealthSnapshot {
  readonly origin: string;
  readonly originClass: string;
  readonly phase: OriginPhase;
  readonly protocol: string | null;
  readonly concurrencyLimit: number;
  readonly activeRequests: number;
  readonly queuedRequests: number;
  readonly consecutiveFailures: number;
  readonly retryAfterMs: number | null;
  readonly lastFailureClass: OriginFailureClass | null;
  readonly lastFailureMessage: string | null;
  readonly ewmaRttMs: number | null;
  readonly totalRequests: number;
  readonly totalFailures: number;
  readonly staleSocketRetries: number;
  readonly circuitOpenCount: number;
}

export interface RemoteReplicaStats {
  readonly failovers: number;
  readonly verifiedMirrors: number;
  readonly rejectedMirrors: number;
  readonly primaryRecoveries: number;
}

export interface RemoteOriginDiagnosticsSnapshot {
  readonly origins: ReadonlyArray<RemoteOriginHealthSnapshot>;
  readonly replicas: RemoteReplicaStats | null;
}

interface ReplicaStatsWire {
  failovers?: unknown;
  verified_mirrors?: unknown;
  rejected_mirrors?: unknown;
  primary_recoveries?: unknown;
}

interface OriginHealthWire {
  origin?: unknown;
  origin_class?: unknown;
  phase?: unknown;
  protocol?: unknown;
  concurrency_limit?: unknown;
  active_requests?: unknown;
  queued_requests?: unknown;
  consecutive_failures?: unknown;
  retry_after_s?: unknown;
  last_failure_class?: unknown;
  last_failure_message?: unknown;
  ewma_rtt_ms?: unknown;
  total_requests?: unknown;
  total_failures?: unknown;
  stale_socket_retries?: unknown;
  circuit_open_count?: unknown;
}

function parseOriginSnapshot(raw: unknown): RemoteOriginHealthSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const wire = raw as OriginHealthWire;
  if (typeof wire.origin !== 'string' || !isValidOriginPhase(wire.phase)) return null;
  return {
    origin: wire.origin,
    originClass: typeof wire.origin_class === 'string' ? wire.origin_class : 'generic',
    phase: wire.phase,
    protocol: typeof wire.protocol === 'string' ? wire.protocol : null,
    concurrencyLimit:
      typeof wire.concurrency_limit === 'number' && Number.isFinite(wire.concurrency_limit)
        ? wire.concurrency_limit
        : 1,
    activeRequests:
      typeof wire.active_requests === 'number' && Number.isFinite(wire.active_requests)
        ? wire.active_requests
        : 0,
    queuedRequests:
      typeof wire.queued_requests === 'number' && Number.isFinite(wire.queued_requests)
        ? wire.queued_requests
        : 0,
    consecutiveFailures:
      typeof wire.consecutive_failures === 'number' && Number.isFinite(wire.consecutive_failures)
        ? wire.consecutive_failures
        : 0,
    retryAfterMs:
      typeof wire.retry_after_s === 'number' && Number.isFinite(wire.retry_after_s)
        ? Math.max(0, Math.round(wire.retry_after_s * 1_000))
        : null,
    lastFailureClass: isValidOriginFailureClass(wire.last_failure_class)
      ? wire.last_failure_class
      : null,
    lastFailureMessage:
      typeof wire.last_failure_message === 'string' ? wire.last_failure_message : null,
    ewmaRttMs:
      typeof wire.ewma_rtt_ms === 'number' && Number.isFinite(wire.ewma_rtt_ms)
        ? wire.ewma_rtt_ms
        : null,
    totalRequests:
      typeof wire.total_requests === 'number' && Number.isFinite(wire.total_requests)
        ? wire.total_requests
        : 0,
    totalFailures:
      typeof wire.total_failures === 'number' && Number.isFinite(wire.total_failures)
        ? wire.total_failures
        : 0,
    staleSocketRetries:
      typeof wire.stale_socket_retries === 'number' && Number.isFinite(wire.stale_socket_retries)
        ? wire.stale_socket_retries
        : 0,
    circuitOpenCount:
      typeof wire.circuit_open_count === 'number' && Number.isFinite(wire.circuit_open_count)
        ? wire.circuit_open_count
        : 0,
  };
}

function parseReplicaStats(raw: unknown): RemoteReplicaStats | null {
  if (!raw || typeof raw !== 'object') return null;
  const wire = raw as ReplicaStatsWire;
  const asCount = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return {
    failovers: asCount(wire.failovers),
    verifiedMirrors: asCount(wire.verified_mirrors),
    rejectedMirrors: asCount(wire.rejected_mirrors),
    primaryRecoveries: asCount(wire.primary_recoveries),
  };
}

export async function fetchRemoteOriginDiagnostics(
  origin?: string,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {}
): Promise<RemoteOriginDiagnosticsSnapshot> {
  const baseUrl = (await resolveSidecarBaseUrl('indexed-ranges')).replace(/\/+$/, '');
  const query = origin ? `?origin=${encodeURIComponent(origin)}` : '';
  const response = await sidecarFetch(
    `${baseUrl}/external/origins/health${query}`,
    { method: 'GET', signal: options.signal },
    options.fetchImpl ?? fetch
  );
  if (!response.ok) return { origins: [], replicas: null };
  const body = (await response.json()) as { origins?: unknown; replicas?: unknown };
  const origins = Array.isArray(body.origins)
    ? body.origins
        .map(parseOriginSnapshot)
        .filter((item): item is RemoteOriginHealthSnapshot => item !== null)
    : [];
  return {
    origins,
    replicas: parseReplicaStats(body.replicas),
  };
}

export async function fetchRemoteOriginHealth(
  origin?: string,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {}
): Promise<ReadonlyArray<RemoteOriginHealthSnapshot>> {
  const snapshot = await fetchRemoteOriginDiagnostics(origin, options);
  return snapshot.origins;
}

export async function resetRemoteOrigin(
  origin?: string | null,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {}
): Promise<ReadonlyArray<RemoteOriginHealthSnapshot>> {
  const baseUrl = (await resolveSidecarBaseUrl('indexed-ranges')).replace(/\/+$/, '');
  const response = await sidecarFetch(
    `${baseUrl}/external/origins/reset`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: origin ?? null }),
      signal: options.signal,
    },
    options.fetchImpl ?? fetch
  );
  if (!response.ok) return [];
  const body = (await response.json()) as { origins?: unknown };
  if (!Array.isArray(body.origins)) return [];
  return body.origins
    .map(parseOriginSnapshot)
    .filter((item): item is RemoteOriginHealthSnapshot => item !== null);
}

export async function notifyRemoteOriginLifecycle(
  event: OriginLifecycleEvent,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {}
): Promise<ReadonlyArray<RemoteOriginHealthSnapshot>> {
  const baseUrl = (await resolveSidecarBaseUrl('indexed-ranges')).replace(/\/+$/, '');
  const response = await sidecarFetch(
    `${baseUrl}/external/origins/lifecycle`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event }),
      signal: options.signal,
    },
    options.fetchImpl ?? fetch
  );
  if (!response.ok) return [];
  const body = (await response.json()) as { origins?: unknown };
  if (!Array.isArray(body.origins)) return [];
  return body.origins
    .map(parseOriginSnapshot)
    .filter((item): item is RemoteOriginHealthSnapshot => item !== null);
}

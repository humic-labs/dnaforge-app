export type OriginPhase =
  | 'online'
  | 'degraded'
  | 'probing'
  | 'rate_limited'
  | 'unreachable'
  | 'offline';

export type OriginFailureClass =
  | 'transient_network'
  | 'rate_limited'
  | 'auth_required'
  | 'permanent_protocol'
  | 'source_mutated'
  | 'network_offline'
  | 'stale_socket'
  | 'cancelled';

export type OriginLifecycleEvent = 'suspend' | 'wake' | 'online' | 'offline' | 'network_changed';

export interface RemoteOriginErrorMeta {
  readonly origin?: string;
  readonly originPhase?: OriginPhase;
  readonly failureClass?: OriginFailureClass;
  readonly retryAfterMs?: number;
  readonly failureKind?: string;
  readonly retryable?: boolean;
  readonly statusCode?: number;
}

const VALID_ORIGIN_PHASES = new Set<string>([
  'online',
  'degraded',
  'probing',
  'rate_limited',
  'unreachable',
  'offline',
]);

const VALID_FAILURE_CLASSES = new Set<string>([
  'transient_network',
  'rate_limited',
  'auth_required',
  'permanent_protocol',
  'source_mutated',
  'network_offline',
  'stale_socket',
  'cancelled',
]);

export function isValidOriginPhase(value: unknown): value is OriginPhase {
  return typeof value === 'string' && VALID_ORIGIN_PHASES.has(value);
}

export function isValidOriginFailureClass(value: unknown): value is OriginFailureClass {
  return typeof value === 'string' && VALID_FAILURE_CLASSES.has(value);
}

export class BbiOriginError extends Error {
  readonly origin?: string;
  readonly originPhase?: OriginPhase;
  readonly failureClass?: OriginFailureClass;
  readonly retryAfterMs?: number;
  readonly failureKind?: string;
  readonly retryable?: boolean;
  readonly statusCode?: number;

  constructor(message: string, meta: RemoteOriginErrorMeta = {}) {
    super(message);
    this.name = 'BbiOriginError';
    if (meta.origin !== undefined) this.origin = meta.origin;
    if (meta.originPhase !== undefined) this.originPhase = meta.originPhase;
    if (meta.failureClass !== undefined) this.failureClass = meta.failureClass;
    if (meta.retryAfterMs !== undefined) this.retryAfterMs = meta.retryAfterMs;
    if (meta.failureKind !== undefined) this.failureKind = meta.failureKind;
    if (meta.retryable !== undefined) this.retryable = meta.retryable;
    if (meta.statusCode !== undefined) this.statusCode = meta.statusCode;
  }
}

export function canonicalOriginFromUri(rawUri: string | undefined | null): string | null {
  if (!rawUri) return null;
  try {
    const parsed = new URL(rawUri);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
    const port = parsed.port || defaultPort;
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

export function parseRetryAfterHeaderMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(300_000, Math.round(asSeconds * 1_000));
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.min(300_000, Math.max(0, timestamp - Date.now()));
  }
  return undefined;
}

export function parseSidecarOriginErrorDetail(
  detail: unknown,
  options: { readonly statusCode?: number; readonly retryAfterHeader?: string | null } = {}
): (RemoteOriginErrorMeta & { readonly message?: string }) | null {
  const headerRetryMs = parseRetryAfterHeaderMs(options.retryAfterHeader);
  if (!detail || typeof detail !== 'object') {
    if (headerRetryMs === undefined && options.statusCode === undefined) return null;
    return {
      ...(options.statusCode !== undefined ? { statusCode: options.statusCode } : {}),
      ...(headerRetryMs !== undefined ? { retryAfterMs: headerRetryMs } : {}),
    };
  }
  const record = detail as Record<string, unknown>;
  const origin = typeof record.origin === 'string' && record.origin ? record.origin : undefined;
  const originPhase = isValidOriginPhase(record.origin_phase) ? record.origin_phase : undefined;
  const failureClass = isValidOriginFailureClass(record.failure_class)
    ? record.failure_class
    : undefined;
  const retryAfterMs =
    typeof record.retry_after_s === 'number' &&
    Number.isFinite(record.retry_after_s) &&
    record.retry_after_s >= 0
      ? Math.min(300_000, Math.round(record.retry_after_s * 1_000))
      : headerRetryMs;
  const failureKind =
    typeof record.failure_kind === 'string' && record.failure_kind
      ? record.failure_kind
      : undefined;
  const retryable = typeof record.retryable === 'boolean' ? record.retryable : undefined;
  const statusCode =
    typeof record.status_code === 'number' && Number.isFinite(record.status_code)
      ? record.status_code
      : options.statusCode;
  const message =
    typeof record.message === 'string' && record.message.trim() ? record.message.trim() : undefined;
  if (
    origin === undefined &&
    originPhase === undefined &&
    failureClass === undefined &&
    retryAfterMs === undefined &&
    failureKind === undefined &&
    retryable === undefined &&
    message === undefined
  ) {
    return null;
  }
  return {
    ...(origin !== undefined ? { origin } : {}),
    ...(originPhase !== undefined ? { originPhase } : {}),
    ...(failureClass !== undefined ? { failureClass } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(failureKind !== undefined ? { failureKind } : {}),
    ...(retryable !== undefined ? { retryable } : {}),
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

export function extractOriginErrorMeta(error: unknown): RemoteOriginErrorMeta | null {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth += 1) {
    const candidate = current as Record<string, unknown>;
    const hasMeta =
      typeof candidate.origin === 'string' ||
      typeof candidate.originPhase === 'string' ||
      typeof candidate.failureClass === 'string' ||
      typeof candidate.retryAfterMs === 'number' ||
      typeof candidate.failureKind === 'string';
    if (hasMeta) {
      return {
        ...(typeof candidate.origin === 'string' ? { origin: candidate.origin } : {}),
        ...(isValidOriginPhase(candidate.originPhase) ? { originPhase: candidate.originPhase } : {}),
        ...(isValidOriginFailureClass(candidate.failureClass)
          ? { failureClass: candidate.failureClass }
          : {}),
        ...(typeof candidate.retryAfterMs === 'number' && Number.isFinite(candidate.retryAfterMs)
          ? { retryAfterMs: candidate.retryAfterMs }
          : {}),
        ...(typeof candidate.failureKind === 'string'
          ? { failureKind: candidate.failureKind }
          : {}),
        ...(typeof candidate.retryable === 'boolean' ? { retryable: candidate.retryable } : {}),
        ...(typeof candidate.statusCode === 'number' && Number.isFinite(candidate.statusCode)
          ? { statusCode: candidate.statusCode }
          : {}),
      };
    }
    current = 'cause' in candidate ? candidate.cause : null;
  }
  return null;
}

export function isOriginAdjudicatedBackoff(meta: RemoteOriginErrorMeta | null | undefined): boolean {
  if (!meta) return false;
  return (
    meta.originPhase === 'unreachable' ||
    meta.originPhase === 'rate_limited' ||
    meta.originPhase === 'offline' ||
    meta.originPhase === 'probing'
  );
}

import type {
  OriginFailureClass,
  OriginLifecycleEvent,
  OriginPhase,
} from '../../shared/genome/remote-origin-errors';

export interface TrackOriginHealthProjection {
  readonly origin: string;
  readonly phase: OriginPhase;
  readonly failureClass?: OriginFailureClass;
  readonly retryAfterMs?: number;
  readonly nextProbeAtMs?: number;
  readonly message?: string;
}

export interface OriginFailureSignal {
  readonly origin: string;
  readonly phase?: OriginPhase;
  readonly failureClass?: OriginFailureClass;
  readonly retryAfterMs?: number;
  readonly retryable: boolean;
  readonly message: string;
}

interface OriginEntry {
  phase: OriginPhase;
  failureClass?: OriginFailureClass;
  retryAfterMs?: number;
  nextProbeAtMs?: number;
  message?: string;
  attempt: number;
  exhausted: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_BASE_RETRY_MS = 250;
const MAX_RETRY_DELAY_MS = 30_000;
const MAX_ORIGIN_AUTOMATIC_PROBES = 5;

export class TrackOriginStateMachine {
  private readonly origins = new Map<string, OriginEntry>();
  private readonly now: () => number;
  private readonly onProbeReady: (origin: string) => void;
  private offline = false;
  private suspended = false;
  private disposed = false;

  constructor(options: {
    readonly onProbeReady: (origin: string) => void;
    readonly now?: () => number;
  }) {
    this.onProbeReady = options.onProbeReady;
    this.now = options.now ?? (() => Date.now());
  }

  canFetchOrigin(origin: string): boolean {
    if (this.disposed || this.offline || this.suspended) return false;
    const entry = this.origins.get(origin);
    if (!entry) return true;
    if (entry.exhausted || entry.timer !== null) return false;
    return entry.phase === 'online' || entry.phase === 'probing';
  }

  isOffline(): boolean {
    return this.offline;
  }

  isExhausted(origin: string): boolean {
    return this.origins.get(origin)?.exhausted === true;
  }

  isRecovering(origin: string): boolean {
    const entry = this.origins.get(origin);
    if (!entry || this.offline || entry.exhausted) return false;
    return entry.timer !== null || entry.phase === 'probing';
  }

  recordSuccess(origin: string): void {
    const entry = this.origins.get(origin);
    if (!entry) return;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.phase = this.offline ? 'offline' : 'online';
    entry.failureClass = undefined;
    entry.retryAfterMs = undefined;
    entry.nextProbeAtMs = undefined;
    entry.message = undefined;
    entry.attempt = 0;
    entry.exhausted = false;
  }

  recordFailure(signal: OriginFailureSignal): 'recovering' | 'blocked' {
    if (this.disposed) return 'blocked';
    const entry = this.getOrCreate(signal.origin);
    if (this.suspended) return 'recovering';

    if (
      this.offline ||
      signal.phase === 'offline' ||
      signal.failureClass === 'network_offline'
    ) {
      this.clearTimer(entry);
      entry.phase = 'offline';
      entry.failureClass = 'network_offline';
      entry.retryAfterMs = undefined;
      entry.nextProbeAtMs = undefined;
      entry.message = signal.message;
      return 'blocked';
    }

    if (!signal.retryable) {
      return 'blocked';
    }

    if (entry.exhausted) {
      entry.message = signal.message;
      return 'blocked';
    }

    if (entry.timer !== null) {
      if (signal.retryAfterMs !== undefined && signal.retryAfterMs > 0) {
        entry.retryAfterMs = signal.retryAfterMs;
      }
      if (signal.phase && signal.phase !== 'online') {
        entry.phase = signal.phase;
      }
      entry.message = signal.message;
      return 'recovering';
    }

    entry.attempt += 1;
    if (entry.attempt > MAX_ORIGIN_AUTOMATIC_PROBES) {
      entry.phase = signal.phase ?? 'unreachable';
      entry.failureClass = signal.failureClass ?? 'transient_network';
      entry.retryAfterMs = undefined;
      entry.nextProbeAtMs = undefined;
      entry.message = signal.message;
      entry.exhausted = true;
      return 'blocked';
    }

    const delayMs =
      signal.retryAfterMs !== undefined && signal.retryAfterMs >= 0
        ? Math.min(MAX_RETRY_DELAY_MS, Math.max(DEFAULT_BASE_RETRY_MS, signal.retryAfterMs))
        : Math.min(MAX_RETRY_DELAY_MS, DEFAULT_BASE_RETRY_MS * 2 ** Math.min(entry.attempt - 1, 7));

    entry.phase =
      signal.phase && signal.phase !== 'online'
        ? signal.phase
        : signal.failureClass === 'rate_limited'
          ? 'rate_limited'
          : 'degraded';
    entry.failureClass = signal.failureClass ?? 'transient_network';
    entry.retryAfterMs = delayMs;
    entry.nextProbeAtMs = this.now() + delayMs;
    entry.message = signal.message;

    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (this.disposed || this.offline || this.origins.get(signal.origin) !== entry) return;
      entry.phase = 'probing';
      entry.retryAfterMs = undefined;
      entry.nextProbeAtMs = undefined;
      this.onProbeReady(signal.origin);
    }, delayMs);

    return 'recovering';
  }

  resetOrigin(origin?: string | null): void {
    if (origin) {
      const entry = this.origins.get(origin);
      if (!entry) return;
      this.clearTimer(entry);
      entry.phase = this.offline ? 'offline' : 'online';
      entry.failureClass = undefined;
      entry.retryAfterMs = undefined;
      entry.nextProbeAtMs = undefined;
      entry.message = undefined;
      entry.attempt = 0;
      entry.exhausted = false;
      return;
    }
    for (const entry of this.origins.values()) {
      this.clearTimer(entry);
      entry.phase = this.offline ? 'offline' : 'online';
      entry.failureClass = undefined;
      entry.retryAfterMs = undefined;
      entry.nextProbeAtMs = undefined;
      entry.message = undefined;
      entry.attempt = 0;
      entry.exhausted = false;
    }
  }

  notifyLifecycle(event: OriginLifecycleEvent): ReadonlyArray<string> {
    if (event === 'suspend') {
      this.suspended = true;
      return [];
    }
    if (event === 'offline') {
      this.offline = true;
      for (const entry of this.origins.values()) {
        this.clearTimer(entry);
        entry.phase = 'offline';
        entry.failureClass = 'network_offline';
        entry.retryAfterMs = undefined;
        entry.nextProbeAtMs = undefined;
      }
      return [];
    }
    this.suspended = false;
    this.offline = false;
    const readyOrigins: string[] = [];
    for (const [origin, entry] of this.origins.entries()) {
      if (entry.phase !== 'online' || entry.exhausted) {
        this.clearTimer(entry);
        entry.phase = 'probing';
        entry.attempt = 0;
        entry.exhausted = false;
        entry.retryAfterMs = undefined;
        entry.nextProbeAtMs = undefined;
        readyOrigins.push(origin);
      }
    }
    return readyOrigins;
  }

  snapshot(origin: string): TrackOriginHealthProjection {
    if (this.offline) {
      return {
        origin,
        phase: 'offline',
        failureClass: 'network_offline',
      };
    }
    const entry = this.origins.get(origin);
    if (!entry) {
      return { origin, phase: 'online' };
    }
    const remainingMs =
      entry.nextProbeAtMs !== undefined ? Math.max(0, entry.nextProbeAtMs - this.now()) : undefined;
    return {
      origin,
      phase: entry.phase,
      ...(entry.failureClass !== undefined ? { failureClass: entry.failureClass } : {}),
      ...(remainingMs !== undefined ? { retryAfterMs: remainingMs } : {}),
      ...(entry.nextProbeAtMs !== undefined ? { nextProbeAtMs: entry.nextProbeAtMs } : {}),
      ...(entry.message !== undefined ? { message: entry.message } : {}),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.origins.values()) this.clearTimer(entry);
    this.origins.clear();
  }

  private getOrCreate(origin: string): OriginEntry {
    let entry = this.origins.get(origin);
    if (!entry) {
      entry = {
        phase: this.offline ? 'offline' : 'online',
        attempt: 0,
        exhausted: false,
        timer: null,
      };
      this.origins.set(origin, entry);
    }
    return entry;
  }

  private clearTimer(entry: OriginEntry): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }
}

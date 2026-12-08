import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { RefreshIcon } from '../../../components/icons';
import { PortalMenu } from '../../../components/PortalMenu';
import {
  Button,
  navigationStatusClass,
  UI_PROSE_WRAP_CLASS,
} from '../../../components/ui';
import { safeFocus } from '../../../shared/utils/safeFocus';
import type { OriginFailureClass, OriginPhase } from '../../../shared/genome/remote-origin-errors';
import type { TrackCoverageKind } from '../multi-lod-tile-compositor';
import {
  fetchRemoteOriginDiagnostics,
  type RemoteOriginHealthSnapshot,
  type RemoteReplicaStats,
} from '../remote-origin-client';
import type { TrackOriginHealthProjection } from '../track-origin-state-machine';

type TrackOriginGutterMode = 'recovering' | 'offline' | 'source-changed';

function formatOriginHost(origin: string): string {
  try {
    const parsed = new URL(origin);
    const defaultPort =
      (parsed.protocol === 'https:' && parsed.port === '443') ||
      (parsed.protocol === 'http:' && parsed.port === '80');
    if (!parsed.port || defaultPort) return parsed.hostname;
    return `${parsed.hostname}:${parsed.port}`;
  } catch {
    return origin;
  }
}

function isLocalLoopbackOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return (
      hostname === '127.0.0.1' ||
      hostname === 'localhost' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

function phaseDisplay(phase: OriginPhase): {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'error';
} {
  switch (phase) {
    case 'online':
      return { label: 'Online', tone: 'success' };
    case 'probing':
      return { label: 'Probing', tone: 'warning' };
    case 'degraded':
      return { label: 'Degraded', tone: 'warning' };
    case 'rate_limited':
      return { label: 'Rate limited', tone: 'warning' };
    case 'unreachable':
      return { label: 'Unreachable', tone: 'error' };
    case 'offline':
      return { label: 'Offline', tone: 'neutral' };
  }
}

function originClassLabel(originClass: string | undefined): string {
  switch (originClass) {
    case 'academic':
      return 'Academic host';
    case 'cloud_storage':
      return 'Cloud storage';
    case 'cdn':
      return 'CDN';
    case 'generic':
      return 'Remote host';
    default:
      return 'Remote host';
  }
}

function protocolLabel(protocol: string | null | undefined): string {
  if (!protocol) return '—';
  const normalized = protocol.toLowerCase();
  if (normalized === 'h2' || normalized === 'http/2') return 'HTTP/2';
  if (normalized === 'h1' || normalized === 'http/1.1') return 'HTTP/1.1';
  if (normalized === 'h3' || normalized === 'http/3') return 'HTTP/3';
  return protocol.toUpperCase();
}

function coverageLabel(coverage: TrackCoverageKind | undefined): string {
  switch (coverage) {
    case 'exact':
      return 'Exact viewport tiles';
    case 'coarse-fallback':
      return 'Cached coarse preview';
    case 'partial':
      return 'Partial cached tiles';
    case 'empty':
      return 'No cached tiles in view';
    default:
      return 'Unknown';
  }
}

function hasCachedDisplayableCoverage(coverage: TrackCoverageKind | undefined): boolean {
  return coverage === 'exact' || coverage === 'coarse-fallback' || coverage === 'partial';
}

function remainingSeconds(nextProbeAtMs: number | undefined, nowMs: number): number | null {
  if (nextProbeAtMs === undefined) return null;
  const remainingMs = nextProbeAtMs - nowMs;
  if (remainingMs <= 0) return null;
  return Math.max(1, Math.ceil(remainingMs / 1_000));
}

function useOriginRetryCountdownSeconds(nextProbeAtMs: number | undefined): number | null {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const active = nextProbeAtMs !== undefined && nextProbeAtMs > nowMs;

  useEffect(() => {
    setNowMs(Date.now());
    if (nextProbeAtMs === undefined) return;
    if (nextProbeAtMs <= Date.now()) return;
    const interval = globalThis.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= nextProbeAtMs) {
        globalThis.clearInterval(interval);
      }
    }, 1_000);
    return () => globalThis.clearInterval(interval);
  }, [nextProbeAtMs]);

  return active ? remainingSeconds(nextProbeAtMs, nowMs) : null;
}

function diagnosticSummaryText(
  phase: OriginPhase,
  failureClass?: OriginFailureClass | null
): string | null {
  if (failureClass === 'source_mutated') {
    return 'The remote track file changed since it was added. Reload to fetch the updated file.';
  }
  if (phase === 'rate_limited' || failureClass === 'rate_limited') {
    return 'This host is rate limiting requests. Automatic retry will run when the cooldown ends.';
  }
  if (phase === 'offline' || failureClass === 'network_offline') {
    return 'Your device appears offline. Cached track data stays visible until the connection returns.';
  }
  if (failureClass === 'auth_required') {
    return 'This host rejected the current credentials or access grant.';
  }
  if (phase === 'unreachable') {
    return 'This host is temporarily unreachable. Automatic recovery is scheduled, or reset now.';
  }
  if (phase === 'probing') {
    return 'Checking whether this host is accepting connections again.';
  }
  if (phase === 'degraded') {
    return 'This host is responding slowly or intermittently. Retrying with reduced concurrency.';
  }
  return null;
}

function formatGutterStatusCopy(input: {
  readonly mode: TrackOriginGutterMode;
  readonly originHealth?: TrackOriginHealthProjection;
  readonly coverage?: TrackCoverageKind;
  readonly countdownSec: number | null;
}): { readonly primary: string; readonly host: string | null } {
  const { mode, originHealth, coverage, countdownSec } = input;
  if (mode === 'offline') {
    return {
      primary: hasCachedDisplayableCoverage(coverage) ? 'Offline — showing cached data' : 'Offline',
      host: null,
    };
  }
  if (mode === 'source-changed') {
    return { primary: 'Source changed', host: null };
  }
  if (!originHealth) {
    return { primary: 'Reconnecting…', host: null };
  }
  const host = formatOriginHost(originHealth.origin);
  if (originHealth.phase === 'probing') {
    return { primary: 'Reconnecting…', host };
  }
  if (originHealth.phase === 'rate_limited') {
    return {
      primary: countdownSec !== null ? `Rate limited (${countdownSec}s)` : 'Rate limited…',
      host,
    };
  }
  return {
    primary: countdownSec !== null ? `Reconnecting (${countdownSec}s)` : 'Reconnecting…',
    host,
  };
}

export function TrackOriginDiagnosticsTrigger({
  originHealth,
  coverage,
  trackLabel,
  onResetOrigin,
  onRetryAll,
  label = 'Details',
}: {
  readonly originHealth: TrackOriginHealthProjection;
  readonly coverage?: TrackCoverageKind;
  readonly trackLabel: string;
  readonly onResetOrigin?: (origin: string) => void;
  readonly onRetryAll?: () => void;
  readonly label?: string;
}) {
  const dialogId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [liveSnapshot, setLiveSnapshot] = useState<RemoteOriginHealthSnapshot | null>(null);
  const [replicaStats, setReplicaStats] = useState<RemoteReplicaStats | null>(null);
  const [fetchNonce, setFetchNonce] = useState(0);
  const countdownSec = useOriginRetryCountdownSeconds(
    open ? originHealth.nextProbeAtMs : undefined
  );
  const focusHeading = useCallback((node: HTMLDivElement | null) => {
    safeFocus(node, { preventScroll: true });
  }, []);

  const origin = originHealth.origin;
  const host = formatOriginHost(origin);
  const loopback = isLocalLoopbackOrigin(origin);

  useEffect(() => {
    if (!open || loopback) return;
    let cancelled = false;
    const ac = new AbortController();
    setLoading(true);
    void fetchRemoteOriginDiagnostics(origin, { signal: ac.signal })
      .then((snapshot) => {
        if (cancelled) return;
        const matched =
          snapshot.origins.find((candidate) => candidate.origin === origin) ??
          snapshot.origins[0] ??
          null;
        setLiveSnapshot(matched);
        setReplicaStats(snapshot.replicas);
      })
      .catch(() => {
        if (cancelled) return;
        setLiveSnapshot(null);
        setReplicaStats(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [fetchNonce, loopback, open, origin]);

  const effectivePhase =
    originHealth.phase !== 'online' && (!liveSnapshot || liveSnapshot.phase === 'online')
      ? originHealth.phase
      : (liveSnapshot?.phase ?? originHealth.phase);
  const badge = phaseDisplay(effectivePhase);
  const retryText =
    countdownSec !== null
      ? `In ${countdownSec}s`
      : liveSnapshot?.retryAfterMs && liveSnapshot.retryAfterMs > 0
        ? `In ${Math.max(1, Math.ceil(liveSnapshot.retryAfterMs / 1_000))}s`
        : effectivePhase === 'probing'
          ? 'Probing now'
          : 'None';
  const summaryText = diagnosticSummaryText(
    effectivePhase,
    originHealth.failureClass ?? liveSnapshot?.lastFailureClass
  );

  const handleReset = () => {
    setResetting(true);
    if (onResetOrigin) {
      onResetOrigin(origin);
    } else {
      onRetryAll?.();
    }
    setFetchNonce((value) => value + 1);
    setResetting(false);
  };

  return (
    <>
      <Button
        ref={triggerRef}
        variant="link"
        aria-label={`Host diagnostics for ${trackLabel}`}
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        {label}
      </Button>
      <PortalMenu
        id={dialogId}
        open={open}
        anchorRef={triggerRef}
        onRequestClose={() => setOpen(false)}
        role="dialog"
        horizontalAlign="start"
        aria-label={`Host diagnostics for ${host}`}
        layout={{ width: 'max-content' }}
      >
        <div
          ref={focusHeading}
          tabIndex={-1}
          data-testid="track-origin-diagnostics-popover"
          className="flex w-[19.5rem] max-w-[85vw] flex-col gap-2.5 p-1 text-xs text-fg focus:outline-none"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate font-semibold text-fg" title={origin}>
                {host}
              </div>
              <div className="text-xs text-fg-muted">
                {loopback ? 'Local tunnel endpoint' : originClassLabel(liveSnapshot?.originClass)}
              </div>
            </div>
            <span className={`${navigationStatusClass(badge.tone)} font-medium`}>
              {badge.label}
            </span>
          </div>

          <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 border-y border-border/60 py-2 text-xs tabular-nums">
            <dt className="text-fg-muted">Track data</dt>
            <dd className="truncate text-fg">{coverageLabel(coverage)}</dd>
            <dt className="text-fg-muted">Next retry</dt>
            <dd className="truncate text-fg">{retryText}</dd>
            {!loopback ? (
              <>
                <dt className="text-fg-muted">Protocol</dt>
                <dd className="truncate text-fg">
                  {loading && !liveSnapshot ? 'Checking…' : protocolLabel(liveSnapshot?.protocol)}
                </dd>
                <dt className="text-fg-muted">Latency (RTT)</dt>
                <dd className="truncate text-fg">
                  {liveSnapshot?.ewmaRttMs != null
                    ? `${Math.round(liveSnapshot.ewmaRttMs)} ms`
                    : '—'}
                </dd>
                <dt className="text-fg-muted">Concurrency</dt>
                <dd className="truncate text-fg">
                  {liveSnapshot
                    ? `${liveSnapshot.activeRequests} / ${liveSnapshot.concurrencyLimit}${
                        liveSnapshot.queuedRequests > 0
                          ? ` (${liveSnapshot.queuedRequests} queued)`
                          : ''
                      }`
                    : '—'}
                </dd>
                <dt className="text-fg-muted">Circuit trips</dt>
                <dd className="truncate text-fg">
                  {liveSnapshot ? `${liveSnapshot.circuitOpenCount}` : '—'}
                </dd>
                {replicaStats &&
                (replicaStats.failovers > 0 ||
                  replicaStats.verifiedMirrors > 0 ||
                  host.includes('ucsc.edu')) ? (
                  <>
                    <dt className="text-fg-muted">Mirrors</dt>
                    <dd className="truncate text-fg">
                      {`${replicaStats.failovers} failovers · ${replicaStats.verifiedMirrors} verified`}
                    </dd>
                  </>
                ) : null}
              </>
            ) : null}
          </dl>

          {summaryText ? (
            <p className={`${UI_PROSE_WRAP_CLASS} text-xs leading-snug text-fg-muted`}>
              {summaryText}
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            {!loopback ? (
              <Button
                variant="compact-secondary"
                disabled={loading}
                aria-label={`Refresh host diagnostics for ${host}`}
                onClick={() => setFetchNonce((value) => value + 1)}
              >
                <span className="inline-flex items-center gap-1">
                  <RefreshIcon className="h-3 w-3" />
                  Refresh
                </span>
              </Button>
            ) : (
              <span />
            )}
            {onResetOrigin || onRetryAll ? (
              <Button
                variant="primary"
                disabled={resetting}
                aria-label={`Reset host and retry ${host}`}
                onClick={handleReset}
              >
                Reset host &amp; retry
              </Button>
            ) : null}
          </div>
        </div>
      </PortalMenu>
    </>
  );
}

export function TrackOriginStatusRow({
  trackId,
  trackLabel,
  mode,
  originHealth,
  coverage,
  onResetOrigin,
  onRetryAll,
}: {
  readonly trackId: string;
  readonly trackLabel: string;
  readonly mode: TrackOriginGutterMode;
  readonly originHealth?: TrackOriginHealthProjection;
  readonly coverage?: TrackCoverageKind;
  readonly onResetOrigin?: (origin: string) => void;
  readonly onRetryAll?: () => void;
}) {
  const countdownSec = useOriginRetryCountdownSeconds(
    mode === 'recovering' ? originHealth?.nextProbeAtMs : undefined
  );
  const statusCopy = formatGutterStatusCopy({ mode, originHealth, coverage, countdownSec });
  const testId =
    mode === 'offline'
      ? `ucsc-track-stream-offline-${trackId}`
      : mode === 'source-changed'
        ? `ucsc-track-stream-source-changed-${trackId}`
        : `ucsc-track-stream-recovering-${trackId}`;
  const rowClassName =
    mode === 'source-changed'
      ? 'flex min-w-0 flex-col text-xs leading-tight text-danger'
      : mode === 'offline' && !hasCachedDisplayableCoverage(coverage)
        ? 'flex min-w-0 flex-col text-xs leading-tight text-danger'
        : mode === 'offline'
          ? 'flex min-w-0 flex-col text-xs leading-tight text-fg-muted'
          : 'flex min-w-0 flex-col text-xs leading-tight text-amber-700';

  const handleReload = () => {
    if (originHealth && onResetOrigin) {
      onResetOrigin(originHealth.origin);
      return;
    }
    onRetryAll?.();
  };

  return (
    <div
      role={mode === 'source-changed' ? 'alert' : 'status'}
      data-testid={testId}
      className={rowClassName}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className="min-w-0 flex-1 truncate tabular-nums"
          title={statusCopy.host ? `${statusCopy.primary} — ${statusCopy.host}` : statusCopy.primary}
        >
          {statusCopy.primary}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {mode === 'source-changed' && (onResetOrigin || onRetryAll) ? (
            <Button
              variant="link"
              aria-label={`Reload ${trackLabel}`}
              onClick={handleReload}
            >
              Reload
            </Button>
          ) : null}
          {originHealth ? (
            <TrackOriginDiagnosticsTrigger
              originHealth={originHealth}
              coverage={coverage}
              trackLabel={trackLabel}
              onResetOrigin={onResetOrigin}
              onRetryAll={onRetryAll}
            />
          ) : null}
        </span>
      </div>
      {statusCopy.host ? (
        <span className="min-w-0 truncate text-fg-muted" title={statusCopy.host}>
          {statusCopy.host}
        </span>
      ) : null}
    </div>
  );
}

"""Per-origin transport control plane for external HTTP origins.

Normalizes URLs to canonical origins, classifies origins into policy tiers,
enforces per-origin AIMD concurrency, token-bucket pacing, fair cross-track
priority queueing (DRR), circuit breaking with single-flight half-open probes,
and OS/network lifecycle hooks.
"""

from __future__ import annotations

import asyncio
import errno
import ipaddress
import math
import random
import socket
import ssl
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import timezone
from email.utils import parsedate_to_datetime
from enum import IntEnum
from typing import Literal
from urllib.parse import urlsplit

import httpcore
import httpx
import idna

OriginClass = Literal["academic", "cloud_storage", "cdn", "generic"]
OriginFailureClass = Literal[
    "stale_socket",
    "transient_network",
    "rate_limited",
    "network_offline",
    "auth_required",
    "permanent_protocol",
    "source_mutated",
    "cancelled",
]
OriginPhase = Literal[
    "online",
    "degraded",
    "rate_limited",
    "unreachable",
    "offline",
    "probing",
]


class RequestPriority(IntEnum):
    """Scheduling priority for requests competing on an origin."""

    PROBE = 0
    CORE = 1
    HALO = 2
    PREFETCH = 3


@dataclass(frozen=True)
class WatchdogBudgets:
    """Per-request timeout budgets associated with an origin lease."""

    connect_s: float = 3.5
    ttfb_s: float = 6.0
    idle_read_s: float = 5.0
    total_s: float = 20.0


@dataclass(frozen=True)
class OriginPolicy:
    """Concurrency, pacing, failure threshold, and cooldown settings for an origin class."""

    initial_concurrency: int
    min_concurrency: int
    max_concurrency: int
    pace_per_s: float
    pace_burst: float
    failure_threshold: int
    connect_failure_threshold: int
    base_cooldown_s: float
    max_cooldown_s: float
    watchdogs: WatchdogBudgets = field(default_factory=WatchdogBudgets)


DEFAULT_ORIGIN_POLICIES: dict[OriginClass, OriginPolicy] = {
    "academic": OriginPolicy(
        initial_concurrency=2,
        min_concurrency=1,
        max_concurrency=4,
        pace_per_s=6.0,
        pace_burst=4.0,
        failure_threshold=3,
        connect_failure_threshold=2,
        base_cooldown_s=10.0,
        max_cooldown_s=300.0,
    ),
    "cloud_storage": OriginPolicy(
        initial_concurrency=8,
        min_concurrency=1,
        max_concurrency=16,
        pace_per_s=60.0,
        pace_burst=16.0,
        failure_threshold=4,
        connect_failure_threshold=2,
        base_cooldown_s=5.0,
        max_cooldown_s=120.0,
    ),
    "cdn": OriginPolicy(
        initial_concurrency=10,
        min_concurrency=1,
        max_concurrency=16,
        pace_per_s=80.0,
        pace_burst=20.0,
        failure_threshold=4,
        connect_failure_threshold=2,
        base_cooldown_s=5.0,
        max_cooldown_s=120.0,
    ),
    "generic": OriginPolicy(
        initial_concurrency=4,
        min_concurrency=1,
        max_concurrency=8,
        pace_per_s=20.0,
        pace_burst=8.0,
        failure_threshold=3,
        connect_failure_threshold=2,
        base_cooldown_s=10.0,
        max_cooldown_s=300.0,
    ),
}

_ACADEMIC_DOMAINS: tuple[str, ...] = (
    "ucsc.edu",
    "ebi.ac.uk",
    "ncbi.nlm.nih.gov",
    "nih.gov",
    "ensembl.org",
    "edu",
)
_CLOUD_STORAGE_DOMAINS: tuple[str, ...] = (
    "amazonaws.com",
    "storage.googleapis.com",
    "blob.core.windows.net",
)
_CDN_DOMAINS: tuple[str, ...] = (
    "cloudfront.net",
    "r2.dev",
    "fastly.net",
    "cloudflare.com",
    "akamaized.net",
    "tracks-cache.dnaforge.com",
)
_OFFLINE_ERRNOS: frozenset[int] = frozenset(
    {errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN}
)
_TLS_CERT_ERROR_MARKERS: tuple[str, ...] = (
    "certificate_verify_failed",
    "certificate verify failed",
    "self-signed certificate",
    "self signed certificate",
    "unable to get local issuer certificate",
    "hostname mismatch",
    "sslcertverificationerror",
)
_NON_BREAKER_FAILURES: frozenset[OriginFailureClass] = frozenset(
    {"cancelled", "auth_required", "permanent_protocol", "source_mutated"}
)
_OPEN_PHASES: frozenset[OriginPhase] = frozenset(
    {"unreachable", "rate_limited", "offline"}
)
_PRIORITY_ORDER: tuple[RequestPriority, ...] = (
    RequestPriority.PROBE,
    RequestPriority.CORE,
    RequestPriority.HALO,
    RequestPriority.PREFETCH,
)
_ROLLING_FAILURE_WINDOW_S = 10.0
_EWMA_ALPHA = 0.25
_RTT_SPIKE_MULTIPLIER = 2.5
_AIMD_SUCCESS_STREAK = 4
_MIN_PACE_RATE_PER_S = 0.5
_RETRY_AFTER_MAX_S = 300.0
_PROBING_RETRY_AFTER_S = 1.0


def _normalize_hostname(raw_host: str) -> tuple[str, bool]:
    try:
        ip = ipaddress.ip_address(raw_host)
    except ValueError:
        try:
            ascii_host = idna.encode(raw_host.lower()).decode("ascii")
        except UnicodeError as exc:
            raise ValueError(f"Invalid hostname: {raw_host!r}") from exc
        return ascii_host, False
    if isinstance(ip, ipaddress.IPv6Address):
        return ip.compressed.lower(), True
    return str(ip), False


def canonical_origin(url_or_origin: str) -> str:
    """Normalize a URL or origin to ``scheme://host:port`` with ASCII IDNA host."""

    raw = url_or_origin.strip()
    parsed = urlsplit(raw)
    scheme = parsed.scheme.lower()
    if not scheme or not parsed.hostname:
        raise ValueError(f"Invalid origin or URL: {url_or_origin!r}")
    port = parsed.port
    if port is None:
        if scheme == "https":
            port = 443
        elif scheme == "http":
            port = 80
        else:
            raise ValueError(f"Unsupported scheme without explicit port: {scheme!r}")
    host, is_ipv6 = _normalize_hostname(parsed.hostname)
    formatted_host = f"[{host}]" if is_ipv6 else host
    return f"{scheme}://{formatted_host}:{port}"


def _host_matches_domain(host: str, domain: str) -> bool:
    return host == domain or host.endswith(f".{domain}")


def classify_origin(origin: str) -> OriginClass:
    """Classify an origin or URL into an origin policy tier."""

    raw = origin.strip()
    if "://" in raw:
        normalized = canonical_origin(raw)
        hostname = urlsplit(normalized).hostname or ""
    else:
        parsed = urlsplit(f"https://{raw}")
        if not parsed.hostname:
            return "generic"
        hostname, _ = _normalize_hostname(parsed.hostname)
    host = hostname.rstrip(".")
    if any(_host_matches_domain(host, domain) for domain in _ACADEMIC_DOMAINS):
        return "academic"
    if any(_host_matches_domain(host, domain) for domain in _CLOUD_STORAGE_DOMAINS):
        return "cloud_storage"
    if any(_host_matches_domain(host, domain) for domain in _CDN_DOMAINS):
        return "cdn"
    return "generic"


def parse_retry_after(
    header_value: str | None,
    *,
    now_wall: float | None = None,
) -> float | None:
    """Parse an HTTP Retry-After header (delta-seconds or HTTP-date), clamped to [0, 300]."""

    if header_value is None:
        return None
    raw = header_value.strip()
    if not raw:
        return None
    try:
        delta = float(raw)
    except ValueError:
        delta = math.nan
    if math.isfinite(delta):
        return min(_RETRY_AFTER_MAX_S, max(0.0, delta))
    try:
        target = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        return None
    if target is None:
        return None
    if target.tzinfo is None:
        target = target.replace(tzinfo=timezone.utc)
    now = time.time() if now_wall is None else now_wall
    seconds = target.timestamp() - now
    if not math.isfinite(seconds):
        return None
    return min(_RETRY_AFTER_MAX_S, max(0.0, seconds))


def classify_http_status(
    status_code: int,
    *,
    retry_after: str | None = None,
    now_wall: float | None = None,
) -> tuple[OriginFailureClass, float | None]:
    """Map an HTTP status code and optional Retry-After header to a failure class."""

    parsed_retry = parse_retry_after(retry_after, now_wall=now_wall)
    if status_code == 429:
        return ("rate_limited", parsed_retry)
    if status_code == 503 and parsed_retry is not None:
        return ("rate_limited", parsed_retry)
    if status_code in (401, 403):
        return ("auth_required", None)
    if status_code in (408, 425) or status_code >= 500:
        return ("transient_network", parsed_retry)
    return ("permanent_protocol", None)


def _iter_exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        next_exc = current.__cause__
        if next_exc is None and not current.__suppress_context__:
            next_exc = current.__context__
        current = next_exc
    return chain


def _is_tls_cert_error(exc: BaseException) -> bool:
    if isinstance(exc, ssl.SSLCertVerificationError):
        return True
    message = str(exc).lower()
    return any(marker in message for marker in _TLS_CERT_ERROR_MARKERS)


def classify_transport_exception(
    exc: BaseException,
    *,
    bytes_received: bool = False,
) -> OriginFailureClass:
    """Classify a transport exception into a typed origin failure class."""

    if isinstance(exc, asyncio.CancelledError):
        return "cancelled"
    chain = _iter_exception_chain(exc)
    for item in chain:
        if _is_tls_cert_error(item):
            return "permanent_protocol"
    for item in chain:
        if isinstance(item, socket.gaierror):
            if item.errno == socket.EAI_AGAIN:
                return "transient_network"
            return "permanent_protocol"
    for item in chain:
        if isinstance(item, OSError) and item.errno in _OFFLINE_ERRNOS:
            return "network_offline"
    for item in chain:
        if isinstance(
            item,
            (
                httpx.TimeoutException,
                httpcore.TimeoutException,
                TimeoutError,
                httpx.ConnectError,
                httpcore.ConnectError,
            ),
        ):
            return "transient_network"
    for item in chain:
        if isinstance(item, asyncio.CancelledError):
            return "cancelled"
    for item in chain:
        if isinstance(
            item,
            (
                httpx.RemoteProtocolError,
                httpx.ReadError,
                httpx.WriteError,
                httpcore.RemoteProtocolError,
                httpcore.ReadError,
                httpcore.WriteError,
                ConnectionResetError,
                BrokenPipeError,
            ),
        ):
            return "stale_socket" if not bytes_received else "transient_network"
    for item in chain:
        if isinstance(
            item,
            (
                httpx.TransportError,
                httpcore.NetworkError,
                httpcore.ProtocolError,
                httpcore.ProxyError,
                OSError,
            ),
        ):
            return "transient_network"
    return "transient_network"


class OriginUnavailableError(Exception):
    """Raised immediately when an origin circuit is open, probing, or offline."""

    def __init__(
        self,
        origin: str,
        phase: OriginPhase,
        failure_class: OriginFailureClass,
        retry_after_s: float | None = None,
        message: str = "",
        status_code: int = 503,
    ) -> None:
        resolved_message = message or f"Origin {origin} is {phase} ({failure_class})"
        super().__init__(resolved_message)
        self.origin = origin
        self.phase = phase
        self.failure_class = failure_class
        self.retry_after_s = retry_after_s
        self.message = resolved_message
        self.status_code = status_code


@dataclass(frozen=True)
class OriginHealthSnapshot:
    """Point-in-time health and scheduling metrics for one canonical origin."""

    origin: str
    origin_class: OriginClass
    phase: OriginPhase
    protocol: str | None
    concurrency_limit: int
    active_requests: int
    queued_requests: int
    consecutive_failures: int
    retry_after_s: float | None
    last_failure_class: OriginFailureClass | None
    last_failure_message: str | None
    ewma_rtt_ms: float | None
    total_requests: int
    total_failures: int
    stale_socket_retries: int
    circuit_open_count: int

    def to_dict(self) -> dict[str, object]:
        """Return a JSON-serializable dictionary representation of this snapshot."""

        return {
            "origin": self.origin,
            "origin_class": self.origin_class,
            "phase": self.phase,
            "protocol": self.protocol,
            "concurrency_limit": self.concurrency_limit,
            "active_requests": self.active_requests,
            "queued_requests": self.queued_requests,
            "consecutive_failures": self.consecutive_failures,
            "retry_after_s": self.retry_after_s,
            "last_failure_class": self.last_failure_class,
            "last_failure_message": self.last_failure_message,
            "ewma_rtt_ms": self.ewma_rtt_ms,
            "total_requests": self.total_requests,
            "total_failures": self.total_failures,
            "stale_socket_retries": self.stale_socket_retries,
            "circuit_open_count": self.circuit_open_count,
        }


@dataclass
class OriginLease:
    """Admission lease granting one active request slot on an origin."""

    origin: str
    generation: int
    is_probe: bool
    acquired_at: float
    watchdogs: WatchdogBudgets
    released: bool = False


@dataclass
class _Waiter:
    priority: RequestPriority
    track_key: str
    future: asyncio.Future[OriginLease]
    in_queue: bool = True


@dataclass
class _PriorityBucket:
    track_queues: dict[str, deque[_Waiter]] = field(default_factory=dict)
    active_tracks: deque[str] = field(default_factory=deque)
    deficits: dict[str, int] = field(default_factory=dict)


@dataclass
class _OriginState:
    origin: str
    origin_class: OriginClass
    policy: OriginPolicy
    pace_last_refill: float
    phase: OriginPhase = "online"
    protocol: str | None = None
    generation: int = 0
    concurrency_limit: int = 1
    active_requests: int = 0
    queued_requests: int = 0
    consecutive_failures: int = 0
    consecutive_connect_failures: int = 0
    recent_failure_times: deque[float] = field(default_factory=deque)
    open_streak: int = 0
    next_probe_monotonic: float | None = None
    probe_in_flight: bool = False
    prior_open_phase: OriginPhase | None = None
    prior_open_failure_class: OriginFailureClass | None = None
    prior_next_probe_monotonic: float | None = None
    last_failure_class: OriginFailureClass | None = None
    last_failure_message: str | None = None
    ewma_rtt_ms: float | None = None
    min_rtt_ms: float | None = None
    success_streak: int = 0
    total_requests: int = 0
    total_failures: int = 0
    stale_socket_retries: int = 0
    circuit_open_count: int = 0
    pace_rate_per_s: float = 1.0
    pace_burst: float = 1.0
    pace_tokens: float = 1.0
    queues: dict[RequestPriority, _PriorityBucket] = field(
        default_factory=lambda: {priority: _PriorityBucket() for priority in _PRIORITY_ORDER}
    )
    pace_waiters: set[asyncio.Future[None]] = field(default_factory=set)

    def __post_init__(self) -> None:
        self.concurrency_limit = self.policy.initial_concurrency
        self.pace_rate_per_s = self.policy.pace_per_s
        self.pace_burst = self.policy.pace_burst
        self.pace_tokens = self.policy.pace_burst


def _default_jitter(delay: float) -> float:
    return delay * random.uniform(0.85, 1.15)


def _resolve_future_if_pending(future: asyncio.Future[None]) -> None:
    if not future.done():
        future.set_result(None)


class OriginControlPlane:
    """Coordinate admission, fairness, AIMD pacing, circuit breaking, and lifecycle resets."""

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        jitter: Callable[[float], float] | None = None,
        on_flush_origin: Callable[[str], Awaitable[None]] | None = None,
        on_flush_all: Callable[[], Awaitable[None]] | None = None,
        policies: dict[OriginClass, OriginPolicy] | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._clock = clock
        self._jitter = jitter if jitter is not None else _default_jitter
        self._on_flush_origin = on_flush_origin
        self._on_flush_all = on_flush_all
        self._policies: dict[OriginClass, OriginPolicy] = dict(DEFAULT_ORIGIN_POLICIES)
        if policies is not None:
            self._policies.update(policies)
        self._sleep = sleep
        self._origins: dict[str, _OriginState] = {}
        self._offline = False
        self._suspended = False

    def policy_for(self, origin_or_url: str) -> OriginPolicy:
        """Return the configured policy for the given origin or URL."""

        origin = canonical_origin(origin_or_url)
        return self._policies[classify_origin(origin)]

    def _get_or_create_state(self, origin: str) -> _OriginState:
        state = self._origins.get(origin)
        if state is None:
            origin_class = classify_origin(origin)
            policy = self._policies[origin_class]
            state = _OriginState(
                origin=origin,
                origin_class=origin_class,
                policy=policy,
                pace_last_refill=self._clock(),
            )
            if self._offline:
                state.phase = "offline"
                state.last_failure_class = "network_offline"
            self._origins[origin] = state
        return state

    def _retry_after_for_state(self, state: _OriginState, now: float) -> float | None:
        if state.phase == "probing":
            return _PROBING_RETRY_AFTER_S
        if state.phase in _OPEN_PHASES and state.next_probe_monotonic is not None:
            return max(0.0, state.next_probe_monotonic - now)
        return None

    def _unavailable_error(self, state: _OriginState) -> OriginUnavailableError:
        now = self._clock()
        if self._offline:
            return OriginUnavailableError(
                origin=state.origin,
                phase="offline",
                failure_class="network_offline",
                retry_after_s=None,
                message=f"Network is offline; origin {state.origin} is unavailable",
            )
        if state.phase == "probing":
            return OriginUnavailableError(
                origin=state.origin,
                phase="probing",
                failure_class=state.last_failure_class or "transient_network",
                retry_after_s=_PROBING_RETRY_AFTER_S,
                message=f"Origin {state.origin} recovery probe is in flight",
            )
        retry_after_s = self._retry_after_for_state(state, now)
        if state.phase == "offline":
            failure_class: OriginFailureClass = "network_offline"
        elif state.phase == "rate_limited":
            failure_class = "rate_limited"
        else:
            failure_class = state.last_failure_class or "transient_network"
        return OriginUnavailableError(
            origin=state.origin,
            phase=state.phase,
            failure_class=failure_class,
            retry_after_s=retry_after_s,
            message=state.last_failure_message
            or f"Origin {state.origin} is {state.phase} ({failure_class})",
        )

    def _take_pace_wait(self, state: _OriginState) -> float:
        now = self._clock()
        elapsed = max(0.0, now - state.pace_last_refill)
        state.pace_tokens = min(
            state.pace_burst,
            state.pace_tokens + elapsed * state.pace_rate_per_s,
        )
        state.pace_last_refill = now
        if state.pace_tokens >= 1.0:
            state.pace_tokens -= 1.0
            return 0.0
        wait_s = (1.0 - state.pace_tokens) / state.pace_rate_per_s
        state.pace_tokens -= 1.0
        return wait_s

    def _enqueue_waiter(self, state: _OriginState, waiter: _Waiter) -> None:
        bucket = state.queues[waiter.priority]
        track_queue = bucket.track_queues.get(waiter.track_key)
        if track_queue is None:
            track_queue = deque()
            bucket.track_queues[waiter.track_key] = track_queue
            bucket.active_tracks.append(waiter.track_key)
            bucket.deficits[waiter.track_key] = 0
        track_queue.append(waiter)
        state.queued_requests += 1

    def _remove_waiter(self, state: _OriginState, waiter: _Waiter) -> None:
        if not waiter.in_queue:
            return
        waiter.in_queue = False
        state.queued_requests = max(0, state.queued_requests - 1)
        bucket = state.queues[waiter.priority]
        track_queue = bucket.track_queues.get(waiter.track_key)
        if track_queue is None:
            return
        try:
            track_queue.remove(waiter)
        except ValueError:
            pass
        if not track_queue:
            del bucket.track_queues[waiter.track_key]
            bucket.deficits.pop(waiter.track_key, None)
            try:
                bucket.active_tracks.remove(waiter.track_key)
            except ValueError:
                pass

    def _pop_next_waiter(self, state: _OriginState) -> _Waiter | None:
        for priority in _PRIORITY_ORDER:
            bucket = state.queues[priority]
            while bucket.active_tracks:
                track_key = bucket.active_tracks.popleft()
                track_queue = bucket.track_queues.get(track_key)
                if not track_queue:
                    bucket.track_queues.pop(track_key, None)
                    bucket.deficits.pop(track_key, None)
                    continue
                selected: _Waiter | None = None
                while track_queue:
                    candidate = track_queue.popleft()
                    if candidate.in_queue:
                        candidate.in_queue = False
                        state.queued_requests = max(0, state.queued_requests - 1)
                    if not candidate.future.done():
                        selected = candidate
                        break
                while track_queue and track_queue[0].future.done():
                    stale = track_queue.popleft()
                    if stale.in_queue:
                        stale.in_queue = False
                        state.queued_requests = max(0, state.queued_requests - 1)
                if track_queue:
                    bucket.active_tracks.append(track_key)
                else:
                    bucket.track_queues.pop(track_key, None)
                    bucket.deficits.pop(track_key, None)
                if selected is not None:
                    return selected
        return None

    def _wake_waiters(self, state: _OriginState) -> None:
        if self._offline or state.phase not in ("online", "degraded"):
            return
        while state.active_requests < state.concurrency_limit:
            waiter = self._pop_next_waiter(state)
            if waiter is None:
                break
            state.active_requests += 1
            lease = OriginLease(
                origin=state.origin,
                generation=state.generation,
                is_probe=False,
                acquired_at=self._clock(),
                watchdogs=state.policy.watchdogs,
                released=False,
            )
            waiter.future.set_result(lease)

    def _fail_all_waiters(
        self,
        state: _OriginState,
        error: OriginUnavailableError,
    ) -> None:
        for priority in _PRIORITY_ORDER:
            bucket = state.queues[priority]
            for track_queue in bucket.track_queues.values():
                while track_queue:
                    waiter = track_queue.popleft()
                    waiter.in_queue = False
                    if not waiter.future.done():
                        waiter.future.set_exception(error)
            bucket.track_queues.clear()
            bucket.active_tracks.clear()
            bucket.deficits.clear()
        state.queued_requests = 0
        for pace_fut in list(state.pace_waiters):
            state.pace_waiters.discard(pace_fut)
            if not pace_fut.done():
                pace_fut.set_exception(error)

    def _release_unreturned_slot(self, state: _OriginState, lease: OriginLease) -> None:
        if lease.released:
            return
        lease.released = True
        state.active_requests = max(0, state.active_requests - 1)
        self._wake_waiters(state)

    async def _wait_for_pace(self, state: _OriginState, lease: OriginLease, wait_s: float) -> None:
        if self._sleep is asyncio.sleep:
            loop = asyncio.get_running_loop()
            pace_fut: asyncio.Future[None] = loop.create_future()
            handle = loop.call_later(wait_s, _resolve_future_if_pending, pace_fut)
            state.pace_waiters.add(pace_fut)
            try:
                await pace_fut
            except BaseException:
                handle.cancel()
                state.pace_waiters.discard(pace_fut)
                state.pace_tokens = min(state.pace_burst, state.pace_tokens + 1.0)
                self._release_unreturned_slot(state, lease)
                raise
            finally:
                handle.cancel()
                state.pace_waiters.discard(pace_fut)
        else:
            try:
                await self._sleep(wait_s)
            except BaseException:
                state.pace_tokens = min(state.pace_burst, state.pace_tokens + 1.0)
                self._release_unreturned_slot(state, lease)
                raise

    async def acquire(
        self,
        origin_or_url: str,
        *,
        priority: RequestPriority = RequestPriority.CORE,
        track_key: str = "default",
    ) -> OriginLease:
        """Acquire an admission lease for one request against the given origin."""

        origin = canonical_origin(origin_or_url)
        state = self._get_or_create_state(origin)
        if self._offline:
            raise self._unavailable_error(state)
        now = self._clock()
        if state.phase in _OPEN_PHASES:
            if (
                state.next_probe_monotonic is not None
                and now >= state.next_probe_monotonic
                and not state.probe_in_flight
            ):
                state.prior_open_phase = state.phase
                state.prior_open_failure_class = state.last_failure_class
                state.prior_next_probe_monotonic = state.next_probe_monotonic
                state.phase = "probing"
                state.probe_in_flight = True
                state.generation += 1
                state.active_requests += 1
                return OriginLease(
                    origin=origin,
                    generation=state.generation,
                    is_probe=True,
                    acquired_at=now,
                    watchdogs=state.policy.watchdogs,
                    released=False,
                )
            raise self._unavailable_error(state)
        if state.phase == "probing":
            raise self._unavailable_error(state)
        if state.active_requests < state.concurrency_limit and state.queued_requests == 0:
            state.active_requests += 1
            lease = OriginLease(
                origin=origin,
                generation=state.generation,
                is_probe=False,
                acquired_at=now,
                watchdogs=state.policy.watchdogs,
                released=False,
            )
        else:
            loop = asyncio.get_running_loop()
            waiter = _Waiter(
                priority=priority,
                track_key=track_key,
                future=loop.create_future(),
            )
            self._enqueue_waiter(state, waiter)
            try:
                lease = await waiter.future
            except asyncio.CancelledError:
                self._remove_waiter(state, waiter)
                if (
                    waiter.future.done()
                    and not waiter.future.cancelled()
                    and waiter.future.exception() is None
                ):
                    self._release_unreturned_slot(state, waiter.future.result())
                raise
        if self._offline or state.phase not in ("online", "degraded"):
            self._release_unreturned_slot(state, lease)
            raise self._unavailable_error(state)
        if lease.generation != state.generation:
            lease.generation = state.generation
        wait_s = self._take_pace_wait(state)
        if wait_s > 0.0:
            await self._wait_for_pace(state, lease, wait_s)
            if self._offline or state.phase not in ("online", "degraded"):
                self._release_unreturned_slot(state, lease)
                raise self._unavailable_error(state)
            if lease.generation != state.generation:
                lease.generation = state.generation
        return lease

    def release_success(
        self,
        lease: OriginLease,
        *,
        rtt_ms: float | None = None,
        protocol: str | None = None,
    ) -> None:
        """Record a healthy response for a lease and advance AIMD/recovery state."""

        if lease.released:
            return
        lease.released = True
        state = self._origins.get(lease.origin)
        if state is None:
            return
        state.active_requests = max(0, state.active_requests - 1)
        state.total_requests += 1
        if protocol is not None:
            state.protocol = protocol
        if rtt_ms is not None and math.isfinite(rtt_ms) and rtt_ms >= 0.0:
            if state.ewma_rtt_ms is None:
                state.ewma_rtt_ms = rtt_ms
            else:
                state.ewma_rtt_ms = (
                    _EWMA_ALPHA * rtt_ms + (1.0 - _EWMA_ALPHA) * state.ewma_rtt_ms
                )
            if state.min_rtt_ms is None or rtt_ms < state.min_rtt_ms:
                state.min_rtt_ms = rtt_ms
        if lease.generation != state.generation:
            self._wake_waiters(state)
            return
        if lease.is_probe or state.phase == "probing":
            state.phase = "online"
            state.probe_in_flight = False
            state.open_streak = 0
            state.consecutive_failures = 0
            state.consecutive_connect_failures = 0
            state.recent_failure_times.clear()
            state.next_probe_monotonic = None
            state.prior_open_phase = None
            state.prior_open_failure_class = None
            state.prior_next_probe_monotonic = None
            state.concurrency_limit = max(state.policy.min_concurrency, 1)
            state.success_streak = 0
            state.generation += 1
            self._wake_waiters(state)
            return
        state.consecutive_failures = 0
        state.consecutive_connect_failures = 0
        if state.phase == "degraded":
            state.phase = "online"
        rtt_spiked = (
            state.ewma_rtt_ms is not None
            and state.min_rtt_ms is not None
            and state.min_rtt_ms > 0.0
            and state.ewma_rtt_ms > _RTT_SPIKE_MULTIPLIER * state.min_rtt_ms
        )
        if rtt_spiked:
            state.success_streak = 0
        else:
            state.success_streak += 1
            if state.success_streak >= _AIMD_SUCCESS_STREAK:
                state.success_streak = 0
                state.concurrency_limit = min(
                    state.policy.max_concurrency,
                    state.concurrency_limit + 1,
                )
                state.pace_rate_per_s = min(
                    state.policy.pace_per_s,
                    state.pace_rate_per_s * 1.25,
                )
        self._wake_waiters(state)

    def _restore_aborted_probe(self, state: _OriginState, *, immediate: bool = False) -> None:
        state.probe_in_flight = False
        state.phase = state.prior_open_phase or "unreachable"
        if immediate:
            state.next_probe_monotonic = self._clock()
        else:
            state.next_probe_monotonic = (
                state.prior_next_probe_monotonic
                if state.prior_next_probe_monotonic is not None
                else self._clock()
            )
        state.generation += 1

    def release_failure(
        self,
        lease: OriginLease,
        failure_class: OriginFailureClass,
        *,
        message: str = "",
        retry_after_s: float | None = None,
        is_connect_failure: bool = False,
    ) -> None:
        """Record a failed attempt for a lease and update breaker/AIMD state."""

        if lease.released:
            return
        lease.released = True
        state = self._origins.get(lease.origin)
        if state is None:
            return
        state.active_requests = max(0, state.active_requests - 1)
        state.total_requests += 1
        if failure_class == "stale_socket":
            state.stale_socket_retries += 1
            if (
                lease.is_probe
                and lease.generation == state.generation
                and state.phase == "probing"
            ):
                self._restore_aborted_probe(state, immediate=True)
            self._wake_waiters(state)
            return
        if failure_class in _NON_BREAKER_FAILURES:
            if (
                lease.is_probe
                and lease.generation == state.generation
                and state.phase == "probing"
            ):
                self._restore_aborted_probe(state)
            self._wake_waiters(state)
            return
        if self._suspended:
            if (
                lease.is_probe
                and lease.generation == state.generation
                and state.phase == "probing"
            ):
                self._restore_aborted_probe(state)
            self._wake_waiters(state)
            return
        if lease.generation != state.generation:
            self._wake_waiters(state)
            return
        now = self._clock()
        if failure_class == "network_offline":
            state.total_failures += 1
            state.consecutive_failures += 1
            state.last_failure_class = "network_offline"
            state.last_failure_message = message or "Network is offline"
            state.phase = "offline"
            state.probe_in_flight = False
            state.next_probe_monotonic = None
            state.circuit_open_count += 1
            state.generation += 1
            self._fail_all_waiters(
                state,
                OriginUnavailableError(
                    origin=state.origin,
                    phase="offline",
                    failure_class="network_offline",
                    retry_after_s=None,
                    message=state.last_failure_message,
                ),
            )
            return
        if failure_class == "rate_limited":
            state.total_failures += 1
            state.consecutive_failures += 1
            state.last_failure_class = "rate_limited"
            state.last_failure_message = message or "Origin rate limited"
            state.concurrency_limit = max(
                state.policy.min_concurrency,
                state.concurrency_limit // 2,
            )
            state.success_streak = 0
            state.pace_rate_per_s = max(_MIN_PACE_RATE_PER_S, state.pace_rate_per_s / 2.0)
            cooldown = min(
                state.policy.max_cooldown_s,
                max(retry_after_s or 0.0, state.policy.base_cooldown_s),
            )
            state.phase = "rate_limited"
            state.probe_in_flight = False
            state.next_probe_monotonic = now + cooldown
            state.open_streak += 1
            state.circuit_open_count += 1
            state.generation += 1
            self._fail_all_waiters(
                state,
                OriginUnavailableError(
                    origin=state.origin,
                    phase="rate_limited",
                    failure_class="rate_limited",
                    retry_after_s=cooldown,
                    message=state.last_failure_message,
                ),
            )
            return
        state.total_failures += 1
        state.consecutive_failures += 1
        state.last_failure_class = "transient_network"
        state.last_failure_message = message or "Transient network failure"
        if is_connect_failure:
            state.consecutive_connect_failures += 1
        else:
            state.consecutive_connect_failures = 0
        while (
            state.recent_failure_times
            and now - state.recent_failure_times[0] > _ROLLING_FAILURE_WINDOW_S
        ):
            state.recent_failure_times.popleft()
        state.recent_failure_times.append(now)
        state.concurrency_limit = max(
            state.policy.min_concurrency,
            state.concurrency_limit // 2,
        )
        state.success_streak = 0
        should_open = (
            lease.is_probe
            or (
                is_connect_failure
                and state.consecutive_connect_failures
                >= state.policy.connect_failure_threshold
            )
            or len(state.recent_failure_times) >= state.policy.failure_threshold
        )
        if should_open:
            raw_cooldown = min(
                state.policy.max_cooldown_s,
                state.policy.base_cooldown_s * (2**state.open_streak),
            )
            cooldown = min(
                state.policy.max_cooldown_s,
                max(0.0, self._jitter(raw_cooldown)),
            )
            state.open_streak += 1
            state.phase = "unreachable"
            state.probe_in_flight = False
            state.next_probe_monotonic = now + cooldown
            state.circuit_open_count += 1
            state.generation += 1
            self._fail_all_waiters(
                state,
                OriginUnavailableError(
                    origin=state.origin,
                    phase="unreachable",
                    failure_class="transient_network",
                    retry_after_s=cooldown,
                    message=state.last_failure_message,
                ),
            )
            return
        state.phase = "degraded"
        self._wake_waiters(state)

    def record_stale_socket_retry(self, origin_or_url: str) -> None:
        """Increment the stale-socket retry counter for an origin without faulting it."""

        origin = canonical_origin(origin_or_url)
        state = self._get_or_create_state(origin)
        state.stale_socket_retries += 1

    def _arm_immediate_probe(self, state: _OriginState, now: float, *, reset_streak: bool) -> None:
        if state.phase == "probing":
            state.phase = state.prior_open_phase or "unreachable"
            state.probe_in_flight = False
            state.next_probe_monotonic = now
        elif state.phase in _OPEN_PHASES:
            state.probe_in_flight = False
            state.next_probe_monotonic = now
        elif reset_streak and state.phase == "degraded":
            state.phase = "online"
        if reset_streak:
            state.open_streak = 0
            state.consecutive_failures = 0
            state.consecutive_connect_failures = 0
            state.recent_failure_times.clear()
        state.generation += 1

    async def notify_system_suspend(self) -> None:
        """Suppress breaker fault accounting while the host OS suspends."""

        self._suspended = True

    async def notify_system_wake(self) -> None:
        """Flush connection pools and allow immediate clean probes after OS wake."""

        if self._on_flush_all is not None:
            await self._on_flush_all()
        self._suspended = False
        now = self._clock()
        for state in self._origins.values():
            self._arm_immediate_probe(state, now, reset_streak=False)

    async def notify_network_change(self, *, online: bool) -> None:
        """Handle OS network connectivity transitions and flush pools."""

        if not online:
            self._offline = True
            for state in self._origins.values():
                state.phase = "offline"
                state.probe_in_flight = False
                state.next_probe_monotonic = None
                state.last_failure_class = "network_offline"
                state.last_failure_message = "Network is offline"
                state.generation += 1
                self._fail_all_waiters(
                    state,
                    OriginUnavailableError(
                        origin=state.origin,
                        phase="offline",
                        failure_class="network_offline",
                        retry_after_s=None,
                        message="Network is offline",
                    ),
                )
            if self._on_flush_all is not None:
                await self._on_flush_all()
            return
        if self._on_flush_all is not None:
            await self._on_flush_all()
        self._offline = False
        now = self._clock()
        for state in self._origins.values():
            self._arm_immediate_probe(state, now, reset_streak=False)

    async def reset_origin(self, origin_or_url: str | None = None) -> None:
        """Flush pools and reset cooldowns for one origin or all tracked origins."""

        if origin_or_url is None:
            if self._on_flush_all is not None:
                await self._on_flush_all()
            now = self._clock()
            for state in self._origins.values():
                self._arm_immediate_probe(state, now, reset_streak=True)
            return
        origin = canonical_origin(origin_or_url)
        if self._on_flush_origin is not None:
            await self._on_flush_origin(origin)
        state = self._origins.get(origin)
        if state is None:
            return
        self._arm_immediate_probe(state, self._clock(), reset_streak=True)

    def _build_snapshot(self, state: _OriginState) -> OriginHealthSnapshot:
        now = self._clock()
        phase: OriginPhase = "offline" if self._offline else state.phase
        retry_after_s = None if self._offline else self._retry_after_for_state(state, now)
        return OriginHealthSnapshot(
            origin=state.origin,
            origin_class=state.origin_class,
            phase=phase,
            protocol=state.protocol,
            concurrency_limit=state.concurrency_limit,
            active_requests=state.active_requests,
            queued_requests=state.queued_requests,
            consecutive_failures=state.consecutive_failures,
            retry_after_s=retry_after_s,
            last_failure_class=state.last_failure_class,
            last_failure_message=state.last_failure_message,
            ewma_rtt_ms=state.ewma_rtt_ms,
            total_requests=state.total_requests,
            total_failures=state.total_failures,
            stale_socket_retries=state.stale_socket_retries,
            circuit_open_count=state.circuit_open_count,
        )

    def snapshot(self, origin_or_url: str) -> OriginHealthSnapshot:
        """Return a health snapshot for a single origin without mutating state."""

        origin = canonical_origin(origin_or_url)
        state = self._origins.get(origin)
        if state is not None:
            return self._build_snapshot(state)
        origin_class = classify_origin(origin)
        policy = self._policies[origin_class]
        return OriginHealthSnapshot(
            origin=origin,
            origin_class=origin_class,
            phase="offline" if self._offline else "online",
            protocol=None,
            concurrency_limit=policy.initial_concurrency,
            active_requests=0,
            queued_requests=0,
            consecutive_failures=0,
            retry_after_s=None,
            last_failure_class="network_offline" if self._offline else None,
            last_failure_message=None,
            ewma_rtt_ms=None,
            total_requests=0,
            total_failures=0,
            stale_socket_retries=0,
            circuit_open_count=0,
        )

    def snapshots(self) -> list[OriginHealthSnapshot]:
        """Return health snapshots for all tracked origins in canonical order."""

        return [
            self._build_snapshot(state)
            for state in sorted(self._origins.values(), key=lambda item: item.origin)
        ]

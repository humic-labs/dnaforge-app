"""Content-verified replica mirror routing for public genomic range origins."""

from __future__ import annotations

import hashlib
import os
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from .origin_control import OriginControlPlane, canonical_origin

DEFAULT_REPLICA_MIRROR_GROUPS: tuple[tuple[str, ...], ...] = (
    ("hgdownload.soe.ucsc.edu", "hgdownload-euro.soe.ucsc.edu"),
    ("hgdownload.cse.ucsc.edu", "hgdownload.soe.ucsc.edu", "hgdownload-euro.soe.ucsc.edu"),
)

DEFAULT_EDGE_CACHE_BASE_URL = "https://tracks-cache.dnaforge.com"
EDGE_CACHE_ENV_VAR = "DNAFORGE_GENOMICS_RANGE_EDGE_CACHE_URL"
EDGE_CACHE_PUBLIC_HOSTS: frozenset[str] = frozenset(
    {
        "hgdownload.soe.ucsc.edu",
        "hgdownload-euro.soe.ucsc.edu",
        "hgdownload.cse.ucsc.edu",
        "encode-public.s3.amazonaws.com",
    }
)
_EDGE_CACHE_DISABLED_VALUES: frozenset[str] = frozenset(
    {"", "0", "false", "off", "none", "disabled"}
)
_UNSET = object()

_AUTH_QUERY_KEYS: frozenset[str] = frozenset(
    {
        "x-amz-signature",
        "x-amz-credential",
        "x-amz-security-token",
        "x-goog-signature",
        "googleaccessid",
        "signature",
        "sig",
        "token",
        "access_token",
        "auth",
    }
)
_UNHEALTHY_PHASES: frozenset[str] = frozenset({"unreachable", "rate_limited", "offline"})
_PRIMARY_RTT_DEGRADED_MULTIPLIER = 2.5


@dataclass(frozen=True)
class ReplicaBinding:
    """Verified replica URL and pinned validator state for a single source generation."""

    url: str
    canonical_url: str
    origin: str
    etag: str | None
    last_modified: str | None
    verified_at: float
    is_primary: bool


@dataclass(frozen=True)
class ReplicaStats:
    """Aggregate replica failover and content-verification counters."""

    failovers: int
    verified_mirrors: int
    rejected_mirrors: int
    primary_recoveries: int


def _has_signed_query(query: str) -> bool:
    if not query:
        return False
    for key, _ in parse_qsl(query, keep_blank_values=True):
        if key.casefold() in _AUTH_QUERY_KEYS:
            return True
    return False


def _replace_url_host(raw_url: str, target_host: str) -> str:
    parsed = urlsplit(raw_url)
    port_suffix = f":{parsed.port}" if parsed.port is not None else ""
    netloc = f"{target_host}{port_suffix}"
    return urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, ""))


def _normalize_edge_cache_base_url(raw_url: str | None) -> str | None:
    if raw_url is None:
        return None
    cleaned = raw_url.strip().rstrip("/")
    if cleaned.casefold() in _EDGE_CACHE_DISABLED_VALUES:
        return None
    parsed = urlsplit(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return None
    path = parsed.path.rstrip("/")
    port_suffix = f":{parsed.port}" if parsed.port is not None else ""
    return urlunsplit((parsed.scheme.lower(), f"{parsed.hostname.lower()}{port_suffix}", path, "", ""))


def resolve_default_edge_cache_base_url() -> str | None:
    raw = os.environ.get(EDGE_CACHE_ENV_VAR)
    if raw is not None:
        return _normalize_edge_cache_base_url(raw)
    if (
        os.environ.get("DNAFORGE_ALLOW_PRIVATE_REMOTE_RANGE_FOR_TESTS") == "1"
        or "PYTEST_CURRENT_TEST" in os.environ
    ):
        return None
    return DEFAULT_EDGE_CACHE_BASE_URL


def verify_mirror_probe(
    *,
    expected_byte_length: int,
    expected_probe_sha256: str,
    expected_format: str,
    mirror_probe: bytes,
    mirror_total_length: int,
    mirror_format: str,
) -> tuple[bool, str | None]:
    """Verify bit-for-bit header and size compatibility between primary and mirror."""

    if mirror_total_length != expected_byte_length:
        return (
            False,
            f"Mirror byte length mismatch: expected {expected_byte_length}, got {mirror_total_length}",
        )
    if mirror_format != expected_format:
        return (
            False,
            f"Mirror format mismatch: expected {expected_format}, got {mirror_format}",
        )
    actual_sha256 = hashlib.sha256(mirror_probe).hexdigest()
    if actual_sha256 != expected_probe_sha256:
        return (
            False,
            "Mirror header prefix digest mismatch",
        )
    return True, None


class ReplicaRouter:
    """Selects and tracks content-verified replica mirrors for remote genomic ranges."""

    def __init__(
        self,
        origin_control: OriginControlPlane,
        *,
        mirror_groups: Sequence[Sequence[str]] = DEFAULT_REPLICA_MIRROR_GROUPS,
        clock: Callable[[], float] = time.monotonic,
        primary_recovery_probe_s: float = 60.0,
        edge_cache_base_url: str | None | object = _UNSET,
        edge_cache_public_hosts: frozenset[str] | None = None,
    ) -> None:
        self._origin_control = origin_control
        self._mirror_groups: tuple[tuple[str, ...], ...] = tuple(
            tuple(host.casefold() for host in group if host.strip())
            for group in mirror_groups
            if group
        )
        self._clock = clock
        self._primary_recovery_probe_s = max(1.0, float(primary_recovery_probe_s))
        if edge_cache_base_url is _UNSET:
            self._edge_cache_base_url = resolve_default_edge_cache_base_url()
        else:
            self._edge_cache_base_url = _normalize_edge_cache_base_url(
                edge_cache_base_url if isinstance(edge_cache_base_url, str) else None
            )
        self._edge_cache_public_hosts: frozenset[str] = (
            frozenset(host.casefold() for host in edge_cache_public_hosts if host.strip())
            if edge_cache_public_hosts is not None
            else EDGE_CACHE_PUBLIC_HOSTS
        )
        self._edge_cache_host: str | None = (
            (urlsplit(self._edge_cache_base_url).hostname or "").casefold() or None
            if self._edge_cache_base_url is not None
            else None
        )
        self._bindings: dict[tuple[str, str], dict[str, ReplicaBinding]] = {}
        self._rejected: dict[tuple[str, str], dict[str, str]] = {}
        self._failed_over_sources: dict[tuple[str, str], float] = {}
        self._failovers = 0
        self._verified_mirrors = 0
        self._rejected_mirrors = 0
        self._primary_recoveries = 0

    @property
    def edge_cache_base_url(self) -> str | None:
        return self._edge_cache_base_url

    @property
    def edge_cache_host(self) -> str | None:
        return self._edge_cache_host

    def is_edge_cache_url(self, raw_url: str) -> bool:
        if self._edge_cache_base_url is None:
            return False
        return raw_url.startswith(f"{self._edge_cache_base_url}/v1/range?")

    def edge_cache_url(
        self,
        primary_url: str,
        *,
        has_authorization: bool = False,
    ) -> str | None:
        if self._edge_cache_base_url is None or has_authorization:
            return None
        if self.is_edge_cache_url(primary_url):
            return None
        parsed = urlsplit(primary_url)
        host = (parsed.hostname or "").casefold()
        if not host or parsed.scheme not in ("http", "https"):
            return None
        if host == self._edge_cache_host or host not in self._edge_cache_public_hosts:
            return None
        if parsed.username or parsed.password or _has_signed_query(parsed.query):
            return None
        return f"{self._edge_cache_base_url}/v1/range?{urlencode({'url': primary_url})}"

    def is_origin_healthy(self, raw_url: str) -> bool:
        return self._origin_control.snapshot(canonical_origin(raw_url)).phase not in _UNHEALTHY_PHASES

    def candidate_urls(
        self,
        primary_url: str,
        *,
        allowed_hosts: frozenset[str] | None = None,
        has_authorization: bool = False,
    ) -> tuple[str, ...]:
        """Return ordered candidate URLs with eligible edge cache, primary, and mirrors."""

        parsed = urlsplit(primary_url)
        host = (parsed.hostname or "").casefold()
        if not host or parsed.scheme not in ("http", "https"):
            return (primary_url,)
        if has_authorization or parsed.username or parsed.password or _has_signed_query(parsed.query):
            return (primary_url,)

        candidates: list[str] = []
        edge_url = self.edge_cache_url(primary_url, has_authorization=has_authorization)
        if edge_url is not None:
            candidates.append(edge_url)
        candidates.append(primary_url)
        seen_hosts: set[str] = {host}
        for group in self._mirror_groups:
            if host not in group:
                continue
            for peer_host in group:
                if peer_host in seen_hosts:
                    continue
                if allowed_hosts is not None and peer_host not in allowed_hosts:
                    continue
                seen_hosts.add(peer_host)
                candidates.append(_replace_url_host(primary_url, peer_host))
        return tuple(candidates)

    def ordered_candidates(
        self,
        source_identity: tuple[str, str],
        primary_url: str,
        *,
        allowed_hosts: frozenset[str] | None = None,
        has_authorization: bool = False,
    ) -> list[str]:
        """Rank non-rejected candidates by origin health, EWMA RTT, and edge/primary preference."""

        all_candidates = self.candidate_urls(
            primary_url,
            allowed_hosts=allowed_hosts,
            has_authorization=has_authorization,
        )
        rejected = self._rejected.get(source_identity, {})
        eligible = [url for url in all_candidates if url not in rejected]
        if len(eligible) <= 1:
            return eligible

        bindings = self._bindings.get(source_identity, {})
        now = self._clock()
        failed_over_at = self._failed_over_sources.get(source_identity)
        primary_probe_due = (
            failed_over_at is not None
            and (now - failed_over_at) >= self._primary_recovery_probe_s
        )

        primary_snap = self._origin_control.snapshot(canonical_origin(primary_url))
        primary_healthy = primary_snap.phase not in _UNHEALTHY_PHASES

        scored: list[tuple[tuple[int, int, float, int], str]] = []
        for index, url in enumerate(eligible):
            is_primary = url == primary_url
            is_edge = self.is_edge_cache_url(url)
            snap = primary_snap if is_primary else self._origin_control.snapshot(canonical_origin(url))
            is_healthy = snap.phase not in _UNHEALTHY_PHASES
            is_verified = url in bindings

            if is_edge:
                if not is_healthy:
                    tier = 5
                elif snap.phase == "online":
                    tier = 0
                elif (
                    primary_healthy
                    and primary_snap.phase == "online"
                    and primary_snap.ewma_rtt_ms is not None
                    and snap.ewma_rtt_ms is not None
                    and snap.ewma_rtt_ms > primary_snap.ewma_rtt_ms * _PRIMARY_RTT_DEGRADED_MULTIPLIER
                ):
                    tier = 2
                else:
                    tier = 1
            elif is_primary:
                if not is_healthy:
                    tier = 4
                elif failed_over_at is not None and not primary_probe_due:
                    tier = 2
                elif snap.phase == "online":
                    tier = 1
                else:
                    tier = 2
            else:
                if not is_healthy:
                    tier = 5
                elif not primary_healthy or (failed_over_at is not None and not primary_probe_due):
                    tier = 1 if is_verified else 2
                elif (
                    primary_snap.phase == "degraded"
                    and is_verified
                    and snap.phase == "online"
                    and primary_snap.ewma_rtt_ms is not None
                    and snap.ewma_rtt_ms is not None
                    and primary_snap.ewma_rtt_ms > snap.ewma_rtt_ms * _PRIMARY_RTT_DEGRADED_MULTIPLIER
                ):
                    tier = 1
                else:
                    tier = 3

            verified_rank = 0 if (is_primary or is_verified) else 1
            rtt_rank = snap.ewma_rtt_ms if snap.ewma_rtt_ms is not None else 0.0
            scored.append(((tier, verified_rank, rtt_rank, index), url))

        scored.sort(key=lambda item: item[0])
        return [url for _, url in scored]

    def get_binding(
        self, source_identity: tuple[str, str], url: str
    ) -> ReplicaBinding | None:
        return self._bindings.get(source_identity, {}).get(url)

    def record_verified(
        self, source_identity: tuple[str, str], binding: ReplicaBinding
    ) -> None:
        per_source = self._bindings.setdefault(source_identity, {})
        is_new_mirror = not binding.is_primary and binding.url not in per_source
        per_source[binding.url] = binding
        if is_new_mirror:
            self._verified_mirrors += 1

    def record_rejected(
        self, source_identity: tuple[str, str], url: str, reason: str
    ) -> None:
        per_source = self._rejected.setdefault(source_identity, {})
        if url not in per_source:
            self._rejected_mirrors += 1
        per_source[url] = reason
        bindings = self._bindings.get(source_identity)
        if bindings is not None:
            bindings.pop(url, None)

    def invalidate_binding(self, source_identity: tuple[str, str], url: str) -> None:
        bindings = self._bindings.get(source_identity)
        if bindings is not None:
            bindings.pop(url, None)

    def record_failover(self, source_identity: tuple[str, str]) -> None:
        if source_identity not in self._failed_over_sources:
            self._failovers += 1
        self._failed_over_sources[source_identity] = self._clock()

    def record_primary_recovery(self, source_identity: tuple[str, str]) -> None:
        if source_identity in self._failed_over_sources:
            self._failed_over_sources.pop(source_identity, None)
            self._primary_recoveries += 1

    def is_failed_over(self, source_identity: tuple[str, str]) -> bool:
        return source_identity in self._failed_over_sources

    def evict_source(self, source_identity: tuple[str, str]) -> None:
        self._bindings.pop(source_identity, None)
        self._rejected.pop(source_identity, None)
        self._failed_over_sources.pop(source_identity, None)

    def stats(self) -> ReplicaStats:
        return ReplicaStats(
            failovers=self._failovers,
            verified_mirrors=self._verified_mirrors,
            rejected_mirrors=self._rejected_mirrors,
            primary_recoveries=self._primary_recoveries,
        )

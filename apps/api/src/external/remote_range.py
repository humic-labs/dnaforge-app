"""Authenticated, bounded byte-range access for admitted public genomic files.

The renderer never supplies an arbitrary URL to the read path. Admission first
validates the destination, range behavior, binary magic, length, and stable
validators, then returns an opaque process-local token. Reads use only that
token plus an offset and length.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import secrets
import socket
import ssl
import stat as stat_module
import sys
import tempfile
import time
from collections import OrderedDict
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Awaitable, BinaryIO, Callable, Literal, TypeVar
from urllib.parse import urlsplit

import httpcore
import httpx

from src.storage_capacity import read_storage_capacity

from .async_single_flight import AsyncSingleFlight
from .credential_broker import (
    CredentialAudience,
    CredentialBroker,
    CredentialBrokerError,
)
from .origin_control import (
    OriginControlPlane,
    OriginFailureClass,
    OriginHealthSnapshot,
    OriginUnavailableError,
    RequestPriority,
    canonical_origin,
    classify_http_status,
    classify_transport_exception,
)
from .paged_block_store import (
    DEFAULT_PAGE_SIZE,
    PagedBlockStore,
    PagedStoreStats,
)
from .persistent_track_cache import PersistentTrackCache
from .public_http import (
    PublicHttpBoundary,
    PublicHttpBoundaryError,
    ValidatedOriginPool,
    ValidatedPublicDestination,
    resolve_host,
)
from .ref_counted_flight import RefCountedFlight
from .replica_router import (
    DEFAULT_REPLICA_MIRROR_GROUPS,
    ReplicaBinding,
    ReplicaRouter,
    ReplicaStats,
    verify_mirror_probe,
)

RemoteIndexedFormat = Literal[
    "bigwig",
    "bigbed",
    "bam",
    "cram",
    "bai",
    "crai",
    "csi",
    "vcf",
    "bcf",
    "tbi",
]
Resolver = Callable[..., Awaitable[list[tuple]]]
_T = TypeVar("_T")

_BIGWIG_MAGIC = 0x888FFC26
_BIGBED_MAGIC = 0x8789F2EB
_MAGIC_FORMAT = {
    _BIGWIG_MAGIC: "bigwig",
    _BIGBED_MAGIC: "bigbed",
}
_CONTENT_RANGE_RE = re.compile(r"^bytes (\d+)-(\d+)/(\d+)$")
_PROBE_BYTES = 64
_MAX_READ_BYTES = 8 * 1024 * 1024
_CONTENT_HASH_CHUNK_BYTES = _MAX_READ_BYTES
_MAX_TOKENS = 64
_TOKEN_TTL_S = 30 * 60
_MAX_CONCURRENT_READS_PER_SOURCE = 4
_MAX_PERSISTENCE_QUEUE_BYTES = 16 * 1024 * 1024
_MAX_PERSISTENCE_QUEUE_ITEMS = 8
_MANAGED_SNAPSHOT_QUOTA_BYTES = 8 * 1024 * 1024 * 1024
_MIN_MANAGED_SNAPSHOT_FREE_BYTES = 1024 * 1024 * 1024
_EDGE_CACHE_UNSET = object()
_MANAGED_SNAPSHOT_WRITE_BATCH_BYTES = 8 * 1024 * 1024
_MATERIALIZED_NATIVE_FORMATS = frozenset({"bai", "crai", "csi", "tbi"})


class RemoteRangeSourceError(Exception):
    """A remote source failed admission or changed after admission."""

    def __init__(
        self,
        message: str,
        *,
        failure_kind: str = "source_invalid",
        retryable: bool = False,
        status_code: int | None = None,
        origin: str | None = None,
        origin_phase: str | None = None,
        failure_class: str | None = None,
        retry_after_s: float | None = None,
    ) -> None:
        super().__init__(message)
        self.failure_kind = failure_kind
        self.retryable = retryable
        self.status_code = status_code
        self.origin = origin
        self.origin_phase = origin_phase
        self.failure_class = failure_class
        self.retry_after_s = retry_after_s


@dataclass(frozen=True)
class RemoteRangeGrant:
    source_uri: str
    source_token: str
    canonical_url_hash: str
    format: RemoteIndexedFormat
    byte_length: int
    accepts_ranges: Literal[True]
    etag: str | None
    last_modified: str | None
    expires_at: float
    expires_in_seconds: int
    provenance_id: str


@dataclass(frozen=True)
class RemoteRangeRead:
    payload: bytes
    start: int
    end: int
    byte_length: int
    etag: str | None
    last_modified: str | None


@dataclass(frozen=True)
class RemoteRangeMaterialization:
    source_path: str
    representation_sha256: str
    grant: RemoteRangeGrant


@dataclass(frozen=True)
class _BoundedHttpResponse:
    status_code: int
    headers: httpx.Headers
    content: bytes
    origin: str | None = None
    origin_phase: str | None = None
    failure_class: str | None = None
    retry_after_s: float | None = None


@dataclass(frozen=True)
class _RemoteAuthorizationContext:
    auth_ref: str | None
    audience: CredentialAudience
    aws_region: str | None = None
    requester_pays: bool = False
    billing_project: str | None = None
    initial_origin: str | None = None


@dataclass
class _SourceReadLimiter:
    slots: asyncio.Semaphore
    grant_refs: int = 0
    active_reads: int = 0


@dataclass
class _AdmittedSource:
    token: str
    canonical_url: str | None
    canonical_path: str | None
    allowed_hosts: frozenset[str] | None
    format: RemoteIndexedFormat
    byte_length: int
    etag: str | None
    last_modified: str | None
    expires_at: float
    provenance_id: str
    source_key: str
    generation_key: str
    limiter_identity: tuple[str, str]
    read_limiter: _SourceReadLimiter
    authorization: _RemoteAuthorizationContext | None = None
    local_identity: tuple[int, int, int, int, int] | None = None
    owned_snapshot_path: str | None = None
    owned_snapshot_bytes: int = 0
    probe_sha256: str | None = None


class RemoteRangeService:
    """Process-local grants with memory and the shared persistent track cache."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        resolver: Resolver | None = None,
        clock: Callable[[], float] = time.monotonic,
        allowed_hosts: frozenset[str] | None = None,
        persistent_cache: PersistentTrackCache | None = None,
        credential_broker: CredentialBroker | None = None,
        network_backend: httpcore.AsyncNetworkBackend | None = None,
        origin_control: OriginControlPlane | None = None,
        origin_pool: ValidatedOriginPool | None = None,
        paged_store: PagedBlockStore | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        replica_router: ReplicaRouter | None = None,
        mirror_groups: Sequence[Sequence[str]] | None = None,
        primary_recovery_probe_s: float = 60.0,
        edge_cache_base_url: str | None | object = _EDGE_CACHE_UNSET,
        edge_cache_public_hosts: frozenset[str] | None = None,
    ) -> None:
        self._client = client
        self._resolver = resolver or resolve_host
        self._network_backend = network_backend
        self._clock = clock
        self._allowed_hosts = (
            frozenset(host.casefold() for host in allowed_hosts)
            if allowed_hosts is not None
            else None
        )
        self._persistent_cache = persistent_cache
        self._credential_broker = credential_broker or CredentialBroker()
        self._sources: OrderedDict[str, _AdmittedSource] = OrderedDict()
        self._read_limiters: dict[tuple[str, str], _SourceReadLimiter] = {}
        self._retired_snapshots: dict[str, tuple[_SourceReadLimiter, int]] = {}
        self._managed_snapshot_bytes = 0
        self._owns_origin_pool = origin_pool is None
        self._origin_pool = origin_pool or ValidatedOriginPool(
            resolver=self._resolve_dynamic,
            network_backend=self._network_backend,
            clock=self._clock,
        )
        self._origin_control = origin_control or OriginControlPlane(
            clock=self._clock,
            on_flush_origin=self._origin_pool.flush_origin,
            on_flush_all=self._origin_pool.flush_all,
        )
        self._owns_paged_store = paged_store is None
        self._paged_store = paged_store or PagedBlockStore(
            page_size=page_size,
            persistent_cache=self._persistent_cache,
            persistence_queue_bytes=_MAX_PERSISTENCE_QUEUE_BYTES,
            persistence_queue_items=_MAX_PERSISTENCE_QUEUE_ITEMS,
        )
        if replica_router is not None:
            self._replica_router = replica_router
        else:
            router_kwargs: dict[str, object] = {
                "mirror_groups": (
                    mirror_groups
                    if mirror_groups is not None
                    else DEFAULT_REPLICA_MIRROR_GROUPS
                ),
                "clock": self._clock,
                "primary_recovery_probe_s": primary_recovery_probe_s,
            }
            if edge_cache_base_url is not _EDGE_CACHE_UNSET:
                router_kwargs["edge_cache_base_url"] = edge_cache_base_url
            if edge_cache_public_hosts is not None:
                router_kwargs["edge_cache_public_hosts"] = edge_cache_public_hosts
            self._replica_router = ReplicaRouter(self._origin_control, **router_kwargs)
        self._mirror_verify_flight = RefCountedFlight[
            tuple[str, str, str], ReplicaBinding | None
        ]()
        self._local_range_single_flight = AsyncSingleFlight[
            tuple[str, str, int, int], bytes
        ]()
        self._content_sha256_single_flight = RefCountedFlight[str, str]()
        self._closing = False
        self._lock = asyncio.Lock()

    async def _resolve_dynamic(
        self, host: str, port: int, *, type: socket.SocketKind
    ) -> list[tuple]:
        return await self._resolver(host, port, type=type)

    @property
    def origin_control(self) -> OriginControlPlane:
        return self._origin_control

    @property
    def origin_pool(self) -> ValidatedOriginPool:
        return self._origin_pool

    @property
    def paged_store(self) -> PagedBlockStore:
        return self._paged_store

    @property
    def replica_router(self) -> ReplicaRouter:
        return self._replica_router

    @property
    def _persistence_queue(self) -> asyncio.Queue[tuple[str, str, int, bytes, int]]:
        return self._paged_store._persistence_queue

    @property
    def _persistence_queued_bytes(self) -> int:
        return self._paged_store._persistence_queued_bytes

    @property
    def _persistence_worker(self) -> asyncio.Task[None] | None:
        return self._paged_store._persistence_worker

    async def drain_persistence(self) -> None:
        await self._paged_store.drain_persistence()

    def origin_health_snapshots(
        self, origin_or_url: str | None = None
    ) -> list[OriginHealthSnapshot]:
        if origin_or_url is not None:
            return [self._origin_control.snapshot(origin_or_url)]
        return self._origin_control.snapshots()

    def paged_cache_stats(self) -> PagedStoreStats:
        return self._paged_store.stats()

    def replica_stats(self) -> ReplicaStats:
        return self._replica_router.stats()

    async def aclose(self) -> None:
        self._closing = True
        await self._mirror_verify_flight.aclose()
        await self._content_sha256_single_flight.aclose()
        if self._owns_paged_store:
            await self._paged_store.aclose()
        if self._owns_origin_pool:
            await self._origin_pool.aclose()
        async with self._lock:
            for token in list(self._sources):
                self._remove_source_locked(token)

    async def admit(
        self,
        source_url: str,
        *,
        expected_format: RemoteIndexedFormat,
        provenance_id: str,
        allow_any_public_host: bool = False,
        auth_ref: str | None = None,
        credential_audience: CredentialAudience = "http",
        aws_region: str | None = None,
        requester_pays: bool = False,
        billing_project: str | None = None,
    ) -> RemoteRangeGrant:
        allowed_hosts = None if allow_any_public_host else self._allowed_hosts
        destination = await self._validate_destination(source_url, allowed_hosts)
        authorization = (
            _RemoteAuthorizationContext(
                auth_ref=auth_ref,
                audience=credential_audience,
                aws_region=aws_region,
                requester_pays=requester_pays,
                billing_project=billing_project,
                initial_origin=_url_origin(destination.canonical_url),
            )
            if auth_ref is not None
            or credential_audience != "http"
            or requester_pays
            or billing_project is not None
            else None
        )
        edge_url = self._replica_router.edge_cache_url(
            destination.canonical_url,
            has_authorization=authorization is not None,
        )
        mirror_candidates = [
            url
            for url in self._replica_router.candidate_urls(
                destination.canonical_url,
                allowed_hosts=allowed_hosts,
                has_authorization=authorization is not None,
            )
            if url != destination.canonical_url and url != edge_url
        ]
        admitted_from_mirror = False
        admitted_from_edge = False
        active_url = destination.canonical_url
        active_canonical_url = destination.canonical_url
        primary_error: RemoteRangeSourceError | None = None
        probe: bytes | None = None
        total_length = 0
        detected: RemoteIndexedFormat = expected_format
        etag: str | None = None
        last_modified: str | None = None

        async def _probe_candidate(
            dest: ValidatedPublicDestination,
            auth: _RemoteAuthorizationContext | None,
            candidate_allowed_hosts: frozenset[str] | None,
        ) -> tuple[str, bytes, int, RemoteIndexedFormat, str | None, str | None]:
            resp, final_url = await self._fetch_bounded_range(
                dest,
                range_header=f"bytes=0-{_PROBE_BYTES - 1}",
                allowed_hosts=candidate_allowed_hosts,
                max_body_bytes=_PROBE_BYTES,
                authorization=auth,
                priority=RequestPriority.CORE,
                track_key=provenance_id or "admit",
            )
            probe_bytes, length_bytes = await self._validated_partial_response(
                resp,
                requested_start=0,
                requested_length=_PROBE_BYTES,
            )
            if len(probe_bytes) < 4:
                raise RemoteRangeSourceError(
                    "The remote genomic file is too short to identify"
                )
            detected_format = _require_expected_format(
                probe_bytes, expected_format, source_kind="remote"
            )
            resp_etag = _clean_header(resp.headers.get("ETag"))
            resp_last_modified = _clean_header(resp.headers.get("Last-Modified"))
            if resp_etag is None and resp_last_modified is None:
                raise RemoteRangeSourceError(
                    "The remote genomic source has no ETag or Last-Modified validator"
                )
            return (
                final_url,
                probe_bytes,
                length_bytes,
                detected_format,
                resp_etag,
                resp_last_modified,
            )

        if edge_url is not None and self._replica_router.is_origin_healthy(edge_url):
            edge_allowed_hosts = self._allowed_hosts_for_candidate(edge_url, allowed_hosts)
            try:
                edge_dest = await self._validate_destination(edge_url, edge_allowed_hosts)
                (
                    active_canonical_url,
                    probe,
                    total_length,
                    detected,
                    etag,
                    last_modified,
                ) = await _probe_candidate(edge_dest, None, edge_allowed_hosts)
                active_url = edge_url
                admitted_from_edge = True
            except RemoteRangeSourceError as exc:
                if exc.failure_class == "cancelled":
                    raise
                probe = None

        if probe is None:
            try:
                (
                    active_canonical_url,
                    probe,
                    total_length,
                    detected,
                    etag,
                    last_modified,
                ) = await _probe_candidate(destination, authorization, allowed_hosts)
            except RemoteRangeSourceError as exc:
                if not _is_failover_eligible_error(exc) or not mirror_candidates:
                    raise
                primary_error = exc
                for mirror_url in mirror_candidates:
                    try:
                        mirror_dest = await self._validate_destination(
                            mirror_url, allowed_hosts
                        )
                        (
                            active_canonical_url,
                            probe,
                            total_length,
                            detected,
                            etag,
                            last_modified,
                        ) = await _probe_candidate(mirror_dest, None, allowed_hosts)
                        active_url = mirror_url
                        admitted_from_mirror = True
                        break
                    except RemoteRangeSourceError:
                        continue
                if probe is None:
                    raise primary_error from None

        now = self._clock()
        token = secrets.token_urlsafe(32)
        logical_canonical_url = (
            destination.canonical_url
            if (admitted_from_mirror or admitted_from_edge)
            else active_canonical_url
        )
        probe_sha256 = hashlib.sha256(probe).hexdigest()
        source_key, generation_key = _remote_cache_identity(
            canonical_url=logical_canonical_url,
            format=detected,
            byte_length=total_length,
            etag=etag,
            last_modified=last_modified,
        )
        source_identity = (source_key, generation_key)
        self._replica_router.record_verified(
            source_identity,
            ReplicaBinding(
                url=(
                    active_url
                    if (admitted_from_mirror or admitted_from_edge)
                    else logical_canonical_url
                ),
                canonical_url=active_canonical_url,
                origin=canonical_origin(active_canonical_url),
                etag=etag,
                last_modified=last_modified,
                verified_at=now,
                is_primary=not (admitted_from_mirror or admitted_from_edge),
            ),
        )
        if admitted_from_mirror:
            self._replica_router.record_failover(source_identity)
        source = _AdmittedSource(
            token=token,
            canonical_url=logical_canonical_url,
            canonical_path=None,
            allowed_hosts=allowed_hosts,
            format=detected,
            byte_length=total_length,
            etag=etag,
            last_modified=last_modified,
            expires_at=now + _TOKEN_TTL_S,
            provenance_id=provenance_id,
            source_key=source_key,
            generation_key=generation_key,
            limiter_identity=(source_key, generation_key),
            read_limiter=_SourceReadLimiter(
                asyncio.Semaphore(_MAX_CONCURRENT_READS_PER_SOURCE)
            ),
            authorization=authorization,
            probe_sha256=probe_sha256,
        )
        async with self._lock:
            self._register_source_locked(source, now)

        return self._grant_for_source(source, now)

    async def admit_local(
        self,
        source_path: str,
        *,
        expected_format: RemoteIndexedFormat,
        provenance_id: str,
    ) -> RemoteRangeGrant:
        canonical_path, identity, probe = await asyncio.to_thread(
            _inspect_local_source, source_path
        )
        if len(probe) < 4:
            raise RemoteRangeSourceError(
                "The local genomic file is too short to identify"
            )
        detected = _require_expected_format(probe, expected_format, source_kind="local")

        now = self._clock()
        token = secrets.token_urlsafe(32)
        byte_length = identity[0]
        local_validator = '"local-' + "-".join(str(value) for value in identity) + '"'
        source_key, generation_key = _local_cache_identity(
            canonical_path=canonical_path,
            format=detected,
            identity=identity,
        )
        source = _AdmittedSource(
            token=token,
            canonical_url=None,
            canonical_path=canonical_path,
            allowed_hosts=None,
            format=detected,
            byte_length=byte_length,
            etag=local_validator,
            last_modified=None,
            expires_at=now + _TOKEN_TTL_S,
            provenance_id=provenance_id,
            source_key=source_key,
            generation_key=generation_key,
            limiter_identity=(source_key, generation_key),
            read_limiter=_SourceReadLimiter(
                asyncio.Semaphore(_MAX_CONCURRENT_READS_PER_SOURCE)
            ),
            local_identity=identity,
        )
        async with self._lock:
            self._register_source_locked(source, now)

        return self._grant_for_source(source, now)

    async def current_grant(self, source_token: str) -> RemoteRangeGrant:
        """Return current grant metadata using the service's authoritative clock."""

        now = self._clock()
        async with self._lock:
            self._prune_expired_locked(now)
            source = self._sources.get(source_token)
            if source is None or source.expires_at <= now:
                raise RemoteRangeSourceError(
                    "The remote range grant is missing or expired",
                    failure_kind="grant_expired",
                    retryable=True,
                )
            self._sources.move_to_end(source_token)
            return self._grant_for_source(source, now)

    async def read(self, source_token: str, start: int, length: int) -> bytes:
        return (await self.read_response(source_token, start, length)).payload

    async def content_sha256(self, source_token: str) -> str:
        """Hash every admitted source byte without trusting range-cache identity."""

        source = await self._source_for_token(source_token)
        try:
            return await self._content_sha256_single_flight.run(
                source.token,
                lambda: self._content_sha256_for_source(source),
            )
        finally:
            await self._release_source_read(source)

    async def materialize(self, source_token: str) -> RemoteRangeMaterialization:
        """Pin one remote representation to an owned immutable local snapshot.

        htslib deliberately downloads remote BAM/VCF indexes into its process
        working directory. Native callers instead receive this service-owned
        path, which is collision-free, quota-bound, validator-checked, and
        removed with the source grant.
        """

        now = self._clock()
        async with self._lock:
            self._prune_expired_locked(now)
            source = self._sources.get(source_token)
            if source is None or source.expires_at <= now:
                raise RemoteRangeSourceError(
                    "The remote range grant is missing or expired",
                    failure_kind="grant_expired",
                    retryable=True,
                )
            if (
                source.canonical_url is None
                or source.format not in _MATERIALIZED_NATIVE_FORMATS
            ):
                raise RemoteRangeSourceError(
                    "Only remote native index sources can be materialized",
                    failure_kind="source_invalid",
                )

        representation_sha256 = await self.content_sha256(source_token)
        now = self._clock()
        async with self._lock:
            self._prune_expired_locked(now)
            source = self._sources.get(source_token)
            if source is None or source.expires_at <= now:
                raise RemoteRangeSourceError(
                    "The remote range grant is missing or expired",
                    failure_kind="grant_expired",
                    retryable=True,
                )
            if source.owned_snapshot_path is None or source.canonical_path is None:
                raise RemoteRangeSourceError(
                    "Only remote indexed sources can be materialized",
                    failure_kind="source_invalid",
                )
            self._sources.move_to_end(source_token)
            return RemoteRangeMaterialization(
                source_path=source.canonical_path,
                representation_sha256=representation_sha256,
                grant=self._grant_for_source(source, now),
            )

    async def _content_sha256_for_source(self, source: _AdmittedSource) -> str:
        async with self._lock:
            source.read_limiter.active_reads += 1
        try:
            if source.canonical_path is None and source.canonical_url is not None:
                await self._reserve_managed_snapshot(source.byte_length)
                snapshot_path: str | None = None
                installed = False
                try:
                    digest, snapshot_path, local_identity = (
                        await self._fetch_full_sha256(source)
                    )
                    source_key, generation_key = _local_cache_identity(
                        canonical_path=snapshot_path,
                        format=source.format,
                        identity=local_identity,
                    )
                    refreshed_expiry = self._clock() + _TOKEN_TTL_S
                    async with self._lock:
                        if self._sources.get(source.token) is source:
                            source.canonical_path = snapshot_path
                            source.local_identity = local_identity
                            source.owned_snapshot_path = snapshot_path
                            source.owned_snapshot_bytes = source.byte_length
                            source.source_key = source_key
                            source.generation_key = generation_key
                            source.expires_at = refreshed_expiry
                            installed = True
                    if not installed:
                        raise RemoteRangeSourceError(
                            "The remote range grant is missing or expired",
                            failure_kind="grant_expired",
                            retryable=True,
                        )
                    return digest
                finally:
                    if not installed:
                        if snapshot_path is not None:
                            await _run_snapshot_operation(
                                _unlink_snapshot, snapshot_path
                            )
                        await self._release_managed_snapshot(source.byte_length)

            digest = hashlib.sha256()
            start = 0
            while start < source.byte_length:
                length = min(_CONTENT_HASH_CHUNK_BYTES, source.byte_length - start)
                payload = await self._fetch_range(source, start=start, length=length)
                digest.update(payload)
                start += length
            return digest.hexdigest()
        finally:
            await self._release_source_read(source)

    async def _fetch_full_sha256(
        self, source: _AdmittedSource
    ) -> tuple[str, str, tuple[int, int, int, int, int]]:
        """Hash and pin one coherent remote representation without buffering it."""

        async with source.read_limiter.slots:
            if source.canonical_url is None:
                raise RemoteRangeSourceError("The indexed source locator is missing")
            snapshot_directory = await _run_snapshot_operation(
                _managed_snapshot_directory
            )
            await _run_snapshot_operation(
                _require_managed_snapshot_free_space,
                snapshot_directory,
                source.byte_length,
            )
            target_origin = canonical_origin(source.canonical_url)
            try:
                lease = await self._origin_control.acquire(
                    target_origin,
                    priority=RequestPriority.CORE,
                    track_key=source.provenance_id or source.source_key,
                )
            except OriginUnavailableError as exc:
                raise _origin_unavailable_to_range_error(exc) from exc

            started = self._clock()
            watchdogs = lease.watchdogs
            response: httpx.Response | None = None
            bytes_received = False
            try:
                response, final_url = await self._open_public_get(
                    source.canonical_url,
                    allowed_hosts=source.allowed_hosts,
                    authorization=source.authorization,
                    connect_s=watchdogs.connect_s,
                    ttfb_s=watchdogs.ttfb_s,
                    idle_read_s=max(15.0, watchdogs.idle_read_s),
                    total_s=max(300.0, watchdogs.total_s),
                )
            except asyncio.CancelledError:
                self._origin_control.release_failure(
                    lease, "cancelled", message="Request cancelled"
                )
                raise
            except PublicHttpBoundaryError as exc:
                failure_class = _classify_boundary_error(exc)
                self._origin_control.release_failure(
                    lease,
                    failure_class,
                    message=str(exc),
                    is_connect_failure=(failure_class == "transient_network"),
                )
                snap = self._origin_control.snapshot(lease.origin)
                raise _translate_boundary_error(
                    exc,
                    origin=lease.origin,
                    origin_phase=snap.phase,
                    failure_class=failure_class,
                    retry_after_s=snap.retry_after_s,
                ) from exc
            except httpx.TransportError as exc:
                failure_class = _effective_transport_failure_class(
                    exc, bytes_received=False
                )
                self._origin_control.release_failure(
                    lease,
                    failure_class,
                    message=str(exc) or type(exc).__name__,
                    is_connect_failure=_is_connect_transport_error(exc),
                )
                snap = self._origin_control.snapshot(lease.origin)
                raise RemoteRangeSourceError(
                    "The remote source could not be reached",
                    failure_kind="remote_unreachable",
                    retryable=failure_class
                    in ("transient_network", "network_offline", "rate_limited"),
                    origin=lease.origin,
                    origin_phase=snap.phase,
                    failure_class=failure_class,
                    retry_after_s=snap.retry_after_s,
                ) from exc
            except BaseException:
                self._origin_control.release_failure(lease, "permanent_protocol")
                raise

            try:
                bytes_received = True
                if final_url != source.canonical_url:
                    self._origin_control.release_failure(lease, "source_mutated")
                    await self._paged_store.invalidate_generation(
                        source.source_key, source.generation_key
                    )
                    raise RemoteRangeSourceError(
                        "The remote genomic source redirect changed",
                        failure_kind="source_changed",
                        origin=lease.origin,
                        failure_class="source_mutated",
                    )
                if response.status_code != 200:
                    failure_class, retry_after_s = classify_http_status(
                        response.status_code,
                        retry_after=response.headers.get("Retry-After"),
                    )
                    self._origin_control.release_failure(
                        lease,
                        failure_class,
                        message=_remote_http_failure_message(response.status_code),
                        retry_after_s=retry_after_s,
                    )
                    snap = self._origin_control.snapshot(lease.origin)
                    raise RemoteRangeSourceError(
                        _remote_http_failure_message(response.status_code),
                        failure_kind="remote_http_error",
                        retryable=_is_retryable_remote_http_status(
                            response.status_code
                        ),
                        status_code=response.status_code,
                        origin=lease.origin,
                        origin_phase=snap.phase,
                        failure_class=failure_class,
                        retry_after_s=(
                            retry_after_s
                            if retry_after_s is not None
                            else snap.retry_after_s
                        ),
                    )

                raw_content_length = response.headers.get("Content-Length")
                if raw_content_length is not None:
                    try:
                        content_length = int(raw_content_length)
                    except ValueError as exc:
                        self._origin_control.release_failure(
                            lease, "permanent_protocol"
                        )
                        raise RemoteRangeSourceError(
                            "The remote genomic source returned an invalid length"
                        ) from exc
                    if content_length != source.byte_length:
                        self._origin_control.release_failure(lease, "source_mutated")
                        await self._paged_store.invalidate_generation(
                            source.source_key, source.generation_key
                        )
                        raise RemoteRangeSourceError(
                            "The remote genomic source length changed",
                            failure_kind="source_changed",
                            origin=lease.origin,
                            failure_class="source_mutated",
                        )

                etag = _clean_header(response.headers.get("ETag"))
                last_modified = _clean_header(response.headers.get("Last-Modified"))
                if source.etag and etag != source.etag:
                    self._origin_control.release_failure(lease, "source_mutated")
                    await self._paged_store.invalidate_generation(
                        source.source_key, source.generation_key
                    )
                    raise RemoteRangeSourceError(
                        "The remote genomic source validator changed",
                        failure_kind="source_changed",
                        origin=lease.origin,
                        failure_class="source_mutated",
                    )
                if source.last_modified and last_modified != source.last_modified:
                    self._origin_control.release_failure(lease, "source_mutated")
                    await self._paged_store.invalidate_generation(
                        source.source_key, source.generation_key
                    )
                    raise RemoteRangeSourceError(
                        "The remote genomic source validator changed",
                        failure_kind="source_changed",
                        origin=lease.origin,
                        failure_class="source_mutated",
                    )

                snapshot, snapshot_path = await _create_managed_snapshot_off_loop(
                    snapshot_directory,
                    source.byte_length,
                    source.format,
                )
                digest = hashlib.sha256()
                bytes_read = 0
                bytes_written = 0
                pending = bytearray()
                try:
                    async for chunk in response.aiter_bytes():
                        bytes_read += len(chunk)
                        if bytes_read > source.byte_length:
                            raise RemoteRangeSourceError(
                                "The remote genomic source length changed",
                                failure_kind="source_changed",
                                origin=lease.origin,
                                failure_class="source_mutated",
                            )
                        digest.update(chunk)
                        pending.extend(chunk)
                        while len(pending) >= _MANAGED_SNAPSHOT_WRITE_BATCH_BYTES:
                            payload = bytes(
                                pending[:_MANAGED_SNAPSHOT_WRITE_BATCH_BYTES]
                            )
                            del pending[:_MANAGED_SNAPSHOT_WRITE_BATCH_BYTES]
                            remaining = source.byte_length - (
                                bytes_written + len(payload)
                            )
                            await _run_snapshot_operation(
                                _write_managed_snapshot_batch,
                                snapshot,
                                snapshot_path,
                                payload,
                                remaining,
                            )
                            bytes_written += len(payload)
                    if bytes_read != source.byte_length:
                        raise RemoteRangeSourceError(
                            "The remote genomic source returned a truncated body",
                            failure_kind="source_changed",
                            origin=lease.origin,
                            failure_class="source_mutated",
                        )
                    if pending:
                        payload = bytes(pending)
                        remaining = source.byte_length - (
                            bytes_written + len(payload)
                        )
                        await _run_snapshot_operation(
                            _write_managed_snapshot_batch,
                            snapshot,
                            snapshot_path,
                            payload,
                            remaining,
                        )
                        bytes_written += len(payload)
                    if bytes_written != source.byte_length:
                        raise RemoteRangeSourceError(
                            "The remote genomic source returned a truncated body",
                            failure_kind="source_changed",
                            origin=lease.origin,
                            failure_class="source_mutated",
                        )
                    await _run_snapshot_operation(
                        _finalize_managed_snapshot, snapshot
                    )
                    (
                        canonical_path,
                        local_identity,
                        probe,
                    ) = await _run_snapshot_operation(
                        _inspect_local_source, snapshot_path
                    )
                    try:
                        _require_expected_format(
                            probe,
                            source.format,
                            source_kind="remote",
                        )
                    except RemoteRangeSourceError as exc:
                        raise RemoteRangeSourceError(
                            "The remote genomic source changed format",
                            failure_kind="source_changed",
                            origin=lease.origin,
                            failure_class="source_mutated",
                        ) from exc
                    rtt_ms = max(0.0, (self._clock() - started) * 1000.0)
                    self._origin_control.release_success(
                        lease,
                        rtt_ms=rtt_ms,
                        protocol=_response_protocol(response),
                    )
                    return (
                        digest.hexdigest(),
                        canonical_path,
                        local_identity,
                    )
                except BaseException:
                    await _run_snapshot_operation(
                        _abort_managed_snapshot,
                        snapshot,
                        snapshot_path,
                    )
                    raise
            except asyncio.CancelledError:
                self._origin_control.release_failure(
                    lease, "cancelled", message="Request cancelled"
                )
                raise
            except httpx.TransportError as exc:
                failure_class = _effective_transport_failure_class(
                    exc, bytes_received=bytes_received
                )
                self._origin_control.release_failure(
                    lease,
                    failure_class,
                    message=str(exc) or type(exc).__name__,
                    is_connect_failure=False,
                )
                snap = self._origin_control.snapshot(lease.origin)
                raise RemoteRangeSourceError(
                    "The remote source could not be reached",
                    failure_kind="remote_unreachable",
                    retryable=failure_class
                    in ("transient_network", "network_offline", "rate_limited"),
                    origin=lease.origin,
                    origin_phase=snap.phase,
                    failure_class=failure_class,
                    retry_after_s=snap.retry_after_s,
                ) from exc
            except BaseException:
                if not lease.released:
                    self._origin_control.release_failure(lease, "permanent_protocol")
                raise
            finally:
                if response is not None:
                    await response.aclose()

    async def read_response(
        self,
        source_token: str,
        start: int,
        length: int,
        *,
        priority: RequestPriority = RequestPriority.CORE,
        track_key: str | None = None,
    ) -> RemoteRangeRead:
        if start < 0 or length < 1 or length > _MAX_READ_BYTES:
            raise RemoteRangeSourceError(
                f"Range reads require start >= 0 and length between 1 and {_MAX_READ_BYTES}"
            )
        source = await self._source_for_token(source_token)
        try:
            return await self._read_response_for_source(
                source,
                start,
                length,
                priority=priority,
                track_key=track_key,
            )
        finally:
            await self._release_source_read(source)

    async def _read_response_for_source(
        self,
        source: _AdmittedSource,
        start: int,
        length: int,
        *,
        priority: RequestPriority = RequestPriority.CORE,
        track_key: str | None = None,
    ) -> RemoteRangeRead:
        if start >= source.byte_length:
            raise RemoteRangeSourceError(
                "The requested byte range starts beyond the source",
                failure_kind="range_not_satisfiable",
            )
        bounded_length = min(length, source.byte_length - start)

        if source.canonical_path is not None:
            key = (source.source_key, source.generation_key, start, bounded_length)
            payload = await self._local_range_single_flight.run(
                key,
                lambda: self._fetch_local_range_with_ref(
                    source,
                    start=start,
                    length=bounded_length,
                ),
            )
        else:
            effective_track_key = track_key or source.provenance_id or source.source_key

            async def _fetch_remote_aligned(
                aligned_start: int, aligned_length: int
            ) -> bytes:
                return await self._fetch_remote_range_with_ref(
                    source,
                    start=aligned_start,
                    length=aligned_length,
                    priority=priority,
                    track_key=effective_track_key,
                )

            payload = await self._paged_store.read(
                source_key=source.source_key,
                generation_key=source.generation_key,
                byte_length=source.byte_length,
                start=start,
                length=bounded_length,
                fetch_range=_fetch_remote_aligned,
            )
        return RemoteRangeRead(
            payload=payload,
            start=start,
            end=start + len(payload) - 1,
            byte_length=source.byte_length,
            etag=source.etag,
            last_modified=source.last_modified,
        )

    async def _fetch_local_range_with_ref(
        self,
        source: _AdmittedSource,
        *,
        start: int,
        length: int,
    ) -> bytes:
        async with self._lock:
            source.read_limiter.active_reads += 1
        try:
            return await self._fetch_range(source, start=start, length=length)
        finally:
            await self._release_source_read(source)

    async def _fetch_remote_range_with_ref(
        self,
        source: _AdmittedSource,
        *,
        start: int,
        length: int,
        priority: RequestPriority,
        track_key: str,
    ) -> bytes:
        async with self._lock:
            source.read_limiter.active_reads += 1
        try:
            return await self._fetch_range(
                source,
                start=start,
                length=length,
                priority=priority,
                track_key=track_key,
            )
        finally:
            await self._release_source_read(source)

    async def _fetch_range(
        self,
        source: _AdmittedSource,
        *,
        start: int,
        length: int,
        priority: RequestPriority = RequestPriority.CORE,
        track_key: str | None = None,
    ) -> bytes:
        if source.canonical_path is not None:
            async with source.read_limiter.slots:
                identity, payload = await asyncio.to_thread(
                    _read_local_range, source.canonical_path, start, length
                )
                if identity != source.local_identity:
                    raise RemoteRangeSourceError(
                        "The local genomic source changed after admission",
                        failure_kind="source_changed",
                    )
                if len(payload) != length:
                    raise RemoteRangeSourceError(
                        "The local genomic source returned a truncated byte range",
                        failure_kind="source_changed",
                    )
                return payload

        if source.canonical_url is None:
            raise RemoteRangeSourceError("The indexed source locator is missing")
        effective_track_key = track_key or source.provenance_id or source.source_key
        source_identity = (source.source_key, source.generation_key)
        candidates = self._replica_router.ordered_candidates(
            source_identity,
            source.canonical_url,
            allowed_hosts=source.allowed_hosts,
            has_authorization=source.authorization is not None,
        )
        if not candidates:
            candidates = [source.canonical_url]

        first_error: RemoteRangeSourceError | None = None
        for candidate_url in candidates:
            is_primary = candidate_url == source.canonical_url
            binding = self._replica_router.get_binding(source_identity, candidate_url)
            if binding is None:
                if is_primary and source.probe_sha256 is None:
                    binding = ReplicaBinding(
                        url=source.canonical_url,
                        canonical_url=source.canonical_url,
                        origin=canonical_origin(source.canonical_url),
                        etag=source.etag,
                        last_modified=source.last_modified,
                        verified_at=self._clock(),
                        is_primary=True,
                    )
                    self._replica_router.record_verified(source_identity, binding)
                else:
                    try:
                        binding = await self._verify_replica_candidate(
                            source,
                            candidate_url,
                            is_primary=is_primary,
                            track_key=effective_track_key,
                        )
                    except RemoteRangeSourceError as exc:
                        if first_error is None:
                            first_error = exc
                        continue
                    if binding is None:
                        continue

            try:
                payload = await self._fetch_from_binding(
                    source,
                    binding,
                    start=start,
                    length=length,
                    priority=priority,
                    track_key=effective_track_key,
                )
            except RemoteRangeSourceError as exc:
                if exc.failure_kind == "source_changed":
                    if binding.is_primary:
                        await self._paged_store.invalidate_generation(
                            source.source_key, source.generation_key
                        )
                        raise
                    self._replica_router.record_rejected(
                        source_identity,
                        candidate_url,
                        str(exc),
                    )
                    if first_error is None:
                        first_error = exc
                    continue
                if not _is_failover_eligible_error(exc):
                    if binding.is_primary:
                        raise
                    self._replica_router.record_rejected(
                        source_identity,
                        candidate_url,
                        str(exc),
                    )
                    if first_error is None:
                        first_error = exc
                    continue
                if first_error is None:
                    first_error = exc
                continue

            if binding.is_primary:
                if self._replica_router.is_failed_over(source_identity):
                    self._replica_router.record_primary_recovery(source_identity)
            elif not self._replica_router.is_edge_cache_url(binding.url):
                self._replica_router.record_failover(source_identity)
            return payload

        if first_error is not None:
            if first_error.failure_kind == "source_changed":
                await self._paged_store.invalidate_generation(
                    source.source_key, source.generation_key
                )
            raise first_error
        raise RemoteRangeSourceError(
            "No verified remote replica could serve the requested byte range",
            failure_kind="remote_unreachable",
            retryable=True,
        )

    async def _verify_replica_candidate(
        self,
        source: _AdmittedSource,
        candidate_url: str,
        *,
        is_primary: bool,
        track_key: str,
    ) -> ReplicaBinding | None:
        source_identity = (source.source_key, source.generation_key)
        flight_key = (source.source_key, source.generation_key, candidate_url)

        async def _probe() -> ReplicaBinding | None:
            existing = self._replica_router.get_binding(source_identity, candidate_url)
            if existing is not None:
                return existing
            if source.probe_sha256 is None:
                return None
            candidate_allowed_hosts = self._allowed_hosts_for_candidate(
                candidate_url, source.allowed_hosts
            )
            try:
                destination = await self._validate_destination(
                    candidate_url, candidate_allowed_hosts
                )
                response, final_url = await self._fetch_bounded_range(
                    destination,
                    range_header=f"bytes=0-{_PROBE_BYTES - 1}",
                    allowed_hosts=candidate_allowed_hosts,
                    max_body_bytes=_PROBE_BYTES,
                    authorization=source.authorization if is_primary else None,
                    priority=RequestPriority.PROBE,
                    track_key=track_key,
                )
            except RemoteRangeSourceError as exc:
                if not _is_failover_eligible_error(exc):
                    self._replica_router.record_rejected(
                        source_identity, candidate_url, str(exc)
                    )
                    return None
                raise

            try:
                probe, total_length = await self._validated_partial_response(
                    response,
                    requested_start=0,
                    requested_length=_PROBE_BYTES,
                )
                detected = _require_expected_format(
                    probe, source.format, source_kind="remote"
                )
            except RemoteRangeSourceError as exc:
                self._replica_router.record_rejected(
                    source_identity, candidate_url, str(exc)
                )
                return None

            ok, mismatch_reason = verify_mirror_probe(
                expected_byte_length=source.byte_length,
                expected_probe_sha256=source.probe_sha256,
                expected_format=source.format,
                mirror_probe=probe,
                mirror_total_length=total_length,
                mirror_format=detected,
            )
            if not ok:
                self._replica_router.record_rejected(
                    source_identity,
                    candidate_url,
                    mismatch_reason or "Mirror content verification failed",
                )
                return None

            etag = _clean_header(response.headers.get("ETag"))
            last_modified = _clean_header(response.headers.get("Last-Modified"))
            if etag is None and last_modified is None:
                self._replica_router.record_rejected(
                    source_identity,
                    candidate_url,
                    "Mirror source has no ETag or Last-Modified validator",
                )
                return None

            binding = ReplicaBinding(
                url=candidate_url,
                canonical_url=final_url,
                origin=canonical_origin(final_url),
                etag=etag,
                last_modified=last_modified,
                verified_at=self._clock(),
                is_primary=is_primary,
            )
            self._replica_router.record_verified(source_identity, binding)
            return binding

        return await self._mirror_verify_flight.run(flight_key, _probe)

    async def _fetch_from_binding(
        self,
        source: _AdmittedSource,
        binding: ReplicaBinding,
        *,
        start: int,
        length: int,
        priority: RequestPriority,
        track_key: str,
    ) -> bytes:
        response, final_url = await self._fetch_bounded_range(
            binding.canonical_url,
            range_header=f"bytes={start}-{start + length - 1}",
            allowed_hosts=self._allowed_hosts_for_candidate(
                binding.url, source.allowed_hosts
            ),
            max_body_bytes=length,
            authorization=source.authorization if binding.is_primary else None,
            priority=priority,
            track_key=track_key,
        )
        if final_url != binding.canonical_url:
            raise RemoteRangeSourceError(
                "The remote genomic source redirect changed",
                failure_kind="source_changed",
                origin=response.origin,
                failure_class="source_mutated",
            )
        payload, total_length = await self._validated_partial_response(
            response,
            requested_start=start,
            requested_length=length,
        )
        if total_length != source.byte_length:
            raise RemoteRangeSourceError(
                "The remote genomic source length changed",
                failure_kind="source_changed",
                origin=response.origin,
                failure_class="source_mutated",
            )
        etag = _clean_header(response.headers.get("ETag"))
        last_modified = _clean_header(response.headers.get("Last-Modified"))
        if binding.etag and etag != binding.etag:
            raise RemoteRangeSourceError(
                "The remote genomic source validator changed",
                failure_kind="source_changed",
                origin=response.origin,
                failure_class="source_mutated",
            )
        if binding.last_modified and last_modified != binding.last_modified:
            raise RemoteRangeSourceError(
                "The remote genomic source validator changed",
                failure_kind="source_changed",
                origin=response.origin,
                failure_class="source_mutated",
            )
        return payload

    async def _source_for_token(self, token: str) -> _AdmittedSource:
        now = self._clock()
        async with self._lock:
            self._prune_expired_locked(now)
            source = self._sources.get(token)
            if source is None or source.expires_at <= now:
                raise RemoteRangeSourceError(
                    "The remote range grant is missing or expired",
                    failure_kind="grant_expired",
                    retryable=True,
                )
            self._sources.move_to_end(token)
            source.read_limiter.active_reads += 1
            return source

    @staticmethod
    def _grant_for_source(source: _AdmittedSource, now: float) -> RemoteRangeGrant:
        if source.canonical_url is not None:
            canonical_locator = source.canonical_url
            source_uri = source.canonical_url
        elif source.canonical_path is not None:
            canonical_locator = source.canonical_path
            source_uri = Path(source.canonical_path).as_uri()
        else:
            raise RemoteRangeSourceError("The indexed source locator is missing")
        return RemoteRangeGrant(
            source_uri=source_uri,
            source_token=source.token,
            canonical_url_hash=hashlib.sha256(canonical_locator.encode()).hexdigest(),
            format=source.format,
            byte_length=source.byte_length,
            accepts_ranges=True,
            etag=source.etag,
            last_modified=source.last_modified,
            expires_at=source.expires_at,
            expires_in_seconds=max(0, int(source.expires_at - now)),
            provenance_id=source.provenance_id,
        )

    async def _release_source_read(self, source: _AdmittedSource) -> None:
        async with self._lock:
            source.read_limiter.active_reads -= 1
            if source.read_limiter.active_reads == 0:
                retired = [
                    (path, snapshot_bytes)
                    for path, (
                        limiter,
                        snapshot_bytes,
                    ) in self._retired_snapshots.items()
                    if limiter is source.read_limiter
                ]
                for path, snapshot_bytes in retired:
                    _unlink_snapshot(path)
                    self._retired_snapshots.pop(path, None)
                    self._managed_snapshot_bytes -= snapshot_bytes
            self._remove_read_limiter_if_unused_locked(source)

    async def _reserve_managed_snapshot(self, expected_bytes: int) -> None:
        if expected_bytes > _MANAGED_SNAPSHOT_QUOTA_BYTES:
            raise RemoteRangeSourceError(
                "The remote genomic source exceeds the managed snapshot byte quota",
                failure_kind="snapshot_quota_exceeded",
            )
        async with self._lock:
            if (
                self._managed_snapshot_bytes + expected_bytes
                > _MANAGED_SNAPSHOT_QUOTA_BYTES
            ):
                raise RemoteRangeSourceError(
                    "The managed snapshot byte quota is currently exhausted",
                    failure_kind="snapshot_quota_exceeded",
                    retryable=True,
                )
            self._managed_snapshot_bytes += expected_bytes

    async def _release_managed_snapshot(self, expected_bytes: int) -> None:
        async with self._lock:
            self._managed_snapshot_bytes -= expected_bytes

    def _register_source_locked(self, source: _AdmittedSource, now: float) -> None:
        self._prune_expired_locked(now)
        identity = source.limiter_identity
        limiter = self._read_limiters.get(identity)
        if limiter is None:
            limiter = source.read_limiter
            self._read_limiters[identity] = limiter
        source.read_limiter = limiter
        limiter.grant_refs += 1
        self._sources[source.token] = source
        self._sources.move_to_end(source.token)
        while len(self._sources) > _MAX_TOKENS:
            expired_token = next(iter(self._sources))
            self._remove_source_locked(expired_token)

    def _remove_source_locked(self, token: str) -> None:
        source = self._sources.pop(token, None)
        if source is None:
            return
        if source.owned_snapshot_path is not None:
            if source.read_limiter.active_reads == 0:
                _unlink_snapshot(source.owned_snapshot_path)
                self._managed_snapshot_bytes -= source.owned_snapshot_bytes
            else:
                self._retired_snapshots[source.owned_snapshot_path] = (
                    source.read_limiter,
                    source.owned_snapshot_bytes,
                )
            source.owned_snapshot_path = None
        source.read_limiter.grant_refs -= 1
        if source.read_limiter.grant_refs == 0:
            self._replica_router.evict_source(
                (source.source_key, source.generation_key)
            )
        self._remove_read_limiter_if_unused_locked(source)

    def _remove_read_limiter_if_unused_locked(self, source: _AdmittedSource) -> None:
        limiter = source.read_limiter
        if limiter.grant_refs > 0 or limiter.active_reads > 0:
            return
        identity = source.limiter_identity
        if self._read_limiters.get(identity) is limiter:
            self._read_limiters.pop(identity, None)

    def _allowed_hosts_for_candidate(
        self,
        candidate_url: str,
        allowed_hosts: frozenset[str] | None,
    ) -> frozenset[str] | None:
        if allowed_hosts is None:
            return None
        edge_host = self._replica_router.edge_cache_host
        if edge_host and self._replica_router.is_edge_cache_url(candidate_url):
            return allowed_hosts | frozenset({edge_host})
        return allowed_hosts

    def _http_boundary(
        self, allowed_hosts: frozenset[str] | None
    ) -> PublicHttpBoundary:
        return PublicHttpBoundary(
            self._client,
            resolver=self._resolver,
            allowed_hosts=allowed_hosts,
            allowlist_error="The remote source host is not approved for indexed genomic data",
            network_backend=self._network_backend,
            origin_pool=self._origin_pool,
        )

    async def _validate_destination(
        self, raw_url: str, allowed_hosts: frozenset[str] | None
    ) -> ValidatedPublicDestination:
        try:
            return await self._http_boundary(allowed_hosts).validate_destination(raw_url)
        except PublicHttpBoundaryError as exc:
            raise _translate_boundary_error(exc) from exc

    async def _open_public_get(
        self,
        source_url: str | ValidatedPublicDestination,
        *,
        allowed_hosts: frozenset[str] | None,
        range_header: str | None = None,
        authorization: _RemoteAuthorizationContext | None = None,
        connect_s: float = 3.5,
        ttfb_s: float = 6.0,
        idle_read_s: float = 5.0,
        total_s: float = 20.0,
    ) -> tuple[httpx.Response, str]:
        boundary = self._http_boundary(allowed_hosts)
        base_headers = {
            "Accept": "application/octet-stream",
            "Accept-Encoding": "identity",
            "User-Agent": "DNAForge/remote-range",
        }
        timeout = httpx.Timeout(
            timeout=total_s,
            connect=min(connect_s, total_s),
            read=min(ttfb_s, total_s),
            write=min(connect_s, total_s),
            pool=min(connect_s, total_s),
        )
        return await boundary.open_get(
            source_url,
            headers_factory=lambda destination: self._authorized_headers(
                authorization,
                destination.canonical_url,
                base_headers,
            ),
            range_header=range_header,
            allow_cross_origin_redirects=True,
            accept="application/octet-stream",
            user_agent="DNAForge/remote-range",
            timeout=timeout,
            idle_read_s=idle_read_s,
            total_s=total_s,
            on_stale_retry=self._origin_control.record_stale_socket_retry,
        )

    async def _fetch_bounded_range(
        self,
        source_url: str | ValidatedPublicDestination,
        *,
        range_header: str,
        allowed_hosts: frozenset[str] | None,
        max_body_bytes: int,
        authorization: _RemoteAuthorizationContext | None = None,
        priority: RequestPriority = RequestPriority.CORE,
        track_key: str = "default",
    ) -> tuple[_BoundedHttpResponse, str]:
        raw_url = (
            source_url.canonical_url
            if isinstance(source_url, ValidatedPublicDestination)
            else source_url
        )
        target_origin = canonical_origin(raw_url)
        try:
            lease = await self._origin_control.acquire(
                target_origin,
                priority=priority,
                track_key=track_key,
            )
        except OriginUnavailableError as exc:
            raise _origin_unavailable_to_range_error(exc) from exc

        started = self._clock()
        watchdogs = lease.watchdogs
        response: httpx.Response | None = None
        bytes_received = False
        try:
            response, canonical_url = await self._open_public_get(
                source_url,
                allowed_hosts=allowed_hosts,
                range_header=range_header,
                authorization=authorization,
                connect_s=watchdogs.connect_s,
                ttfb_s=watchdogs.ttfb_s,
                idle_read_s=watchdogs.idle_read_s,
                total_s=watchdogs.total_s,
            )
            bytes_received = True
            content = await _read_bounded_response_body(
                response, max_body_bytes=max_body_bytes
            )
            if response.status_code == 206:
                rtt_ms = max(0.0, (self._clock() - started) * 1000.0)
                self._origin_control.release_success(
                    lease,
                    rtt_ms=rtt_ms,
                    protocol=_response_protocol(response),
                )
                return (
                    _BoundedHttpResponse(
                        status_code=response.status_code,
                        headers=response.headers,
                        content=content,
                        origin=lease.origin,
                    ),
                    canonical_url,
                )
            failure_class, retry_after_s = classify_http_status(
                response.status_code,
                retry_after=response.headers.get("Retry-After"),
            )
            self._origin_control.release_failure(
                lease,
                failure_class,
                message=_remote_http_failure_message(response.status_code),
                retry_after_s=retry_after_s,
            )
            snap = self._origin_control.snapshot(lease.origin)
            return (
                _BoundedHttpResponse(
                    status_code=response.status_code,
                    headers=response.headers,
                    content=content,
                    origin=lease.origin,
                    origin_phase=snap.phase,
                    failure_class=failure_class,
                    retry_after_s=(
                        retry_after_s
                        if retry_after_s is not None
                        else snap.retry_after_s
                    ),
                ),
                canonical_url,
            )
        except asyncio.CancelledError:
            self._origin_control.release_failure(
                lease, "cancelled", message="Request cancelled"
            )
            raise
        except PublicHttpBoundaryError as exc:
            failure_class = _classify_boundary_error(exc)
            self._origin_control.release_failure(
                lease,
                failure_class,
                message=str(exc),
                is_connect_failure=(failure_class == "transient_network"),
            )
            snap = self._origin_control.snapshot(lease.origin)
            raise _translate_boundary_error(
                exc,
                origin=lease.origin,
                origin_phase=snap.phase,
                failure_class=failure_class,
                retry_after_s=snap.retry_after_s,
            ) from exc
        except httpx.TransportError as exc:
            failure_class = _effective_transport_failure_class(
                exc, bytes_received=bytes_received
            )
            self._origin_control.release_failure(
                lease,
                failure_class,
                message=str(exc) or type(exc).__name__,
                is_connect_failure=(
                    not bytes_received and _is_connect_transport_error(exc)
                ),
            )
            snap = self._origin_control.snapshot(lease.origin)
            raise RemoteRangeSourceError(
                "The remote source could not be reached",
                failure_kind="remote_unreachable",
                retryable=failure_class
                in ("transient_network", "network_offline", "rate_limited"),
                origin=lease.origin,
                origin_phase=snap.phase,
                failure_class=failure_class,
                retry_after_s=snap.retry_after_s,
            ) from exc
        except BaseException:
            if not lease.released:
                self._origin_control.release_failure(lease, "permanent_protocol")
            raise
        finally:
            if response is not None:
                await response.aclose()

    def _authorized_headers(
        self,
        authorization: _RemoteAuthorizationContext | None,
        canonical_url: str,
        headers: dict[str, str],
    ) -> dict[str, str]:
        if authorization is None:
            return headers
        if (
            authorization.initial_origin is not None
            and _url_origin(canonical_url) != authorization.initial_origin
        ):
            raise RemoteRangeSourceError(
                "An authenticated genomic source may not redirect to another origin.",
                failure_kind="credential_redirect_forbidden",
            )
        authorized = dict(headers)
        if authorization.requester_pays:
            authorized["x-amz-request-payer"] = "requester"
        if authorization.billing_project:
            authorized["x-goog-user-project"] = authorization.billing_project
        if authorization.auth_ref is None:
            return authorized
        try:
            return self._credential_broker.authorize(
                auth_ref=authorization.auth_ref,
                audience=authorization.audience,
                url=canonical_url,
                headers=authorized,
                aws_region=authorization.aws_region,
            )
        except CredentialBrokerError as exc:
            raise RemoteRangeSourceError(
                str(exc), failure_kind=exc.failure_kind
            ) from exc

    @staticmethod
    async def _validated_partial_response(
        response: _BoundedHttpResponse,
        *,
        requested_start: int,
        requested_length: int,
    ) -> tuple[bytes, int]:
        if response.status_code != 206:
            failure_kind = (
                "range_unsupported"
                if response.status_code == 200
                else "remote_http_error"
            )
            raise RemoteRangeSourceError(
                _remote_http_failure_message(response.status_code),
                failure_kind=failure_kind,
                retryable=_is_retryable_remote_http_status(response.status_code),
                status_code=response.status_code,
                origin=response.origin,
                origin_phase=response.origin_phase,
                failure_class=response.failure_class,
                retry_after_s=response.retry_after_s,
            )
        match = _CONTENT_RANGE_RE.match(response.headers.get("Content-Range", ""))
        if match is None:
            raise RemoteRangeSourceError(
                "The remote source returned an invalid Content-Range"
            )
        actual_start, actual_end, total_length = (
            int(value) for value in match.groups()
        )
        expected_end = requested_start + requested_length - 1
        actual_length = actual_end - actual_start + 1
        if (
            actual_start != requested_start
            or actual_end > expected_end
            or actual_end < actual_start
            or total_length <= actual_end
            or (actual_end != expected_end and actual_end != total_length - 1)
        ):
            raise RemoteRangeSourceError(
                "The remote source returned the wrong byte range"
            )
        payload = response.content
        if len(payload) != actual_length:
            raise RemoteRangeSourceError(
                "The remote source returned a truncated byte range"
            )
        return payload, total_length

    def _prune_expired_locked(self, now: float) -> None:
        for token, source in list(self._sources.items()):
            if source.expires_at <= now and source.read_limiter.active_reads == 0:
                self._remove_source_locked(token)


def _clean_header(value: str | None) -> str | None:
    clean = (value or "").strip()
    return clean or None


def _response_protocol(response: httpx.Response) -> str | None:
    version = getattr(response, "http_version", None)
    if not isinstance(version, str) or not version:
        return None
    if version.startswith("HTTP/2"):
        return "h2"
    if version.startswith("HTTP/1"):
        return "h1"
    return version


def _is_connect_transport_error(exc: httpx.TransportError) -> bool:
    current: BaseException | None = exc
    for _ in range(8):
        if isinstance(
            current,
            (
                httpx.ConnectTimeout,
                httpx.ConnectError,
                httpcore.ConnectTimeout,
                httpcore.ConnectError,
            ),
        ):
            return True
        current = current.__cause__ or current.__context__
        if current is None:
            break
    return False


def _effective_transport_failure_class(
    exc: httpx.TransportError, *, bytes_received: bool
) -> OriginFailureClass:
    failure_class = classify_transport_exception(exc, bytes_received=bytes_received)
    if failure_class == "stale_socket":
        return "transient_network"
    return failure_class


def _classify_boundary_error(exc: PublicHttpBoundaryError) -> OriginFailureClass:
    cause = exc.__cause__
    if isinstance(cause, (socket.gaierror, OSError)):
        return classify_transport_exception(cause, bytes_received=False)
    return "permanent_protocol"


def _origin_unavailable_to_range_error(
    exc: OriginUnavailableError,
) -> RemoteRangeSourceError:
    if exc.phase == "offline":
        failure_kind = "origin_offline"
    elif exc.phase == "rate_limited":
        failure_kind = "origin_rate_limited"
    else:
        failure_kind = "remote_unreachable"
    return RemoteRangeSourceError(
        str(exc),
        failure_kind=failure_kind,
        retryable=True,
        status_code=exc.status_code,
        origin=exc.origin,
        origin_phase=exc.phase,
        failure_class=exc.failure_class,
        retry_after_s=exc.retry_after_s,
    )


def _is_retryable_remote_http_status(status_code: int) -> bool:
    return status_code in {408, 425, 429} or status_code >= 500


def _translate_boundary_error(
    exc: PublicHttpBoundaryError,
    *,
    origin: str | None = None,
    origin_phase: str | None = None,
    failure_class: OriginFailureClass | None = None,
    retry_after_s: float | None = None,
) -> RemoteRangeSourceError:
    cause = exc.__cause__
    if isinstance(cause, socket.gaierror):
        return RemoteRangeSourceError(
            str(exc),
            failure_kind="remote_unreachable",
            retryable=_is_retryable_dns_error(cause),
            origin=origin,
            origin_phase=origin_phase,
            failure_class=failure_class or classify_transport_exception(cause),
            retry_after_s=retry_after_s,
        )
    if isinstance(cause, OSError):
        return RemoteRangeSourceError(
            str(exc),
            failure_kind="remote_unreachable",
            retryable=True,
            origin=origin,
            origin_phase=origin_phase,
            failure_class=failure_class or classify_transport_exception(cause),
            retry_after_s=retry_after_s,
        )
    if str(exc) == "The remote source host could not be resolved":
        return RemoteRangeSourceError(
            str(exc),
            failure_kind="remote_unreachable",
            retryable=False,
            origin=origin,
            origin_phase=origin_phase,
            failure_class=failure_class or "permanent_protocol",
            retry_after_s=retry_after_s,
        )
    return RemoteRangeSourceError(
        str(exc),
        origin=origin,
        origin_phase=origin_phase,
        failure_class=failure_class,
        retry_after_s=retry_after_s,
    )


def _is_retryable_dns_error(error: socket.gaierror) -> bool:
    return error.errno == socket.EAI_AGAIN


def _is_retryable_transport_error(error: httpx.TransportError) -> bool:
    current: BaseException | None = error
    for _ in range(8):
        if isinstance(current, ssl.SSLCertVerificationError):
            return False
        message = str(current).casefold()
        if (
            "certificate_verify_failed" in message
            or "certificate verify failed" in message
        ):
            return False
        current = current.__cause__ or current.__context__
        if current is None:
            break
    return True


def _remote_http_failure_message(status_code: int) -> str:
    if status_code == 200:
        return "The remote source does not support byte ranges (HTTP 200)"
    if status_code == 404:
        return "The remote track file was not found (HTTP 404)"
    if status_code == 410:
        return "The remote track file is no longer available (HTTP 410)"
    if status_code in {401, 403}:
        return f"The remote track file did not allow access (HTTP {status_code})"
    return f"The remote track request failed (HTTP {status_code})"


def _require_expected_format(
    probe: bytes,
    expected_format: RemoteIndexedFormat,
    *,
    source_kind: Literal["local", "remote"],
) -> RemoteIndexedFormat:
    """Validate the declared indexed-container family before issuing a grant.

    BAM, VCF, BCF, TBI, CRAI, and CSI files emitted by htslib are gzip/BGZF containers, so
    their inner magic is not necessarily visible in the first range. The
    alignment-header admission that consumes these grants remains the paired
    format/index authority; this boundary proves the container family, stable
    validators, and safe range behavior before htslib sees a URL.
    """

    detected_bbi = (
        _MAGIC_FORMAT.get(int.from_bytes(probe[:4], "little"))
        if len(probe) >= 4
        else None
    )
    if expected_format in {"bigwig", "bigbed"}:
        if detected_bbi is None:
            raise RemoteRangeSourceError(
                f"The {source_kind} source is not a BigWig or BigBed file"
            )
        if detected_bbi != expected_format:
            raise RemoteRangeSourceError(
                f"The {source_kind} source is {detected_bbi}, not the expected {expected_format}"
            )
        return detected_bbi

    matches = {
        "bam": _is_bgzf_probe(probe),
        "cram": probe.startswith(b"CRAM"),
        "bai": probe.startswith(b"BAI\x01"),
        "crai": _is_gzip_probe(probe) or _is_plain_crai_probe(probe),
        "csi": probe.startswith(b"CSI\x01") or _is_bgzf_probe(probe),
        "vcf": _is_bgzf_probe(probe),
        "bcf": _is_bgzf_probe(probe),
        "tbi": _is_bgzf_probe(probe),
    }[expected_format]
    if not matches:
        raise RemoteRangeSourceError(
            f"The {source_kind} source does not match the expected {expected_format} container"
        )
    return expected_format


def _is_gzip_probe(probe: bytes) -> bool:
    return len(probe) >= 3 and probe[:3] == b"\x1f\x8b\x08"


def _is_bgzf_probe(probe: bytes) -> bool:
    if len(probe) < 18 or not _is_gzip_probe(probe) or probe[3] & 0x04 == 0:
        return False
    extra_length = int.from_bytes(probe[10:12], "little")
    extra_end = 12 + extra_length
    if extra_end > len(probe):
        return False
    offset = 12
    while offset + 4 <= extra_end:
        subfield_id = probe[offset : offset + 2]
        subfield_length = int.from_bytes(probe[offset + 2 : offset + 4], "little")
        offset += 4
        if offset + subfield_length > extra_end:
            return False
        if subfield_id == b"BC" and subfield_length == 2:
            return True
        offset += subfield_length
    return False


def _is_plain_crai_probe(probe: bytes) -> bool:
    try:
        prefix = probe.decode("ascii").lstrip()
    except UnicodeDecodeError:
        return False
    first_field = prefix.split("\t", 1)[0]
    return first_field.removeprefix("-").isdigit()


def _remote_cache_identity(
    *,
    canonical_url: str,
    format: RemoteIndexedFormat,
    byte_length: int,
    etag: str | None,
    last_modified: str | None,
) -> tuple[str, str]:
    source_key = _identity_digest("remote-url-v1", canonical_url)
    generation_key = _identity_digest(
        "remote-generation-v1",
        format,
        byte_length,
        etag or "",
        last_modified or "",
    )
    return source_key, generation_key


def _local_cache_identity(
    *,
    canonical_path: str,
    format: RemoteIndexedFormat,
    identity: tuple[int, int, int, int, int],
) -> tuple[str, str]:
    source_key = _identity_digest("local-path-v1", canonical_path)
    generation_key = _identity_digest("local-generation-v1", format, *identity)
    return source_key, generation_key


def _identity_digest(contract: str, *parts: str | int) -> str:
    encoded = json.dumps([contract, *parts], ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()


def _url_origin(raw_url: str) -> str:
    parsed = urlsplit(raw_url)
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    return f"{parsed.scheme}://{parsed.hostname.casefold() if parsed.hostname else ''}:{port}"


async def _read_bounded_response_body(
    response: httpx.Response, *, max_body_bytes: int
) -> bytes:
    if response.status_code != 206:
        return b""
    content_encoding = (
        response.headers.get("Content-Encoding") or "identity"
    ).casefold()
    if content_encoding != "identity":
        raise RemoteRangeSourceError(
            "The remote source may not compress indexed byte-range responses"
        )
    declared_length = response.headers.get("Content-Length")
    if declared_length is not None:
        try:
            parsed_length = int(declared_length)
        except ValueError as exc:
            raise RemoteRangeSourceError(
                "The remote source returned an invalid Content-Length"
            ) from exc
        if parsed_length < 0 or parsed_length > max_body_bytes:
            raise RemoteRangeSourceError(
                "The remote source returned more data than the requested byte range"
            )

    if response.is_stream_consumed:
        if len(response.content) > max_body_bytes:
            raise RemoteRangeSourceError(
                "The remote source returned more data than the requested byte range"
            )
        return response.content

    payload = bytearray()
    async for chunk in response.aiter_raw():
        if len(payload) + len(chunk) > max_body_bytes:
            raise RemoteRangeSourceError(
                "The remote source returned more data than the requested byte range"
            )
        payload.extend(chunk)
    return bytes(payload)


async def _run_snapshot_operation(operation: Callable[..., _T], *args: object) -> _T:
    """Run one file operation off-loop and settle it before cancellation."""

    task = asyncio.create_task(asyncio.to_thread(operation, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            await task
        except BaseException:
            pass
        raise


async def _create_managed_snapshot_off_loop(
    directory: str,
    expected_bytes: int,
    format_id: RemoteIndexedFormat,
) -> tuple[BinaryIO, str]:
    """Create a snapshot off-loop without losing ownership on cancellation."""

    task = asyncio.create_task(
        asyncio.to_thread(
            _create_managed_snapshot,
            directory,
            expected_bytes,
            format_id,
        )
    )
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            snapshot, snapshot_path = await task
        except BaseException:
            pass
        else:
            await _run_snapshot_operation(
                _abort_managed_snapshot, snapshot, snapshot_path
            )
        raise


def _managed_snapshot_directory() -> str:
    return tempfile.gettempdir()


def _snapshot_free_bytes(directory: str) -> int:
    try:
        if sys.platform == "darwin":
            return _snapshot_macos_capacity(directory, int(time.monotonic()))
        return read_storage_capacity(directory, purpose="important").available_bytes
    except OSError as exc:
        raise RemoteRangeSourceError(
            "The managed snapshot available capacity is unknown",
            failure_kind="snapshot_storage_unavailable",
            retryable=True,
        ) from exc


@lru_cache(maxsize=16)
def _snapshot_macos_capacity(directory: str, second: int) -> int:
    return read_storage_capacity(directory, purpose="important").available_bytes


def _require_managed_snapshot_free_space(
    directory: str, bytes_still_required: int
) -> None:
    required = bytes_still_required + _MIN_MANAGED_SNAPSHOT_FREE_BYTES
    if _snapshot_free_bytes(directory) < required:
        raise RemoteRangeSourceError(
            "The managed snapshot does not have enough free space",
            failure_kind="snapshot_storage_unavailable",
            retryable=True,
        )


def _create_managed_snapshot(
    directory: str,
    expected_bytes: int,
    format_id: RemoteIndexedFormat,
) -> tuple[BinaryIO, str]:
    _require_managed_snapshot_free_space(directory, expected_bytes)
    try:
        descriptor, snapshot_path = tempfile.mkstemp(
            dir=directory,
            prefix="dnaforge-remote-range-",
            suffix=f".{format_id}",
        )
    except OSError as exc:
        raise RemoteRangeSourceError(
            "The managed snapshot could not be created",
            failure_kind="snapshot_storage_unavailable",
            retryable=True,
        ) from exc
    try:
        return os.fdopen(descriptor, "wb", buffering=0), snapshot_path
    except BaseException:
        try:
            os.close(descriptor)
        except OSError:
            pass
        _unlink_snapshot(snapshot_path)
        raise


def _write_managed_snapshot_batch(
    snapshot: BinaryIO,
    snapshot_path: str,
    payload: bytes,
    remaining_after_write: int,
) -> None:
    if remaining_after_write < 0:
        raise RemoteRangeSourceError(
            "The remote genomic source length changed",
            failure_kind="source_changed",
        )
    directory = str(Path(snapshot_path).parent)
    _require_managed_snapshot_free_space(
        directory, len(payload) + remaining_after_write
    )
    try:
        written = snapshot.write(payload)
    except OSError as exc:
        raise RemoteRangeSourceError(
            "The managed snapshot could not be written",
            failure_kind="snapshot_storage_unavailable",
            retryable=True,
        ) from exc
    if written != len(payload):
        raise RemoteRangeSourceError(
            "The managed snapshot could not be written completely",
            failure_kind="snapshot_storage_unavailable",
            retryable=True,
        )
    _require_managed_snapshot_free_space(directory, remaining_after_write)


def _finalize_managed_snapshot(snapshot: BinaryIO) -> None:
    try:
        snapshot.flush()
        os.fsync(snapshot.fileno())
        snapshot.close()
    except OSError as exc:
        try:
            snapshot.close()
        except OSError:
            pass
        raise RemoteRangeSourceError(
            "The managed snapshot could not be finalized",
            failure_kind="snapshot_storage_unavailable",
            retryable=True,
        ) from exc


def _abort_managed_snapshot(snapshot: BinaryIO, snapshot_path: str) -> None:
    try:
        snapshot.close()
    except OSError:
        pass
    _unlink_snapshot(snapshot_path)


def _inspect_local_source(
    source_path: str,
) -> tuple[str, tuple[int, int, int, int, int], bytes]:
    try:
        canonical_path = os.path.realpath(os.path.abspath(source_path))
        before = os.stat(canonical_path)
    except (OSError, ValueError) as exc:
        raise RemoteRangeSourceError(
            "The selected local genomic source could not be opened"
        ) from exc
    if not stat_module.S_ISREG(before.st_mode):
        raise RemoteRangeSourceError(
            "The selected local genomic source is not a regular file"
        )
    try:
        with open(canonical_path, "rb", buffering=0) as handle:
            opened = os.fstat(handle.fileno())
            probe = handle.read(_PROBE_BYTES)
        after = os.stat(canonical_path)
    except OSError as exc:
        raise RemoteRangeSourceError(
            "The selected local genomic source could not be read"
        ) from exc
    before_identity = _local_identity(before)
    opened_identity = _local_identity(opened)
    after_identity = _local_identity(after)
    if before_identity != opened_identity or opened_identity != after_identity:
        raise RemoteRangeSourceError(
            "The local genomic source changed during admission"
        )
    return canonical_path, after_identity, probe


def _read_local_range(
    canonical_path: str, start: int, length: int
) -> tuple[tuple[int, int, int, int, int], bytes]:
    try:
        before = os.stat(canonical_path)
        if not stat_module.S_ISREG(before.st_mode):
            raise RemoteRangeSourceError(
                "The local genomic source is no longer a regular file"
            )
        with open(canonical_path, "rb", buffering=0) as handle:
            opened_before = os.fstat(handle.fileno())
            handle.seek(start)
            payload = handle.read(length)
            opened_after = os.fstat(handle.fileno())
        after = os.stat(canonical_path)
    except RemoteRangeSourceError:
        raise
    except OSError as exc:
        raise RemoteRangeSourceError(
            "The local genomic source could not be read"
        ) from exc
    before_identity = _local_identity(before)
    opened_before_identity = _local_identity(opened_before)
    opened_after_identity = _local_identity(opened_after)
    after_identity = _local_identity(after)
    if (
        before_identity != opened_before_identity
        or opened_before_identity != opened_after_identity
        or opened_after_identity != after_identity
    ):
        raise RemoteRangeSourceError(
            "The local genomic source changed during the range read"
        )
    return after_identity, payload


def _unlink_snapshot(snapshot_path: str) -> None:
    """Remove one service-owned immutable snapshot without masking its caller."""

    try:
        Path(snapshot_path).unlink(missing_ok=True)
    except OSError:
        pass


def _is_failover_eligible_error(exc: RemoteRangeSourceError) -> bool:
    if not exc.retryable:
        return False
    if exc.failure_class in (
        "permanent_protocol",
        "auth_required",
        "source_mutated",
        "network_offline",
        "cancelled",
    ):
        return False
    if exc.failure_kind in (
        "source_changed",
        "grant_expired",
        "range_not_satisfiable",
        "source_invalid",
    ):
        return False
    return True


def _local_identity(metadata: os.stat_result) -> tuple[int, int, int, int, int]:
    return (
        metadata.st_size,
        metadata.st_mtime_ns,
        metadata.st_ctime_ns,
        metadata.st_dev,
        metadata.st_ino,
    )

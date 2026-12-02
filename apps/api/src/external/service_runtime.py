from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Protocol, TypeVar

import httpx

from ..control_plane.store import ControlPlaneStore
from .async_single_flight import AsyncSingleFlight
from .contract import ExternalProvider, FetchOptions
from .persistent_track_cache import PersistentTrackCache
from .providers.ucsc import UcscRegionResult
from .public_http import PublicHttpBoundary
from .remote_range import RemoteRangeService
from .resilience import _CircuitBreaker, _TokenBucket

OperationResult = TypeVar("OperationResult")


class ExternalServiceRuntime(Protocol):
    @property
    def store(self) -> ControlPlaneStore: ...

    @property
    def client(self) -> httpx.AsyncClient: ...

    @property
    def public_http(self) -> PublicHttpBoundary: ...

    @property
    def providers(self) -> dict[str, ExternalProvider]: ...

    @property
    def remote_range(self) -> RemoteRangeService: ...

    @property
    def persistent_track_cache(self) -> PersistentTrackCache | None: ...

    @property
    def ucsc_snapshot_single_flight(
        self,
    ) -> AsyncSingleFlight[str, UcscRegionResult]: ...

    def bucket_for(self, origin: str) -> _TokenBucket: ...

    def breaker_for(self, origin: str) -> _CircuitBreaker: ...

    def check_capabilities(
        self,
        provider: ExternalProvider,
        granted: list[str],
    ) -> None: ...

    def check_required_capabilities(
        self,
        required_capabilities: list[str],
        granted: list[str],
    ) -> None: ...

    def run_through_resilience(
        self,
        provider: ExternalProvider,
        opts: FetchOptions,
        operation: Callable[[], Awaitable[OperationResult]],
    ) -> Awaitable[OperationResult]: ...

    def log_thin_call(
        self,
        *,
        provider: ExternalProvider | None,
        endpoint: str,
        granted: list[str],
        workspace_id: str | None,
        latency_ms: int,
        status_code: int | None = None,
        exc: Exception | None = None,
        provider_id: str | None = None,
        required_capabilities: list[str] | None = None,
        bytes_received: int | None = None,
        method: str = "GET",
    ) -> None: ...

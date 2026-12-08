from __future__ import annotations

from typing import Literal

from fastapi import Header, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field

from ...external.origin_control import OriginHealthSnapshot
from ...external.paged_block_store import PagedStoreStats
from ...external.replica_router import ReplicaStats
from .common import _enforce_session, _service_or_raise
from .errors import ExternalAPIRouter

router = ExternalAPIRouter(prefix="/origins")


class OriginHealthModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    origin: str
    origin_class: str
    phase: str
    protocol: str | None = None
    concurrency_limit: int
    active_requests: int
    queued_requests: int
    consecutive_failures: int
    retry_after_s: float | None = None
    last_failure_class: str | None = None
    last_failure_message: str | None = None
    ewma_rtt_ms: float | None = None
    total_requests: int
    total_failures: int
    stale_socket_retries: int
    circuit_open_count: int


class PagedCacheStatsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pinned_bytes: int
    data_bytes: int
    pinned_pages: int
    data_pages: int
    l1_hits: int
    l2_hits: int
    upstream_fetches: int
    upstream_bytes: int
    coalesced_pages: int


class ReplicaStatsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    failovers: int
    verified_mirrors: int
    rejected_mirrors: int
    primary_recoveries: int


class OriginHealthResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    origins: list[OriginHealthModel]
    paged_cache: PagedCacheStatsModel
    replicas: ReplicaStatsModel


class OriginResetRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    origin: str | None = Field(default=None, max_length=2048)


class OriginLifecycleRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: Literal["suspend", "wake", "online", "offline", "network_changed"]


class OriginLifecycleResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: Literal["suspend", "wake", "online", "offline", "network_changed"]
    origins: list[OriginHealthModel]


def _serialize_origin(snapshot: OriginHealthSnapshot) -> OriginHealthModel:
    return OriginHealthModel(**snapshot.to_dict())


def _serialize_paged_cache(stats: PagedStoreStats) -> PagedCacheStatsModel:
    return PagedCacheStatsModel(
        pinned_bytes=stats.pinned_bytes,
        data_bytes=stats.data_bytes,
        pinned_pages=stats.pinned_pages,
        data_pages=stats.data_pages,
        l1_hits=stats.l1_hits,
        l2_hits=stats.l2_hits,
        upstream_fetches=stats.upstream_fetches,
        upstream_bytes=stats.upstream_bytes,
        coalesced_pages=stats.coalesced_pages,
    )


def _serialize_replicas(stats: ReplicaStats) -> ReplicaStatsModel:
    return ReplicaStatsModel(
        failovers=stats.failovers,
        verified_mirrors=stats.verified_mirrors,
        rejected_mirrors=stats.rejected_mirrors,
        primary_recoveries=stats.primary_recoveries,
    )


@router.get(
    "/health",
    response_model=OriginHealthResponseModel,
    summary="Return remote origin transport health and paged block cache statistics",
)
async def get_origin_health(
    origin: str | None = Query(default=None, max_length=2048),
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> OriginHealthResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    try:
        snapshots = service.origin_health_snapshots(origin)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"error": "invalid_origin", "message": str(exc)},
        ) from exc
    return OriginHealthResponseModel(
        origins=[_serialize_origin(snapshot) for snapshot in snapshots],
        paged_cache=_serialize_paged_cache(service.paged_cache_stats()),
        replicas=_serialize_replicas(service.replica_stats()),
    )


@router.post(
    "/reset",
    response_model=OriginHealthResponseModel,
    summary="Flush pooled connections and reset circuit cooldowns for one or all origins",
)
async def reset_remote_origins(
    body: OriginResetRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> OriginHealthResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    try:
        snapshots = await service.reset_remote_origin(body.origin)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"error": "invalid_origin", "message": str(exc)},
        ) from exc
    return OriginHealthResponseModel(
        origins=[_serialize_origin(snapshot) for snapshot in snapshots],
        paged_cache=_serialize_paged_cache(service.paged_cache_stats()),
        replicas=_serialize_replicas(service.replica_stats()),
    )


@router.post(
    "/lifecycle",
    response_model=OriginLifecycleResponseModel,
    summary="Notify remote origin transport of host power or network transitions",
)
async def notify_origin_lifecycle(
    body: OriginLifecycleRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> OriginLifecycleResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    snapshots = await service.notify_remote_origin_lifecycle(body.event)
    return OriginLifecycleResponseModel(
        event=body.event,
        origins=[_serialize_origin(snapshot) for snapshot in snapshots],
    )

from __future__ import annotations

from typing import Any, Literal

from fastapi import Header, HTTPException, status
from pydantic import BaseModel, Field

from ...external.contract import Capability
from ...external.service import FetchRequest
from .common import (
    ExternalResourceModel,
    _effective_external_capabilities,
    _enforce_session,
    _enforce_session_grant_capabilities,
    _row_to_model,
    _service_or_raise,
)
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class FetchBindingSpec(BaseModel):
    source_kind: Literal["sequence", "feature", "project"] = Field(...)
    source_uri: str = Field(
        ...,
        min_length=1,
        max_length=2000,
        description="waypoint:// URI for the workspace artifact",
    )
    relationship: str = Field(
        ...,
        min_length=1,
        max_length=100,
        description="'derived_from' | 'has_structure' | 'has_homolog' | ...",
    )
    evidence: Literal["asserted", "inferred", "predicted"] = Field(...)


class FetchRequestModel(BaseModel):
    provider: str = Field(
        ...,
        min_length=1,
        max_length=64,
        description="provider id, e.g. 'uniprot'",
    )
    external_id: str = Field(
        ...,
        min_length=1,
        max_length=200,
        description="raw provider-specific id (e.g. 'P00875')",
    )
    workspace_id: str | None = Field(
        None,
        max_length=200,
        description=(
            "workspace context for fetch_log + binding scoping; omit for system/indexer fetches"
        ),
    )
    granted_capabilities: list[str] = Field(
        default_factory=list,
        description=(
            "caller's granted capability scopes; must intersect provider's declared scopes"
        ),
    )
    bind_to: FetchBindingSpec | None = Field(
        None,
        description="optional workspace binding to create alongside the fetch",
    )


class FetchResponseModel(BaseModel):
    external_resource_id: str
    provider: str
    external_id: str
    cache_hit: bool
    license: str | None
    attribution: str | None
    metadata: dict[str, Any]
    xref_count: int
    binding_id: str | None = None
    agent_artifact_id: str | None = None


class XrefListItem(BaseModel):
    from_resource_id: str
    to_resource_id: str
    xref_type: str
    evidence: str | None = None
    confidence: float | None = None
    source_provider: str | None = None
    version: str | None = None
    identity: float | None = None
    coverage: float | None = None
    alignment_coords: dict[str, Any] | None = None
    metadata: dict[str, Any] | None = None


class XrefListResponse(BaseModel):
    resource_id: str
    target_provider: str | None = None
    xrefs: list[XrefListItem]
    total: int


@router.post(
    "/fetch",
    response_model=FetchResponseModel,
    summary="Fetch and register an external biology resource",
)
async def post_fetch(
    body: FetchRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
    x_dnaforge_action_id: str | None = Header(
        default=None, alias="X-DNAForge-Action-Id"
    ),
) -> FetchResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    response = await service.fetch(
        FetchRequest(
            provider=body.provider,
            raw_id=body.external_id,
            workspace_id=body.workspace_id,
            granted_capabilities=_effective_external_capabilities(
                body.granted_capabilities
            ),
            bind_to=body.bind_to.model_dump() if body.bind_to else None,
            agent_action_id=x_dnaforge_action_id,
        )
    )
    return FetchResponseModel(
        external_resource_id=response.external_resource_id,
        provider=body.provider,
        external_id=response.external_id,
        cache_hit=response.cache_hit,
        license=response.license,
        attribution=response.attribution,
        metadata=response.metadata,
        xref_count=response.xref_count,
        binding_id=response.binding_id,
        agent_artifact_id=response.agent_artifact_id,
    )


@router.get(
    "/resource/by-external-id",
    response_model=ExternalResourceModel,
    summary="Read by (provider, external_id)",
)
async def get_resource_by_external_id(
    provider: str,
    external_id: str,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> ExternalResourceModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    row = service.get_resource_by_external_id(provider, external_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "not_found",
                "message": f"no resource for provider={provider!r} external_id={external_id!r}",
            },
        )
    return _row_to_model(row)


@router.get(
    "/xrefs",
    response_model=XrefListResponse,
    summary="List cross-references for a cached resource (read-only).",
)
async def get_xrefs(
    provider: str,
    external_id: str,
    target_provider: str | None = None,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> XrefListResponse:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_XREF.value])
    service = _service_or_raise()
    resource = service.get_resource_by_external_id(provider, external_id)
    if resource is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=(
                f"no resource for provider={provider!r} external_id={external_id!r} "
                "— call /external/fetch first to populate the cache"
            ),
        )
    rows = service.list_xrefs(provider, external_id, target_provider)
    items = [
        XrefListItem(
            from_resource_id=row["from_resource_id"],
            to_resource_id=row["to_resource_id"],
            xref_type=row["xref_type"],
            evidence=row.get("evidence"),
            confidence=row.get("confidence"),
            source_provider=row.get("source_provider"),
            version=row.get("version"),
            identity=row.get("identity"),
            coverage=row.get("coverage"),
            alignment_coords=row.get("alignment_coords_json"),
            metadata=row.get("metadata_json"),
        )
        for row in rows
    ]
    return XrefListResponse(
        resource_id=resource["id"],
        target_provider=target_provider,
        xrefs=items,
        total=len(items),
    )


@router.get(
    "/resource/{resource_id}",
    response_model=ExternalResourceModel,
    summary="Read by canonical id",
)
async def get_resource(
    resource_id: str,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> ExternalResourceModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    row = service.get_resource(resource_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "not_found",
                "message": f"no resource with id={resource_id!r}",
            },
        )
    return _row_to_model(row)

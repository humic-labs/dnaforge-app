from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any, Literal

from fastapi import Header, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ...concurrency.pools import get_pool_manager
from ...concurrency.refusals import QueueRefusal
from ...concurrency.schema import PoolName
from ...external.contract import Capability
from ...external.remote_range import (
    RemoteRangeGrant,
    RemoteRangeMaterialization,
    RemoteRangeSourceError,
)
from ...external.service import ExternalResourcesService
from ...operation_kinds.variant_source_preparation.contract import (
    VariantReferenceIdentity,
    variant_assembly_revision,
)
from .common import (
    _enforce_session,
    _enforce_session_grant_capabilities,
    _service_or_raise,
)
from .errors import (
    ExternalAPIRouter,
    _remote_range_error_http,
    _remote_variant_query_http,
)
from .range_proxy import _native_range_proxy_url

router = ExternalAPIRouter()


class IndexedVariantReferenceModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    name: str = Field(..., min_length=1, max_length=512)
    length: int = Field(..., gt=0)


class IndexedVariantRuntimeRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    source_token: str = Field(..., min_length=16, max_length=200)
    index_token: str = Field(..., min_length=16, max_length=200)
    references: list[IndexedVariantReferenceModel] = Field(..., min_length=1)

    @model_validator(mode="after")
    def validate_unique_references(self) -> IndexedVariantRuntimeRequestModel:
        names = [reference.name for reference in self.references]
        if len(names) != len(set(names)):
            raise ValueError("variant references must have unique names")
        if any(any(character.isspace() for character in name) for name in names):
            raise ValueError("variant reference names may not contain whitespace")
        return self


class IndexedVariantRuntimeResponseModel(BaseModel):
    format: Literal["vcf", "bcf"]
    source_identity: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    assembly_revision: str = Field(
        ..., pattern=r"^variant-assembly-v1:sha256:[0-9a-f]{64}$"
    )
    matched_references: list[str] = Field(..., min_length=1)
    samples: list[str]
    expires_in_seconds: int = Field(..., gt=0)


class IndexedVariantPageRequestModel(IndexedVariantRuntimeRequestModel):
    source_identity: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    assembly_revision: str = Field(
        ..., pattern=r"^variant-assembly-v1:sha256:[0-9a-f]{64}$"
    )
    cursor: str | None = Field(default=None, max_length=4096)
    limit: int = Field(default=100, ge=1, le=200)


class IndexedVariantRegionRequestModel(IndexedVariantRuntimeRequestModel):
    source_identity: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    assembly_revision: str = Field(
        ..., pattern=r"^variant-assembly-v1:sha256:[0-9a-f]{64}$"
    )
    chrom: str = Field(..., min_length=1, max_length=512, pattern=r"^\S+$")
    start: int = Field(..., ge=0)
    end: int = Field(..., gt=0)
    limit: int = Field(default=10_000, ge=1, le=10_000)

    @model_validator(mode="after")
    def validate_region(self) -> IndexedVariantRegionRequestModel:
        if self.end <= self.start:
            raise ValueError("variant region end must be greater than start")
        if self.end - self.start > 5_000_000:
            raise ValueError("variant region exceeds the 5,000,000-base viewport limit")
        return self


def _load_remote_variant_process_service() -> Any:
    from ...services import remote_variant_process

    return remote_variant_process


def _variant_reference_identities(
    values: list[IndexedVariantReferenceModel],
) -> list[VariantReferenceIdentity]:
    return [
        VariantReferenceIdentity.model_validate(value.model_dump(mode="json"))
        for value in values
    ]


def _remote_variant_source_identity(
    source: RemoteRangeGrant, index: RemoteRangeMaterialization
) -> str:
    receipt = json.dumps(
        {
            "contract": "dnaforge.remote-variant-source.v1",
            "source": {
                "url": source.canonical_url_hash,
                "format": source.format,
                "length": source.byte_length,
                "etag": source.etag,
                "lastModified": source.last_modified,
            },
            "index": {
                "url": index.grant.canonical_url_hash,
                "format": index.grant.format,
                "length": index.grant.byte_length,
                "etag": index.grant.etag,
                "lastModified": index.grant.last_modified,
                "sha256": index.representation_sha256,
            },
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(receipt.encode("utf-8")).hexdigest()


async def _remote_variant_resources(
    service: ExternalResourcesService,
    request: Request,
    *,
    source_token: str,
    index_token: str,
) -> tuple[RemoteRangeGrant, RemoteRangeMaterialization, str]:
    source, index_grant = await asyncio.gather(
        service.get_remote_track_grant(source_token),
        service.get_remote_track_grant(index_token),
    )
    if not source.source_uri.startswith(("http://", "https://")):
        raise ValueError("Remote variant sources must use an admitted HTTP URL.")
    valid_pair = (source.format == "vcf" and index_grant.format in {"tbi", "csi"}) or (
        source.format == "bcf" and index_grant.format == "csi"
    )
    if not valid_pair:
        raise ValueError("The remote variant source and index formats do not match.")
    index = await service.materialize_remote_track_source(index_token)
    identity = _remote_variant_source_identity(source, index)
    _native_range_proxy_url(request, source)
    return source, index, identity


def _map_variant_runtime_error(exc: Exception, *, value_error_status: int) -> HTTPException:
    if isinstance(exc, QueueRefusal):
        return HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={
                "error": "variant_capacity_unavailable",
                "message": "Variant query capacity is temporarily unavailable.",
            },
        )
    if isinstance(exc, RemoteRangeSourceError):
        return _remote_range_error_http("variant_source_unavailable", exc)
    if isinstance(exc, (ValueError, TypeError)):
        error_code = (
            "variant_source_invalid"
            if value_error_status == status.HTTP_422_UNPROCESSABLE_CONTENT
            else "variant_source_changed"
        )
        return HTTPException(
            status_code=value_error_status,
            detail={"error": error_code, "message": str(exc)},
        )
    if isinstance(exc, ModuleNotFoundError) and exc.name == "pysam":
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "variant_source_unavailable",
                "message": "Remote variant viewing is unavailable in this runtime.",
            },
        )
    return _remote_variant_query_http(exc)


@router.post(
    "/indexed-variants/prepare",
    response_model=IndexedVariantRuntimeResponseModel,
    summary="Validate one admitted remote VCF/BCF source and native index",
)
async def post_indexed_variant_preparation(
    request: Request,
    body: IndexedVariantRuntimeRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> IndexedVariantRuntimeResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    try:
        source, index, source_identity = await _remote_variant_resources(
            _service_or_raise(),
            request,
            source_token=body.source_token,
            index_token=body.index_token,
        )
        references = _variant_reference_identities(body.references)
        variants = _load_remote_variant_process_service()
        pool = get_pool_manager().get(PoolName.TILE_IO.value)
        async with pool.slot():
            prepared = await variants.prepare_remote_variant_source(
                _native_range_proxy_url(request, source),
                index.source_path,
                [reference.model_dump(mode="json") for reference in references],
                source_format=source.format,
                source_identity=source_identity,
            )
    except HTTPException:
        raise
    except ModuleNotFoundError as exc:
        if exc.name != "pysam":
            raise
        raise _map_variant_runtime_error(
            exc, value_error_status=status.HTTP_422_UNPROCESSABLE_CONTENT
        ) from exc
    except Exception as exc:
        raise _map_variant_runtime_error(
            exc, value_error_status=status.HTTP_422_UNPROCESSABLE_CONTENT
        ) from exc

    return IndexedVariantRuntimeResponseModel(
        format=source.format,
        source_identity=prepared["sourceIdentity"],
        assembly_revision=prepared["assemblyRevision"],
        matched_references=prepared["matchedReferences"],
        samples=prepared["samples"],
        expires_in_seconds=min(
            source.expires_in_seconds, index.grant.expires_in_seconds
        ),
    )


@router.post(
    "/indexed-variants/page",
    summary="Read one bounded page from an admitted remote VCF/BCF source",
)
async def post_indexed_variant_page(
    request: Request,
    body: IndexedVariantPageRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> JSONResponse:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    try:
        source, index, source_identity = await _remote_variant_resources(
            _service_or_raise(),
            request,
            source_token=body.source_token,
            index_token=body.index_token,
        )
        references = _variant_reference_identities(body.references)
        expected_revision = variant_assembly_revision(references)
        if (
            source_identity != body.source_identity
            or expected_revision != body.assembly_revision
        ):
            raise ValueError(
                "The remote variant source or reference changed after preparation."
            )
        variants = _load_remote_variant_process_service()
        pool = get_pool_manager().get(PoolName.TILE_IO.value)
        async with pool.slot():
            result = await variants.query_remote_variant_page(
                _native_range_proxy_url(request, source),
                index.source_path,
                [reference.name for reference in references],
                source_identity=source_identity,
                assembly_revision=expected_revision,
                cursor=body.cursor,
                limit=body.limit,
            )
    except HTTPException:
        raise
    except ModuleNotFoundError as exc:
        if exc.name != "pysam":
            raise
        raise _map_variant_runtime_error(
            exc, value_error_status=status.HTTP_409_CONFLICT
        ) from exc
    except Exception as exc:
        raise _map_variant_runtime_error(
            exc, value_error_status=status.HTTP_409_CONFLICT
        ) from exc
    return JSONResponse(content=result)


@router.post(
    "/indexed-variants/region",
    summary="Read one bounded region from an admitted remote VCF/BCF source",
)
async def post_indexed_variant_region(
    request: Request,
    body: IndexedVariantRegionRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> JSONResponse:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    try:
        source, index, source_identity = await _remote_variant_resources(
            _service_or_raise(),
            request,
            source_token=body.source_token,
            index_token=body.index_token,
        )
        references = _variant_reference_identities(body.references)
        expected_revision = variant_assembly_revision(references)
        reference_lengths = {
            reference.name: reference.length for reference in references
        }
        if (
            source_identity != body.source_identity
            or expected_revision != body.assembly_revision
            or body.chrom not in reference_lengths
            or body.end > reference_lengths.get(body.chrom, 0)
        ):
            raise ValueError(
                "The remote variant source, reference, or region changed after preparation."
            )
        variants = _load_remote_variant_process_service()
        pool = get_pool_manager().get(PoolName.TILE_IO.value)
        async with pool.slot():
            result = await variants.query_remote_variant_region(
                _native_range_proxy_url(request, source),
                index.source_path,
                source_identity=source_identity,
                chrom=body.chrom,
                start=body.start,
                end=body.end,
                limit=body.limit,
            )
    except HTTPException:
        raise
    except ModuleNotFoundError as exc:
        if exc.name != "pysam":
            raise
        raise _map_variant_runtime_error(
            exc, value_error_status=status.HTTP_409_CONFLICT
        ) from exc
    except Exception as exc:
        raise _map_variant_runtime_error(
            exc, value_error_status=status.HTTP_409_CONFLICT
        ) from exc
    return JSONResponse(content=result)

from __future__ import annotations

from typing import Any, Literal

from fastapi import Header
from pydantic import BaseModel, Field

from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _service_or_raise,
)
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class SequenceBytesRequestModel(BaseModel):
    provider: Literal["ncbi-nuccore"] = Field(
        "ncbi-nuccore",
        description="Sequence provider id. Only NCBI nuccore is wired today.",
    )
    external_id: str = Field(
        ...,
        min_length=1,
        max_length=200,
        description="Provider accession, e.g. 'NC_000913.3'",
    )
    format: Literal["genbank"] = Field(
        "genbank",
        description="Record format. Only GenBank is supported today.",
    )
    workspace_id: str | None = Field(
        None,
        max_length=200,
        description="Workspace context for fetch_log scoping; omit for system fetches",
    )
    granted_capabilities: list[str] = Field(default_factory=list)


class SequenceUrlBytesRequestModel(BaseModel):
    url: str = Field(..., min_length=1, max_length=2000)
    workspace_id: str | None = Field(
        None,
        max_length=200,
        description="Workspace context for fetch_log scoping",
    )
    granted_capabilities: list[str] = Field(default_factory=list)


class SequenceBytesResponseModel(BaseModel):
    provider: str
    external_id: str
    format: str
    content: str
    content_sha256: str
    source_url: str | None = None
    license: str | None = None
    attribution: str | None = None
    version_identifier: str | None = None
    etag: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


@router.post(
    "/sequence/bytes",
    response_model=SequenceBytesResponseModel,
    summary="Fetch a sequence record's bytes + provenance from a sequence provider",
)
async def post_sequence_bytes(
    body: SequenceBytesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> SequenceBytesResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    result = await service.fetch_sequence_bytes(
        provider=body.provider,
        external_id=body.external_id,
        format=body.format,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    return SequenceBytesResponseModel(
        provider=result.provider,
        external_id=result.external_id,
        format=result.format,
        content=result.content.decode("utf-8", errors="replace"),
        content_sha256=result.content_sha256,
        source_url=result.source_url,
        license=result.license,
        attribution=result.attribution,
        version_identifier=result.version_identifier,
        etag=result.etag,
        metadata=result.metadata,
    )


@router.post(
    "/sequence/url-bytes",
    response_model=SequenceBytesResponseModel,
    summary="Fetch a public GenBank/FASTA URL through the guarded HTTP boundary",
)
async def post_sequence_url_bytes(
    body: SequenceUrlBytesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> SequenceBytesResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    result = await service.fetch_sequence_url_bytes(
        source_url=body.url,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    return SequenceBytesResponseModel(
        provider=result.provider,
        external_id=result.external_id,
        format=result.format,
        content=result.content.decode("utf-8", errors="replace"),
        content_sha256=result.content_sha256,
        source_url=result.source_url,
        license=result.license,
        attribution=result.attribution,
        version_identifier=result.version_identifier,
        etag=result.etag,
        metadata=result.metadata,
    )

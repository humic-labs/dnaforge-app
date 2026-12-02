from __future__ import annotations

from typing import Literal

from fastapi import Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ...external.contract import Capability
from ...external.htsget import HtsgetSourceError
from .common import (
    _enforce_session,
    _enforce_session_grant_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter, _remote_variant_query_http
from .variants import IndexedVariantReferenceModel

router = ExternalAPIRouter()


class HtsgetPreparationRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    endpoint: str = Field(..., min_length=1, max_length=8192)
    resource_id: str = Field(..., min_length=1, max_length=2048)
    data_class: Literal["reads", "variants"]
    format: Literal["BAM", "CRAM", "VCF", "BCF"]
    references: list[IndexedVariantReferenceModel] = Field(..., min_length=1)
    auth_ref: str | None = Field(default=None, min_length=1, max_length=500)

    @model_validator(mode="after")
    def validate_source_contract(self) -> HtsgetPreparationRequestModel:
        valid = (self.data_class == "reads" and self.format in {"BAM", "CRAM"}) or (
            self.data_class == "variants" and self.format in {"VCF", "BCF"}
        )
        if not valid:
            raise ValueError("htsget data class and format do not match")
        names = [reference.name for reference in self.references]
        if len(names) != len(set(names)):
            raise ValueError("htsget references must have unique names")
        return self


class HtsgetPreparationResponseModel(BaseModel):
    source_token: str
    source_identity: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    data_class: Literal["reads", "variants"]
    format: Literal["BAM", "CRAM", "VCF", "BCF"]
    references: list[IndexedVariantReferenceModel]
    matched_references: list[str]
    samples: list[str]
    assembly_revision: str = Field(
        ..., pattern=r"^variant-assembly-v1:sha256:[0-9a-f]{64}$"
    )
    expires_in_seconds: int = Field(..., gt=0)


class HtsgetVariantPageRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    source_token: str = Field(..., min_length=16, max_length=200)
    source_identity: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    assembly_revision: str = Field(
        ..., pattern=r"^variant-assembly-v1:sha256:[0-9a-f]{64}$"
    )
    references: list[IndexedVariantReferenceModel] = Field(..., min_length=1)
    cursor: str | None = Field(default=None, max_length=4096)
    limit: int = Field(default=100, ge=1, le=200)


class HtsgetVariantRegionRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    source_token: str = Field(..., min_length=16, max_length=200)
    source_identity: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    assembly_revision: str = Field(
        ..., pattern=r"^variant-assembly-v1:sha256:[0-9a-f]{64}$"
    )
    references: list[IndexedVariantReferenceModel] = Field(..., min_length=1)
    chrom: str = Field(..., min_length=1, max_length=512, pattern=r"^\S+$")
    start: int = Field(..., ge=0)
    end: int = Field(..., gt=0)
    limit: int = Field(default=10_000, ge=1, le=10_000)

    @model_validator(mode="after")
    def validate_region(self) -> HtsgetVariantRegionRequestModel:
        if self.end <= self.start:
            raise ValueError("variant region end must be greater than start")
        if self.end - self.start > 5_000_000:
            raise ValueError("variant region exceeds the 5,000,000-base viewport limit")
        names = [reference.name for reference in self.references]
        if len(names) != len(set(names)):
            raise ValueError("htsget references must have unique names")
        return self


@router.post(
    "/htsget/prepare",
    response_model=HtsgetPreparationResponseModel,
    summary="Admit an htsget read or variant source without exposing its ticket",
)
async def post_htsget_preparation(
    body: HtsgetPreparationRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> HtsgetPreparationResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    prepared = await _service_or_raise().prepare_htsget_source(
        endpoint=body.endpoint,
        resource_id=body.resource_id,
        data_class=body.data_class,
        source_format=body.format,
        references=[
            reference.model_dump(mode="json") for reference in body.references
        ],
        auth_ref=body.auth_ref,
    )
    return HtsgetPreparationResponseModel(
        source_token=prepared.source_token,
        source_identity=prepared.source_identity,
        data_class=prepared.data_class,
        format=prepared.format,
        references=[
            IndexedVariantReferenceModel(name=name, length=length)
            for name, length in prepared.references
        ],
        matched_references=list(prepared.matched_references),
        samples=list(prepared.samples),
        assembly_revision=prepared.assembly_revision,
        expires_in_seconds=prepared.expires_in_seconds,
    )


@router.post(
    "/htsget/variants/page",
    summary="Read one bounded page from a prepared htsget VCF/BCF source",
)
async def post_htsget_variant_page(
    body: HtsgetVariantPageRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> JSONResponse:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    try:
        result = await _service_or_raise().query_htsget_variant_page(
            body.source_token,
            source_identity=body.source_identity,
            assembly_revision=body.assembly_revision,
            references=[
                reference.model_dump(mode="json") for reference in body.references
            ],
            cursor=body.cursor,
            limit=body.limit,
        )
    except (HTTPException, HtsgetSourceError):
        raise
    except Exception as exc:
        raise _remote_variant_query_http(exc) from exc
    return JSONResponse(content=result)


@router.post(
    "/htsget/variants/region",
    summary="Read one bounded region from a prepared htsget VCF/BCF source",
)
async def post_htsget_variant_region(
    body: HtsgetVariantRegionRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> JSONResponse:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    try:
        result = await _service_or_raise().query_htsget_variant_region(
            body.source_token,
            source_identity=body.source_identity,
            assembly_revision=body.assembly_revision,
            references=[
                reference.model_dump(mode="json") for reference in body.references
            ],
            chrom=body.chrom,
            start=body.start,
            end=body.end,
            limit=body.limit,
        )
    except (HTTPException, HtsgetSourceError):
        raise
    except Exception as exc:
        raise _remote_variant_query_http(exc) from exc
    return JSONResponse(content=result)

from __future__ import annotations

from typing import Literal

from fastapi import Header
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ...external.contract import Capability
from ...external.remote_range import RemoteRangeSourceError
from .common import (
    _enforce_session,
    _enforce_session_grant_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter, _remote_range_error_http
from .range_proxy import _enforce_local_indexed_source_authority

router = ExternalAPIRouter()


class IndexedTrackAdmissionRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_kind: Literal["path", "url", "s3", "gcs"]
    source: str | None = Field(default=None, min_length=1, max_length=8192)
    bucket: str | None = Field(default=None, min_length=3, max_length=222)
    object_key: str | None = Field(default=None, min_length=1, max_length=4096)
    region: str | None = Field(default=None, min_length=1, max_length=128)
    requester_pays: bool = False
    billing_project: str | None = Field(default=None, min_length=1, max_length=256)
    auth_ref: str | None = Field(
        default=None,
        min_length=1,
        max_length=256,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$",
    )
    local_path_authority: str | None = Field(default=None, min_length=64, max_length=64)
    format_id: Literal[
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
    provenance_id: str = Field(..., min_length=1, max_length=500)
    granted_capabilities: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_locator(self) -> IndexedTrackAdmissionRequestModel:
        cloud_fields = {
            "bucket": self.bucket,
            "object_key": self.object_key,
            "region": self.region,
            "billing_project": self.billing_project,
        }
        if self.source_kind in {"path", "url"}:
            if self.source is None or any(
                value is not None for value in cloud_fields.values()
            ):
                raise ValueError("path and URL sources require only the source locator")
            if self.requester_pays:
                raise ValueError("requester-pays is valid only for S3 sources")
            if self.source_kind == "path" and self.auth_ref is not None:
                raise ValueError(
                    "local indexed sources may not carry a credential reference"
                )
            return self
        if self.source is not None or self.bucket is None or self.object_key is None:
            raise ValueError("object-storage sources require a bucket and object key")
        if self.source_kind == "s3":
            if self.billing_project is not None:
                raise ValueError("billing projects are valid only for GCS sources")
            if self.requester_pays and self.auth_ref is None:
                raise ValueError(
                    "requester-pays S3 sources require a credential reference"
                )
        else:
            if self.region is not None or self.requester_pays:
                raise ValueError(
                    "S3 region and requester-pays are invalid for GCS sources"
                )
            if self.billing_project is not None and self.auth_ref is None:
                raise ValueError("GCS billing projects require a credential reference")
        return self


class IndexedTrackAdmissionResponseModel(BaseModel):
    source_uri: str
    source_token: str
    canonical_url_hash: str
    format: Literal[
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
    byte_length: int
    accepts_ranges: Literal[True]
    etag: str | None = None
    last_modified: str | None = None
    expires_in_seconds: int
    provenance_id: str


class IndexedTrackMaterializationRequestModel(BaseModel):
    source_token: str = Field(..., min_length=16, max_length=200)


class IndexedTrackMaterializationResponseModel(BaseModel):
    source_path: str
    representation_sha256: str = Field(..., min_length=64, max_length=64)
    canonical_url_hash: str = Field(..., min_length=64, max_length=64)
    format: Literal[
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
    byte_length: int
    expires_in_seconds: int


@router.post(
    "/indexed-tracks/admit",
    response_model=IndexedTrackAdmissionResponseModel,
    summary="Admit an explicitly selected local or public indexed genomic source",
)
async def post_indexed_track_admission(
    body: IndexedTrackAdmissionRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> IndexedTrackAdmissionResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    _enforce_local_indexed_source_authority(body)
    service = _service_or_raise()
    try:
        grant = await service.admit_indexed_track_source(
            source_kind=body.source_kind,
            source=body.source,
            expected_format=body.format_id,
            provenance_id=body.provenance_id,
            bucket=body.bucket,
            object_key=body.object_key,
            region=body.region,
            requester_pays=body.requester_pays,
            billing_project=body.billing_project,
            auth_ref=body.auth_ref,
        )
    except (RemoteRangeSourceError, ValueError) as exc:
        if isinstance(exc, ValueError):
            exc = RemoteRangeSourceError(str(exc))
        raise _remote_range_error_http("source_not_admitted", exc) from exc
    return IndexedTrackAdmissionResponseModel(
        source_uri=grant.source_uri,
        source_token=grant.source_token,
        canonical_url_hash=grant.canonical_url_hash,
        format=grant.format,
        byte_length=grant.byte_length,
        accepts_ranges=grant.accepts_ranges,
        etag=grant.etag,
        last_modified=grant.last_modified,
        expires_in_seconds=grant.expires_in_seconds,
        provenance_id=grant.provenance_id,
    )


@router.post(
    "/indexed-tracks/materialize",
    response_model=IndexedTrackMaterializationResponseModel,
    summary="Materialize one admitted remote index into a managed native snapshot",
)
async def post_indexed_track_materialization(
    body: IndexedTrackMaterializationRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> IndexedTrackMaterializationResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    service = _service_or_raise()
    try:
        result = await service.materialize_remote_track_source(body.source_token)
    except RemoteRangeSourceError as exc:
        raise _remote_range_error_http("source_not_materialized", exc) from exc
    return IndexedTrackMaterializationResponseModel(
        source_path=result.source_path,
        representation_sha256=result.representation_sha256,
        canonical_url_hash=result.grant.canonical_url_hash,
        format=result.grant.format,
        byte_length=result.grant.byte_length,
        expires_in_seconds=result.grant.expires_in_seconds,
    )

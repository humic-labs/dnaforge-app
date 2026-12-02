from __future__ import annotations

from typing import Literal

from fastapi import Header, Request
from pydantic import BaseModel, ConfigDict, Field

from ...security.operation_authority import require_human_operation_authority
from .common import _enforce_session, _service_or_raise
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class SourceCredentialRegistrationRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    auth_ref: str = Field(
        ...,
        min_length=1,
        max_length=256,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$",
    )
    kind: Literal[
        "http-bearer",
        "http-basic",
        "http-header",
        "aws-sigv4",
        "gcs-oauth",
    ]
    material: dict[str, str] = Field(..., min_length=1, max_length=3)


class SourceCredentialRegistrationResponseModel(BaseModel):
    auth_ref: str
    kind: Literal[
        "http-bearer",
        "http-basic",
        "http-header",
        "aws-sigv4",
        "gcs-oauth",
    ]


class SourceCredentialRemovalRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    auth_ref: str = Field(
        ...,
        min_length=1,
        max_length=256,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$",
    )


class SourceCredentialRemovalResponseModel(BaseModel):
    auth_ref: str
    removed: bool


@router.post(
    "/credential-broker/register",
    response_model=SourceCredentialRegistrationResponseModel,
    summary="Register one process-local genomic source credential",
)
async def post_source_credential_registration(
    body: SourceCredentialRegistrationRequestModel,
    request: Request,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> SourceCredentialRegistrationResponseModel:
    _enforce_session(x_dnaforge_session)
    require_human_operation_authority(request)
    descriptor = _service_or_raise().register_source_credential(
        auth_ref=body.auth_ref,
        kind=body.kind,
        material=dict(body.material),
    )
    return SourceCredentialRegistrationResponseModel(
        auth_ref=descriptor.auth_ref,
        kind=descriptor.kind,
    )


@router.post(
    "/credential-broker/remove",
    response_model=SourceCredentialRemovalResponseModel,
    summary="Remove one process-local genomic source credential",
)
async def post_source_credential_removal(
    body: SourceCredentialRemovalRequestModel,
    request: Request,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> SourceCredentialRemovalResponseModel:
    _enforce_session(x_dnaforge_session)
    require_human_operation_authority(request)
    removed = _service_or_raise().remove_source_credential(body.auth_ref)
    return SourceCredentialRemovalResponseModel(auth_ref=body.auth_ref, removed=removed)

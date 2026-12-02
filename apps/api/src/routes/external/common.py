from __future__ import annotations

import sys
from typing import Any

from fastapi import HTTPException, status
from pydantic import BaseModel

from ...capability_policy import has_required_capabilities
from ...external.runtime_registry import set_external_runtime
from ...external.service import CapabilityDenied, ExternalResourcesService
from ..mcp_auth import (
    active_session_grant_capabilities,
    check_session,
    effective_capabilities_for_session_request,
)
from .errors import _capability_denied_http

_service: ExternalResourcesService | None = None


def set_service(service: ExternalResourcesService | None) -> None:
    global _service
    _service = service
    set_external_runtime(service)


def _service_or_raise() -> ExternalResourcesService:
    if _service is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="external_resources service not initialized",
        )
    return _service


def _enforce_session(session_token: str | None) -> None:
    err = check_session(session_token)
    if err is None:
        return
    error = err["error"]
    code = error.get("code", "BAD_SESSION")
    status_code = (
        status.HTTP_500_INTERNAL_SERVER_ERROR
        if code == "MCP_SESSION_NOT_CONFIGURED"
        else status.HTTP_401_UNAUTHORIZED
    )
    raise HTTPException(status_code=status_code, detail=error)


def _effective_external_capabilities(requested_capabilities: list[str]) -> list[str]:
    return effective_capabilities_for_session_request(requested_capabilities)


def _default_enforce_session_grant_capabilities(required: list[str]) -> list[str]:
    grant = active_session_grant_capabilities()
    if grant is not None and has_required_capabilities(grant, required):
        return grant
    raise _capability_denied_http(
        CapabilityDenied(required=required, granted=grant or [])
    )


def _enforce_session_grant_capabilities(required: list[str]) -> list[str]:
    pkg = sys.modules.get("src.routes.external")
    override = getattr(pkg, "_enforce_session_grant_capabilities", None)
    if (
        callable(override)
        and override is not _enforce_session_grant_capabilities
        and override is not _default_enforce_session_grant_capabilities
    ):
        return override(required)
    return _default_enforce_session_grant_capabilities(required)


def _require_requested_capabilities(
    requested_capabilities: list[str], required: list[str]
) -> None:
    effective = _effective_external_capabilities(requested_capabilities)
    if not has_required_capabilities(effective, required):
        raise _capability_denied_http(
            CapabilityDenied(required=required, granted=effective)
        )
    _enforce_session_grant_capabilities(required)


class ExternalResourceModel(BaseModel):
    id: str
    provider: str
    external_id: str
    external_url: str | None
    data_file_id: str | None
    version_identifier: str | None
    etag: str | None
    license: str | None
    attribution: str | None
    metadata: dict[str, Any]
    fetched_at: str
    last_checked: str


def _row_to_model(row: dict[str, Any]) -> ExternalResourceModel:
    return ExternalResourceModel(
        id=row["id"],
        provider=row["provider"],
        external_id=row["external_id"],
        external_url=row.get("external_url"),
        data_file_id=row.get("data_file_id"),
        version_identifier=row.get("version_identifier"),
        etag=row.get("etag"),
        license=row.get("license"),
        attribution=row.get("attribution"),
        metadata=row.get("metadata_json") or {},
        fetched_at=row["fetched_at"],
        last_checked=row["last_checked"],
    )

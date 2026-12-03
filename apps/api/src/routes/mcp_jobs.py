from __future__ import annotations

from fastapi import APIRouter, Header

from .agent_execution import (
    cancel_owned_job_response,
    get_owned_job_response,
    stream_owned_job_events_response,
)
from .mcp_auth import resolve_authenticated_agent_context

router = APIRouter(prefix="/mcp/jobs", tags=["MCP"])


@router.get("/{job_id}")
async def get_mcp_job(
    job_id: str,
    agent_identity_id: str = Header(
        default="local-agent", alias="X-DNAForge-Agent-Identity"
    ),
    agent_capabilities: str | None = Header(
        default=None, alias="X-DNAForge-Agent-Capabilities"
    ),
    session_token: str | None = Header(default=None, alias="X-DNAForge-Session"),
    api_key: str | None = Header(default=None, alias="X-DNAForge-API-Key"),
):
    agent_context, auth_error = resolve_authenticated_agent_context(
        session_token=session_token,
        api_key=api_key,
        agent_identity_id=agent_identity_id,
        raw_capabilities=agent_capabilities,
        require_persistent_grant=True,
    )
    return get_owned_job_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
        include_ok=True,
    )


@router.get("/{job_id}/events")
async def get_mcp_job_events(
    job_id: str,
    agent_identity_id: str = Header(
        default="local-agent", alias="X-DNAForge-Agent-Identity"
    ),
    agent_capabilities: str | None = Header(
        default=None, alias="X-DNAForge-Agent-Capabilities"
    ),
    session_token: str | None = Header(default=None, alias="X-DNAForge-Session"),
    api_key: str | None = Header(default=None, alias="X-DNAForge-API-Key"),
):
    agent_context, auth_error = resolve_authenticated_agent_context(
        session_token=session_token,
        api_key=api_key,
        agent_identity_id=agent_identity_id,
        raw_capabilities=agent_capabilities,
        require_persistent_grant=True,
    )
    return stream_owned_job_events_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
    )


@router.delete("/{job_id}", status_code=204)
async def cancel_mcp_job(
    job_id: str,
    agent_identity_id: str = Header(
        default="local-agent", alias="X-DNAForge-Agent-Identity"
    ),
    agent_capabilities: str | None = Header(
        default=None, alias="X-DNAForge-Agent-Capabilities"
    ),
    session_token: str | None = Header(default=None, alias="X-DNAForge-Session"),
    api_key: str | None = Header(default=None, alias="X-DNAForge-API-Key"),
):
    agent_context, auth_error = resolve_authenticated_agent_context(
        session_token=session_token,
        api_key=api_key,
        agent_identity_id=agent_identity_id,
        raw_capabilities=agent_capabilities,
        require_persistent_grant=True,
    )
    return await cancel_owned_job_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
    )

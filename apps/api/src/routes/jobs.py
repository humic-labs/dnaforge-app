from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from .agent_execution import (
    cancel_owned_job_response,
    get_owned_job_response,
    stream_owned_job_events_response,
)
from .mcp_auth import (
    PersistentAgentAuthResult,
    resolve_persistent_agent_request,
)

router = APIRouter(prefix="/jobs", tags=["Jobs"])


@router.get("/{job_id}")
async def get_job(
    job_id: str,
    auth_result: Annotated[
        PersistentAgentAuthResult,
        Depends(resolve_persistent_agent_request),
    ],
):
    agent_context, auth_error = auth_result
    return get_owned_job_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
        include_ok=False,
    )


@router.get("/{job_id}/events")
async def get_job_events(
    job_id: str,
    auth_result: Annotated[
        PersistentAgentAuthResult,
        Depends(resolve_persistent_agent_request),
    ],
):
    agent_context, auth_error = auth_result
    return stream_owned_job_events_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
    )


@router.delete("/{job_id}", status_code=204)
async def cancel_job(
    job_id: str,
    auth_result: Annotated[
        PersistentAgentAuthResult,
        Depends(resolve_persistent_agent_request),
    ],
):
    agent_context, auth_error = auth_result
    return await cancel_owned_job_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
    )

from __future__ import annotations

from fastapi import APIRouter

from .agent_execution import get_owned_job_response
from .jobs import cancel_job, get_job_events
from .mcp_auth import PersistentAgentAuth

router = APIRouter(prefix="/mcp/jobs", tags=["MCP"])


@router.get("/{job_id}")
async def get_mcp_job(job_id: str, auth_result: PersistentAgentAuth):
    agent_context, auth_error = auth_result
    return get_owned_job_response(
        job_id,
        agent_context=agent_context,
        auth_error=auth_error,
        include_ok=True,
    )


router.add_api_route(
    "/{job_id}/events", get_job_events, methods=["GET"], name="get_mcp_job_events"
)
router.add_api_route(
    "/{job_id}", cancel_job, methods=["DELETE"], status_code=204, name="cancel_mcp_job"
)

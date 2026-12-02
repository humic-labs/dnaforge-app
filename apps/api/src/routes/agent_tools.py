from __future__ import annotations

from typing import Any

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request
from starlette.responses import JSONResponse

from ..agent.mcp_discovery import registered_tool_catalog
from ..concurrency.schema import manifest_json_schema, to_mcp_format
from ..concurrency.tool_registry import tool_registry
from .agent_execution import execute_authenticated_tool
from .mcp_auth import resolve_authenticated_agent_context

router = APIRouter(prefix="/api/tools", tags=["Agent Tools"])


@router.get("")
async def list_agent_tools(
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
    if auth_error is not None:
        return JSONResponse(status_code=401, content=auth_error)
    assert agent_context is not None
    return {
        "tools": [
            {
                "name": registered.spec.name,
                "description": registered.spec.description,
                "spec": registered.spec.model_dump(mode="json"),
                "mcp": to_mcp_format(registered.spec),
            }
            for registered in registered_tool_catalog()
        ]
    }


@router.get("/manifest-schema")
async def get_manifest_schema():
    return manifest_json_schema()


@router.get("/{name}")
async def get_agent_tool(
    name: str,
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
    if auth_error is not None:
        return JSONResponse(status_code=401, content=auth_error)
    assert agent_context is not None

    registered = tool_registry.get(name)
    if registered is None:
        raise HTTPException(status_code=404, detail=f"Unknown tool: {name}")
    return {
        "spec": registered.spec.model_dump(mode="json"),
        "mcp": to_mcp_format(registered.spec),
    }


@router.post("/{name}/execute")
async def execute_agent_tool(
    request: Request,
    name: str,
    body: dict[str, Any],
    background_tasks: BackgroundTasks,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    agent_identity_id: str = Header(
        default="local-agent", alias="X-DNAForge-Agent-Identity"
    ),
    agent_capabilities: str | None = Header(
        default=None, alias="X-DNAForge-Agent-Capabilities"
    ),
    session_token: str | None = Header(default=None, alias="X-DNAForge-Session"),
    api_key: str | None = Header(default=None, alias="X-DNAForge-API-Key"),
    turn_id: str | None = Header(default=None, alias="X-DNAForge-Turn-Id"),
    prefer: str | None = Header(default=None, alias="Prefer"),
):
    agent_context, auth_error = resolve_authenticated_agent_context(
        session_token=session_token,
        api_key=api_key,
        agent_identity_id=agent_identity_id,
        raw_capabilities=agent_capabilities,
        require_persistent_grant=True,
    )
    args = body.get("args", body)
    return await execute_authenticated_tool(
        request,
        agent_context=agent_context,
        auth_error=auth_error,
        tool_name=name,
        args=args,
        parent_action_id=body.get("parent_action_id"),
        idempotency_key=idempotency_key,
        turn_id=turn_id,
        prefer=prefer,
        api_key=api_key,
        background_tasks=background_tasks,
        include_ok=False,
    )

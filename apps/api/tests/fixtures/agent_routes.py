from __future__ import annotations

import os

from src.concurrency import register_builtin_agent_tools
from src.concurrency.job_manager import reset_job_manager
from src.concurrency.pools import reset_pool_manager
from src.concurrency.tool_registry import agent_tool_registry
from src.control_plane import get_control_plane_store
from src.routes.mcp_auth import MCP_GRANT_IDENTITY_ENV, session_grant_capabilities

MCP_TOKEN = "test-mcp-token"


def reset_route_tools():
    agent_tool_registry.clear()
    register_builtin_agent_tools()
    reset_job_manager()
    reset_pool_manager()


def auth_headers(**extra: str) -> dict[str, str]:
    identity_id = os.environ.get(MCP_GRANT_IDENTITY_ENV)
    if identity_id:
        get_control_plane_store().ensure_agent_identity(
            identity_id,
            scope=session_grant_capabilities() or [],
        )
    return {"X-DNAForge-Session": MCP_TOKEN, **extra}

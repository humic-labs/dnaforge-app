"""Fast in-process smoke tests for DNAForge MCP protocol, auth, and scoping."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from mcp import MCPError, types

from src import dnaforge_cli, external_mcp
from src.capability_policy import has_required_capabilities
from src.concurrency.builtins import register_builtin_agent_tools
from src.concurrency.job_manager import reset_job_manager
from src.concurrency.pools import reset_pool_manager
from src.concurrency.tool_registry import agent_tool_registry
from src.control_plane import initialize_control_plane
from src.main import app
from src.mcp_companion.options import CompanionOptions
from src.mcp_companion.server import DEFAULT_TOOLS_PAGE_SIZE, CompanionHandlers
from src.mcp_companion.sidecar import SidecarClient
from src.routes.agent_grants import DEFAULT_LOCAL_MCP_SCOPES
from src.routes.mcp_auth import hash_api_key

SESSION_TOKEN = "smoke-session-token"
HUMAN_TOKEN = "smoke-human-token"


def _ctx() -> SimpleNamespace:
    return SimpleNamespace(
        protocol_version="2026-07-28",
        request_id="smoke-req-1",
        meta=None,
        session=SimpleNamespace(
            client_params=SimpleNamespace(
                client_info=types.Implementation(name="smoke-client", version="1.0.0")
            )
        ),
    )


def _encode_cursor(payload: Any) -> str:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


@pytest.fixture(scope="module")
def _registered_tools():
    agent_tool_registry.clear()
    register_builtin_agent_tools()
    try:
        yield
    finally:
        agent_tool_registry.clear()


@pytest.fixture
def mcp_smoke_env(
    _registered_tools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    reset_job_manager()
    reset_pool_manager()

    db_path = tmp_path / "control.sqlite3"
    monkeypatch.setenv("DNAFORGE_SIDECAR_DB_PATH", str(db_path))
    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", SESSION_TOKEN)
    monkeypatch.setenv("DNAFORGE_HUMAN_OPERATION_TOKEN", HUMAN_TOKEN)
    monkeypatch.delenv("DNAFORGE_MCP_AGENT_IDENTITY", raising=False)
    monkeypatch.delenv("DNAFORGE_MCP_GRANT_CAPABILITIES", raising=False)
    store = initialize_control_plane(db_path)

    client = TestClient(app)
    minted = client.post(
        "/agent-grants/local-mcp",
        json={"label": "Smoke MCP client"},
        headers={
            "X-DNAForge-Session": SESSION_TOKEN,
            "X-DNAForge-Operation-Authority": HUMAN_TOKEN,
        },
    )
    assert minted.status_code == 200, minted.text
    payload = minted.json()
    local_api_key = payload["apiKey"]
    local_grant_id = payload["grant"]["id"]

    wildcard_key = "dna_key_smoke_wildcard"
    store.create_agent_identity(
        identity_id="smoke-wildcard-agent",
        scope=["*"],
        label="Smoke wildcard",
        kind="http-api-key",
        api_key_hash=hash_api_key(wildcard_key),
    )

    try:
        yield {
            "client": client,
            "store": store,
            "local_api_key": local_api_key,
            "local_grant_id": local_grant_id,
            "wildcard_key": wildcard_key,
        }
    finally:
        reset_job_manager()
        reset_pool_manager()


async def _collect_all_pages(
    handlers: CompanionHandlers,
) -> tuple[list[types.ListToolsResult], list[types.Tool]]:
    pages: list[types.ListToolsResult] = []
    tools: list[types.Tool] = []
    cursor: str | None = None
    while True:
        params = (
            types.PaginatedRequestParams(cursor=cursor) if cursor is not None else None
        )
        page = await handlers.list_tools(_ctx(), params)
        pages.append(page)
        tools.extend(page.tools)
        if page.next_cursor is None:
            break
        cursor = page.next_cursor
    return pages, tools


@pytest.mark.asyncio
async def test_tools_list_pagination_wire_budget_and_lookup_full_schema(mcp_smoke_env):
    options = CompanionOptions(
        api_url="http://127.0.0.1:8000",
        api_key=mcp_smoke_env["local_api_key"],
        agent_identity=mcp_smoke_env["local_grant_id"],
        portable_tool_names=True,
    )
    async with SidecarClient(options, transport=httpx.ASGITransport(app=app)) as sidecar:
        handlers = CompanionHandlers(sidecar, options)
        pages, tools = await _collect_all_pages(handlers)

        assert len(pages) >= 3
        for page in pages[:-1]:
            assert len(page.tools) == DEFAULT_TOOLS_PAGE_SIZE
            assert page.next_cursor is not None
        assert 1 <= len(pages[-1].tools) <= DEFAULT_TOOLS_PAGE_SIZE
        assert pages[-1].next_cursor is None

        names = [tool.name for tool in tools]
        assert names == sorted(names)
        assert len(names) == len(set(names))

        total_slim_output_bytes = 0
        for page in pages:
            page_wire = page.model_dump_json(by_alias=True, exclude_none=True).encode(
                "utf-8"
            )
            assert len(page_wire) < 250 * 1024
            for tool in page.tools:
                assert tool.output_schema is not None
                Draft202012Validator.check_schema(tool.output_schema)
                assert tool.output_schema.get("type") == "object"
                assert tool.output_schema.get("additionalProperties") is True
                assert "$defs" not in tool.output_schema
                total_slim_output_bytes += len(
                    json.dumps(tool.output_schema, separators=(",", ":")).encode("utf-8")
                )
        assert total_slim_output_bytes < 150 * 1024

        looked_up = await sidecar.lookup_tool("mol_save_view", portable_names=True)
        assert looked_up is not None
        full_spec = agent_tool_registry.require("mol_save_view").spec
        assert looked_up["outputSchema"] == full_spec.outputs
        assert looked_up["inputSchema"] == full_spec.inputs
        slim_tool = next(tool for tool in tools if tool.name == "mol_save_view")
        assert len(json.dumps(slim_tool.output_schema)) < len(
            json.dumps(looked_up["outputSchema"])
        )

        invalid_cursors = [
            "",
            "not-valid-base64!!!",
            _encode_cursor([]),
            _encode_cursor({"offset": -1, "v": 1}),
            _encode_cursor({"offset": 0, "v": 2}),
            _encode_cursor({"offset": True, "v": 1}),
            _encode_cursor({"offset": 0, "v": 1, "extra": 1}),
            _encode_cursor({"offset": len(tools), "v": 1}),
            _encode_cursor({"offset": len(tools) + 50, "v": 1}),
        ]
        for bad_cursor in invalid_cursors:
            with pytest.raises(MCPError) as exc_info:
                await handlers.list_tools(
                    _ctx(), types.PaginatedRequestParams(cursor=bad_cursor)
                )
            assert exc_info.value.error.code == -32602
            assert "Invalid pagination cursor." in exc_info.value.error.message


@pytest.mark.asyncio
async def test_default_local_mcp_scopes_have_zero_capability_drift(
    mcp_smoke_env, monkeypatch: pytest.MonkeyPatch
):
    client: TestClient = mcp_smoke_env["client"]
    local_api_key = mcp_smoke_env["local_api_key"]
    local_grant_id = mcp_smoke_env["local_grant_id"]
    options = CompanionOptions(
        api_url="http://127.0.0.1:8000",
        api_key=local_api_key,
        agent_identity=local_grant_id,
        portable_tool_names=True,
    )
    async with SidecarClient(options, transport=httpx.ASGITransport(app=app)) as sidecar:
        handlers = CompanionHandlers(sidecar, options)
        _pages, tools = await _collect_all_pages(handlers)
        advertised = {tool.name for tool in tools}

        core_biology_tools = (
            "run_msa",
            "analyze_clone",
            "analyze_ngs_reads",
            "start_variant_calls",
            "search_primer_matches",
        )
        for name in core_biology_tools:
            assert name in advertised
            spec = agent_tool_registry.require(name).spec
            assert has_required_capabilities(
                sorted(DEFAULT_LOCAL_MCP_SCOPES), spec.required_capabilities
            )
            call = client.post(
                "/mcp/call",
                json={"name": name, "arguments": {}},
                headers={"X-DNAForge-API-Key": local_api_key},
            )
            assert call.status_code != 403
            assert call.json().get("error", {}).get("code") != "INSUFFICIENT_SCOPE"

        gated_tools = (
            ("configure_external_agent_access", "configure_external_agent_access"),
            ("compute.submit", "compute_submit"),
            ("compute.cancel", "compute_cancel"),
            ("manage_remote_host", "manage_remote_host"),
            ("echo", "echo"),
        )
        for canonical_name, portable_name in gated_tools:
            assert canonical_name not in advertised
            assert portable_name not in advertised
            assert (
                await sidecar.lookup_tool(portable_name, portable_names=True) is None
            )
            spec = agent_tool_registry.require(canonical_name).spec
            assert not has_required_capabilities(
                sorted(DEFAULT_LOCAL_MCP_SCOPES), spec.required_capabilities
            )

    echo_call = client.post(
        "/mcp/call",
        json={"name": "echo", "arguments": {"message": "denied"}},
        headers={"X-DNAForge-API-Key": local_api_key},
    )
    assert echo_call.status_code == 403
    assert echo_call.json()["error"]["code"] == "INSUFFICIENT_SCOPE"

    cancel_op_call = client.post(
        "/mcp/call",
        json={"name": "operations.request_cancel", "arguments": {"operationId": "op-1"}},
        headers={"X-DNAForge-API-Key": local_api_key},
    )
    assert cancel_op_call.status_code == 403
    assert cancel_op_call.json()["error"]["code"] == "INSUFFICIENT_SCOPE"

    monkeypatch.setenv("DNAFORGE_RENDERER_BRIDGE_URL", "http://127.0.0.1:7777")
    monkeypatch.setenv("DNAFORGE_RENDERER_BRIDGE_TOKEN", "smoke-renderer-secret")

    async def renderer_scope_gate(_self, _url, json, headers):
        provided = json_module_loads(headers["X-DNAForge-Agent-Capabilities"])
        spec = agent_tool_registry.require(json["tool_name"]).spec
        if not has_required_capabilities(provided, spec.required_capabilities):
            return httpx.Response(
                403,
                json={
                    "ok": False,
                    "error": {
                        "code": "INSUFFICIENT_SCOPE",
                        "message": "Renderer rejected unauthorized tool call.",
                        "retriable": False,
                        "details": {
                            "required": spec.required_capabilities,
                            "provided": provided,
                        },
                    },
                    "audit_id": "smoke-renderer-audit",
                },
            )
        raise AssertionError(
            f"Gated tool {json['tool_name']} unexpectedly satisfied capabilities"
        )

    json_module_loads = json.loads
    monkeypatch.setattr(httpx.AsyncClient, "post", renderer_scope_gate)

    gated_renderer_calls = [
        ("configure_external_agent_access", {}),
        ("compute.submit", {"provider": "tamarind", "tool_id": "alphafold", "settings": {}}),
        ("compute.cancel", {"provider": "tamarind", "remote_id": "job-1", "tool_id": "alphafold"}),
        ("manage_remote_host", {"action": "forget", "endpointId": "host-1"}),
    ]
    for tool_name, arguments in gated_renderer_calls:
        response = client.post(
            "/mcp/call",
            json={"name": tool_name, "arguments": arguments},
            headers={"X-DNAForge-API-Key": local_api_key},
        )
        body = response.json()
        assert body["ok"] is False
        assert body["error"]["code"] == "INSUFFICIENT_SCOPE"


def test_auth_headers_and_empty_capability_attenuation(mcp_smoke_env):
    client: TestClient = mcp_smoke_env["client"]
    local_api_key = mcp_smoke_env["local_api_key"]
    local_grant_id = mcp_smoke_env["local_grant_id"]

    missing = client.post("/mcp/discover", json={})
    assert missing.status_code == 401

    invalid = client.post(
        "/mcp/discover",
        json={},
        headers={"X-DNAForge-API-Key": "dna_key_invalid_smoke"},
    )
    assert invalid.status_code == 401

    attenuated = client.post(
        "/mcp/discover",
        json={"compactOutputSchemas": True},
        headers={
            "X-DNAForge-API-Key": local_api_key,
            "X-DNAForge-Agent-Capabilities": "[]",
        },
    )
    assert attenuated.status_code == 200
    assert attenuated.json()["tools"] == []

    revoked = client.delete(
        f"/agent-grants/{local_grant_id}",
        headers={
            "X-DNAForge-Session": SESSION_TOKEN,
            "X-DNAForge-Operation-Authority": HUMAN_TOKEN,
        },
    )
    assert revoked.status_code == 200

    after_revoke = client.post(
        "/mcp/discover",
        json={},
        headers={"X-DNAForge-API-Key": local_api_key},
    )
    assert after_revoke.status_code == 401
    assert after_revoke.json()["error"]["code"] == "GRANT_REVOKED"


@pytest.mark.asyncio
async def test_open_world_hints_on_external_network_and_compute_tools(mcp_smoke_env):
    options = CompanionOptions(
        api_url="http://127.0.0.1:8000",
        api_key=mcp_smoke_env["wildcard_key"],
        agent_identity="smoke-wildcard-agent",
        portable_tool_names=True,
    )
    async with SidecarClient(options, transport=httpx.ASGITransport(app=app)) as sidecar:
        handlers = CompanionHandlers(sidecar, options)
        _pages, tools = await _collect_all_pages(handlers)
        by_name = {tool.name: tool for tool in tools}

    for external_tool in (
        "external_fetch",
        "compute_listProviders",
        "compute_listTools",
        "compute_getSchema",
        "compute_validate",
        "compute_estimate",
        "compute_submit",
        "compute_status",
        "compute_cancel",
        "compute_importResult",
        "capture_paper_url",
        "mol_open_drawer",
        "mol_open_tab",
        "protein_get_context",
        "save_active_residue_selection",
        "apply_saved_residue_selection",
        "add_indexed_bigwig_url",
        "import_genome_sources",
        "compose_indexed_track_view",
        "track_views",
        "import_sequence",
        "design_primers",
        "inspect_variant_call",
        "inspect_sequence_variant",
        "import_review",
        "report_app_feedback",
    ):
        tool = by_name[external_tool]
        assert tool.annotations is not None
        assert tool.annotations.open_world_hint is True, external_tool

    for local_tool in ("get_workspace", "list_files", "external_xref", "echo"):
        tool = by_name[local_tool]
        assert tool.annotations is not None
        assert tool.annotations.open_world_hint is False, local_tool


def test_dnaforge_cli_workspace_env_fallback_and_flag_precedence(
    monkeypatch: pytest.MonkeyPatch,
):
    observed: list[str | None] = []

    def fake_run_external_mcp(
        *, packaged_executable, workspace, runtime=None, launch_if_needed=False
    ):
        del packaged_executable, runtime, launch_if_needed
        observed.append(workspace)
        return 0

    monkeypatch.setattr(dnaforge_cli, "run_external_mcp", fake_run_external_mcp)
    monkeypatch.setenv("DNAFORGE_WORKSPACE_PATH", "/tmp/env-workspace")

    assert dnaforge_cli.main(["mcp"]) == 0
    assert observed[-1] == "/tmp/env-workspace"

    assert dnaforge_cli.main(["mcp", "--workspace", "/tmp/explicit-workspace"]) == 0
    assert observed[-1] == "/tmp/explicit-workspace"

    monkeypatch.delenv("DNAFORGE_WORKSPACE_PATH", raising=False)
    assert dnaforge_cli.main(["mcp"]) == 0
    assert observed[-1] is None


@pytest.mark.asyncio
async def test_external_mcp_workspace_env_fallback_and_explicit_precedence(
    monkeypatch: pytest.MonkeyPatch,
):
    seen: list[str | None] = []

    class FakeClient:
        def __init__(self, *, requested_workspace, **_kwargs):
            seen.append(requested_workspace)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

    async def fake_run_stdio(_sidecar, _options):
        return None

    monkeypatch.setattr(external_mcp, "AppOwnedMcpClient", FakeClient)
    monkeypatch.setattr(external_mcp, "run_stdio_server", fake_run_stdio)
    monkeypatch.setenv("DNAFORGE_WORKSPACE_PATH", "/tmp/terminal-workspace")

    await external_mcp.run_external_mcp(packaged_executable=None, workspace=None)
    assert seen[-1] == "/tmp/terminal-workspace"

    await external_mcp.run_external_mcp(
        packaged_executable=None, workspace="/tmp/flag-workspace"
    )
    assert seen[-1] == "/tmp/flag-workspace"

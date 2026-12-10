import asyncio
import sqlite3
from contextlib import closing
from datetime import datetime, timezone

import pytest

from scripts import verify_packaged_mcp


class _RecordingConnection:
    def __init__(self) -> None:
        self.executions: list[tuple[str, tuple[str, str]]] = []
        self.committed = False
        self.closed = False
        self.rowcount = 1

    def execute(self, sql: str, parameters: tuple[str, str]) -> "_RecordingConnection":
        self.executions.append((sql, parameters))
        return self

    def commit(self) -> None:
        self.committed = True

    def close(self) -> None:
        self.closed = True


def test_expire_agent_identity_closes_sqlite_before_temp_cleanup(
    monkeypatch, tmp_path
) -> None:
    connection = _RecordingConnection()
    monkeypatch.setattr(
        verify_packaged_mcp.sqlite3,
        "connect",
        lambda _path: connection,
    )

    verify_packaged_mcp._expire_agent_identity(
        tmp_path / "control-plane.sqlite3",
        "packaged-mcp-expired-agent",
    )

    assert connection.committed is True
    assert connection.closed is True
    assert len(connection.executions) == 1
    sql, parameters = connection.executions[0]
    assert sql == "UPDATE agent_identity SET expires_at = ? WHERE id = ?"
    expired_at, identity = parameters
    assert identity == "packaged-mcp-expired-agent"
    assert datetime.fromisoformat(expired_at) < datetime.now(timezone.utc)


def test_expire_agent_identity_updates_exact_real_sqlite_row(tmp_path) -> None:
    db_path = tmp_path / "control-plane.sqlite3"
    with closing(sqlite3.connect(db_path)) as connection:
        connection.execute(
            "CREATE TABLE agent_identity (id TEXT PRIMARY KEY, expires_at TEXT)"
        )
        connection.execute(
            "INSERT INTO agent_identity (id, expires_at) VALUES (?, ?)",
            ("packaged-mcp-expired-agent", "2099-01-01T00:00:00+00:00"),
        )
        connection.commit()

    verify_packaged_mcp._expire_agent_identity(
        db_path,
        "packaged-mcp-expired-agent",
    )

    with closing(sqlite3.connect(db_path)) as connection:
        row = connection.execute("SELECT id, expires_at FROM agent_identity").fetchone()
    assert row is not None
    identity, expired_at = row
    assert identity == "packaged-mcp-expired-agent"
    assert datetime.fromisoformat(expired_at) < datetime.now(timezone.utc)
    db_path.unlink()
    assert db_path.exists() is False


def test_expire_agent_identity_rejects_missing_row(tmp_path) -> None:
    db_path = tmp_path / "control-plane.sqlite3"
    with closing(sqlite3.connect(db_path)) as connection:
        connection.execute(
            "CREATE TABLE agent_identity (id TEXT PRIMARY KEY, expires_at TEXT)"
        )
        connection.commit()

    with pytest.raises(
        verify_packaged_mcp.ProbeFailure,
        match="expected one agent_identity row",
    ):
        verify_packaged_mcp._expire_agent_identity(db_path, "missing-agent")


def test_frozen_sidecar_grants_revocation_human_operation_authority(
    monkeypatch, tmp_path
) -> None:
    from fastapi import Depends, FastAPI

    from src.security.local_access import LocalAccessMiddleware
    from src.security.operation_authority import require_human_operation_authority
    from tests.sidecar_test_client import AuthenticatedSidecarTestClient

    sidecar = verify_packaged_mcp.frozen_sidecar_env(
        identity="packaged-mcp-real-agent",
        capabilities=verify_packaged_mcp.REAL_CAPABILITIES,
        db_path=tmp_path / "control-plane.sqlite3",
        data_dir=tmp_path / "data",
        binaries_dir=tmp_path / "binaries",
    )
    for name in ("DNAFORGE_HUMAN_OPERATION_TOKEN", "DNAFORGE_MCP_SESSION_TOKEN"):
        monkeypatch.setenv(name, sidecar[name])
    app = FastAPI()
    app.add_middleware(LocalAccessMiddleware)

    @app.delete(
        "/agent-grants/{grant_id}",
        dependencies=[Depends(require_human_operation_authority)],
    )
    def revoke(grant_id: str) -> dict[str, bool]:
        return {"ok": True}

    response = AuthenticatedSidecarTestClient(app).delete(
        "/agent-grants/packaged-mcp-real-agent",
        headers=verify_packaged_mcp.OPERATION_HEADERS,
    )

    assert response.status_code == 200
    assert "DNAFORGE_HUMAN_OPERATION_TOKEN" not in verify_packaged_mcp.probe_env(
        "http://127.0.0.1:1"
    )



class _PagedToolClient:
    def __init__(self, pages: list[tuple[list[str], str | None]]) -> None:
        self.pages = pages
        self.cursors: list[str | None] = []

    async def list_tools(self, *, cursor: str | None = None, cache_mode: str = "use"):
        self.cursors.append(cursor)
        names, next_cursor = self.pages[len(self.cursors) - 1]
        return verify_packaged_mcp.types.ListToolsResult(
            tools=[
                verify_packaged_mcp.types.Tool(name=name, inputSchema={"type": "object"})
                for name in names
            ],
            nextCursor=next_cursor,
        )


def test_tool_discovery_reads_every_page() -> None:
    client = _PagedToolClient([(["echo"], "page-2"), (["artifact.register"], None)])

    names = asyncio.run(verify_packaged_mcp._all_tool_names(client))

    assert names == ["echo", "artifact.register"]
    assert client.cursors == [None, "page-2"]


def test_tool_discovery_stops_an_endless_cursor() -> None:
    client = _PagedToolClient([(["echo"], "again")] * 3)

    with pytest.raises(verify_packaged_mcp.ProbeFailure):
        asyncio.run(verify_packaged_mcp._all_tool_names(client, max_pages=3))

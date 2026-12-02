from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from src.compute.service import ComputeService
from src.control_plane import initialize_control_plane
from src.external.contract import Capability
from src.external.service import ExternalResourcesService
from src.routes import compute as compute_routes
from src.routes import external as external_routes
from src.routes.mcp_auth import MCP_GRANT_CAPABILITIES_ENV, MCP_GRANT_IDENTITY_ENV


@pytest.fixture
def external_app(tmp_path, monkeypatch):
    store = initialize_control_plane(tmp_path / "external_caps.sqlite3")
    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", "cap-session")
    monkeypatch.delenv(MCP_GRANT_CAPABILITIES_ENV, raising=False)
    monkeypatch.delenv(MCP_GRANT_IDENTITY_ENV, raising=False)

    client = httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: httpx.Response(200)))
    service = ExternalResourcesService(store, client=client)
    external_routes.set_service(service)

    compute_service = ComputeService(manifests=[])
    compute_routes.set_service(compute_service)

    app = FastAPI()
    app.include_router(external_routes.router)
    app.include_router(compute_routes.router)
    try:
        yield app, store, service
    finally:
        external_routes.set_service(None)
        compute_routes.set_service(None)
        store.close()


def test_session_grant_capabilities_fail_closed_when_env_unset(external_app):
    app, _store, _service = external_app
    headers = {"X-DNAForge-Session": "cap-session"}
    with TestClient(app) as client:
        xrefs = client.get(
            "/external/xrefs",
            params={"provider": "uniprot", "external_id": "P00875"},
            headers=headers,
        )
        assert xrefs.status_code == 403
        assert xrefs.json()["detail"]["error"] == "capability_denied"

        poster = client.get(
            "/external/structure/poster/pdb/1RBL/assembly",
            headers=headers,
        )
        assert poster.status_code == 403
        assert poster.json()["detail"]["error"] == "capability_denied"

        af_poster = client.get(
            "/external/structure/poster/alphafold/P00875/F1/v4",
            headers=headers,
        )
        assert af_poster.status_code == 403
        assert af_poster.json()["detail"]["error"] == "capability_denied"


def test_structure_poster_routes_forward_resolved_grant_capabilities(
    external_app, monkeypatch
):
    app, _store, service = external_app
    monkeypatch.setattr(
        external_routes,
        "_enforce_session_grant_capabilities",
        lambda _required: [],
    )
    headers = {"X-DNAForge-Session": "cap-session"}
    with TestClient(app) as client:
        r1 = client.get("/external/structure/poster/pdb/1RBL/assembly-1", headers=headers)
        r2 = client.get(
            "/external/structure/poster/alphafold/P00875/F1/v4", headers=headers
        )
    assert r1.status_code == 403
    assert r1.json()["detail"]["error"] == "capability_denied"
    assert r2.status_code == 403
    assert r2.json()["detail"]["error"] == "capability_denied"


def test_narrowed_sqlite_agent_identity_scope_restricts_external_and_compute_routes(
    external_app, monkeypatch
):
    app, store, _service = external_app
    monkeypatch.setenv(MCP_GRANT_CAPABILITIES_ENV, "*")
    monkeypatch.setenv(MCP_GRANT_IDENTITY_ENV, "restricted-agent")
    store.ensure_agent_identity(
        "restricted-agent",
        scope=[Capability.EXTERNAL_FETCH_ANNOTATION.value],
    )

    headers = {"X-DNAForge-Session": "cap-session"}
    with TestClient(app) as client:
        denied_xref = client.get(
            "/external/xrefs",
            params={"provider": "uniprot", "external_id": "P00875"},
            headers=headers,
        )
        assert denied_xref.status_code == 403
        assert denied_xref.json()["detail"]["error"] == "capability_denied"

        denied_poster = client.get(
            "/external/structure/poster/pdb/1RBL/assembly-1",
            headers=headers,
        )
        assert denied_poster.status_code == 403
        assert denied_poster.json()["detail"]["error"] == "capability_denied"

        denied_compute = client.post(
            "/compute/providers/validate-manifest",
            headers=headers,
            json={
                "manifest": {},
                "granted_capabilities": ["external-compute:discover"],
            },
        )
        assert denied_compute.status_code == 403
        assert denied_compute.json()["detail"]["error"] == "capability_denied"


@pytest.mark.parametrize("raw_range", ["bytes=abc", "bytes=", "bytes=0-10-20"])
def test_parse_native_byte_range_returns_416_for_malformed_header(raw_range):
    with pytest.raises(HTTPException) as exc_info:
        external_routes._parse_native_byte_range(raw_range, byte_length=1024)
    assert exc_info.value.status_code == 416
    assert exc_info.value.headers == {"Content-Range": "bytes */1024"}

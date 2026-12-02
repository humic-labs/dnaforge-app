from __future__ import annotations

import hashlib
import hmac
import os
import socket
import struct
from pathlib import Path

import httpx
import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.compute.contract import ProviderUnavailableError
from src.compute.manifests import load_manifests
from src.compute.mcp_binding import McpProviderBinding
from src.control_plane.store import ControlPlaneStore
from src.external.contract import FetchOptions, ProviderContractError
from src.external.providers.ucsc import UcscProvider
from src.external.service import ExternalResourcesService
from src.routes import external as external_routes
from src.routes import tiles as tiles_routes
from src.services import pileup

BIGWIG_MAGIC = struct.pack("<I", 0x888FFC26)


async def _loopback_resolver(
    _host: str, port: int, *, type: socket.SocketKind
) -> list[tuple]:
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]


async def _public_then_private_resolver(
    host: str, port: int, *, type: socket.SocketKind
) -> list[tuple]:
    ip = "169.254.169.254" if "internal" in host else "93.184.216.34"
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]


def _hmac_hex(secret: str, path: Path) -> str:
    canonical_path = os.path.realpath(os.path.abspath(str(path)))
    payload = ("dnaforge.local-indexed-track-authority.v1\0" + canonical_path).encode(
        "utf-8"
    )
    return hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()


@pytest.mark.asyncio
async def test_ucsc_hub_text_blocks_private_dns_and_internal_redirects() -> None:
    seen: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.host == "hub.example.org":
            return httpx.Response(
                302, headers={"Location": "http://internal.example.org/meta"}
            )
        return httpx.Response(200, text="secret")

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        provider_private = UcscProvider(client=client, resolver=_loopback_resolver)
        with pytest.raises(ProviderContractError):
            await provider_private._fetch_hub_text(
                "https://127.0.0.1.nip.io/hub.txt", opts=FetchOptions()
            )
        assert seen == []

        provider_redirect = UcscProvider(
            client=client, resolver=_public_then_private_resolver
        )
        with pytest.raises(ProviderContractError):
            await provider_redirect._fetch_hub_text(
                "https://hub.example.org/hub.txt", opts=FetchOptions()
            )
        assert seen == ["https://hub.example.org/hub.txt"]
    finally:
        await client.aclose()


def _mcp_manifest():
    manifests_dir = (
        Path(__file__).resolve().parents[3]
        / "packages"
        / "core"
        / "compute-endpoints"
        / "manifests"
    )
    return load_manifests(manifests_dir)["tamarind"]


@pytest.mark.asyncio
async def test_compute_mcp_download_blocks_private_dns_and_http_or_private_redirects() -> (
    None
):
    seen: list[str] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(str(request.url))
        if request.url.path == "/to-http":
            return httpx2.Response(
                302, headers={"Location": "http://results.example.org/bundle.zip"}
            )
        if request.url.path == "/to-internal":
            return httpx2.Response(
                302, headers={"Location": "https://internal.example.org/secret"}
            )
        return httpx2.Response(200, content=b"ok")

    def factory() -> httpx2.AsyncClient:
        return httpx2.AsyncClient(transport=httpx2.MockTransport(handler))

    binding_private = McpProviderBinding(
        _mcp_manifest(),
        download_client_factory=factory,
        resolver=_loopback_resolver,
    )
    with pytest.raises(ProviderUnavailableError):
        await binding_private._download("https://127.0.0.1.nip.io/bundle.zip")
    assert seen == []

    binding_redirect = McpProviderBinding(
        _mcp_manifest(),
        download_client_factory=factory,
        resolver=_public_then_private_resolver,
    )
    with pytest.raises(ProviderUnavailableError):
        await binding_redirect._download("https://results.example.org/to-http")
    assert seen == ["https://results.example.org/to-http"]

    seen.clear()
    with pytest.raises(ProviderUnavailableError):
        await binding_redirect._download("https://results.example.org/to-internal")
    assert seen == ["https://results.example.org/to-internal"]


@pytest.mark.parametrize(
    "url",
    [
        "https://ftp.1000genomes.ebi.ac.uk/vol1/ftp/x/NA12878.cram",
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:6379/evil.bam",
        "http://127.0.0.1:8123/external/range-proxy/source.bam",
        "s3://giab/HG002.bam",
        "gs://genomics-public-data/x.bam",
        "ftp://example.org/x.bam",
    ],
)
def test_pileup_and_tiles_reject_unadmitted_remote_urls(url: str) -> None:
    with pytest.raises(ValueError):
        pileup._resolve_bam_path(url)
    with pytest.raises(ValueError):
        pileup._resolve_index_path(url)

    app = FastAPI()
    app.include_router(tiles_routes.router)
    with TestClient(app) as client:
        response = client.post("/tiles/alignment/header", json={"bamPath": url})
    assert response.status_code == 422, response.text


def test_local_path_authority_cannot_be_forged_with_session_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local_source = tmp_path / "signal.bw"
    local_source.write_bytes(BIGWIG_MAGIC + bytes(128))
    session_token = "delegated-mcp-session-secret"
    authority_secret = "main-process-only-authority-secret"

    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", session_token)
    monkeypatch.setenv("DNAFORGE_MCP_GRANT_CAPABILITIES", "*")
    monkeypatch.delenv("DNAFORGE_LOCAL_PATH_AUTHORITY_SECRET", raising=False)
    monkeypatch.delenv("DNAFORGE_HUMAN_OPERATION_TOKEN", raising=False)

    store = ControlPlaneStore(tmp_path / "control.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _req: httpx.Response(404))
    )
    service = ExternalResourcesService(store, client=http_client)
    external_routes.set_service(service)

    app = FastAPI()
    app.include_router(external_routes.router)
    try:
        with TestClient(
            app, headers={"X-DNAForge-Session": session_token}
        ) as client:
            forged_without_secret = client.post(
                "/external/indexed-tracks/admit",
                json={
                    "source_kind": "path",
                    "source": str(local_source),
                    "local_path_authority": _hmac_hex(session_token, local_source),
                    "format_id": "bigwig",
                    "provenance_id": "forged-test",
                },
            )
            assert forged_without_secret.status_code in {403, 503}

            monkeypatch.setenv("DNAFORGE_LOCAL_PATH_AUTHORITY_SECRET", authority_secret)
            forged_with_session = client.post(
                "/external/indexed-tracks/admit",
                json={
                    "source_kind": "path",
                    "source": str(local_source),
                    "local_path_authority": _hmac_hex(session_token, local_source),
                    "format_id": "bigwig",
                    "provenance_id": "forged-test",
                },
            )
            assert forged_with_session.status_code == 403

            valid = client.post(
                "/external/indexed-tracks/admit",
                json={
                    "source_kind": "path",
                    "source": str(local_source),
                    "local_path_authority": _hmac_hex(authority_secret, local_source),
                    "format_id": "bigwig",
                    "provenance_id": "valid-test",
                },
            )
            assert valid.status_code == 200, valid.text
    finally:
        external_routes.set_service(None)
        store.close()

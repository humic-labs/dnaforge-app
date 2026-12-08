from __future__ import annotations

import hashlib
import socket

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.control_plane.store import ControlPlaneStore
from src.external.origin_control import OriginControlPlane, classify_origin
from src.external.remote_range import RemoteRangeService, RemoteRangeSourceError
from src.external.replica_router import (
    DEFAULT_EDGE_CACHE_BASE_URL,
    EDGE_CACHE_ENV_VAR,
    ReplicaRouter,
    resolve_default_edge_cache_base_url,
    verify_mirror_probe,
)
from src.external.service import UCSC_REMOTE_RANGE_HOSTS, ExternalResourcesService
from src.routes import external as external_routes
from src.routes.external import router as external_router

BIGWIG_MAGIC = bytes.fromhex("26fc8f88")
TEST_TOKEN = "test-replica-session-token"


def _make_bigwig_payload(size: int = 200_000, tag: bytes = b"V1") -> bytes:
    header = BIGWIG_MAGIC + tag + bytes(64 - 4 - len(tag))
    body = bytes((i * 31 + 7) % 251 for i in range(size - 64))
    return header + body


async def _public_resolver(host: str, port: int, *, type: socket.SocketKind = socket.SOCK_STREAM):
    ip = "93.184.216.34" if "euro" not in host else "93.184.216.35"
    return [(socket.AF_INET, type, 0, "", (ip, port))]


def _serve_bytes_response(
    payload: bytes,
    request: httpx.Request,
    *,
    etag: str = '"bw-v1"',
) -> httpx.Response:
    range_header = request.headers["range"]
    start_str, end_str = range_header.removeprefix("bytes=").split("-")
    start, end = int(start_str), int(end_str)
    chunk = payload[start : end + 1]
    return httpx.Response(
        206,
        content=chunk,
        headers={
            "Content-Range": f"bytes {start}-{start + len(chunk) - 1}/{len(payload)}",
            "ETag": etag,
        },
    )


def test_replica_router_candidates_and_verification_rules():
    control = OriginControlPlane()
    router = ReplicaRouter(control)

    candidates = router.candidate_urls(
        "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
    )
    assert candidates == (
        "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",
        "https://hgdownload-euro.soe.ucsc.edu/gbdb/hg38/signal.bw",
    )

    signed_candidates = router.candidate_urls(
        "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw?X-Amz-Signature=abc",
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
    )
    assert signed_candidates == (
        "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw?X-Amz-Signature=abc",
    )

    auth_candidates = router.candidate_urls(
        "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
        has_authorization=True,
    )
    assert auth_candidates == ("https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",)

    restricted = router.candidate_urls(
        "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",
        allowed_hosts=frozenset({"hgdownload.soe.ucsc.edu"}),
    )
    assert restricted == ("https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",)

    probe = BIGWIG_MAGIC + bytes(60)
    probe_hash = hashlib.sha256(probe).hexdigest()
    assert verify_mirror_probe(
        expected_byte_length=1000,
        expected_probe_sha256=probe_hash,
        expected_format="bigwig",
        mirror_probe=probe,
        mirror_total_length=1000,
        mirror_format="bigwig",
    ) == (True, None)

    ok_len, reason_len = verify_mirror_probe(
        expected_byte_length=1000,
        expected_probe_sha256=probe_hash,
        expected_format="bigwig",
        mirror_probe=probe,
        mirror_total_length=1001,
        mirror_format="bigwig",
    )
    assert not ok_len
    assert "length" in (reason_len or "").lower()

    ok_hash, reason_hash = verify_mirror_probe(
        expected_byte_length=1000,
        expected_probe_sha256=probe_hash,
        expected_format="bigwig",
        mirror_probe=BIGWIG_MAGIC + b"\xff" + bytes(59),
        mirror_total_length=1000,
        mirror_format="bigwig",
    )
    assert not ok_hash
    assert "digest" in (reason_hash or "").lower()


@pytest.mark.asyncio
async def test_mid_session_failover_verifies_mirror_and_recovers_to_primary():
    payload = _make_bigwig_payload()
    now = [1000.0]
    primary_down = [False]
    hosts_hit: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.headers.get("host") or request.url.host
        hosts_hit.append(host)
        if host == "hgdownload.soe.ucsc.edu":
            if primary_down[0]:
                return httpx.Response(503)
            return _serve_bytes_response(payload, request, etag='"us-v1"')
        if host == "hgdownload-euro.soe.ucsc.edu":
            return _serve_bytes_response(payload, request, etag='"eu-v1"')
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        clock=lambda: now[0],
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
        primary_recovery_probe_s=30.0,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",
            expected_format="bigwig",
            provenance_id="ucsc:k562",
        )
        assert grant.source_uri == "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw"

        primary_down[0] = True
        read_1 = await service.read(grant.source_token, 65_536, 1024)
        assert read_1 == payload[65_536 : 65_536 + 1024]
        stats = service.replica_stats()
        assert stats.failovers == 1
        assert stats.verified_mirrors == 1
        assert stats.rejected_mirrors == 0

        primary_down[0] = False
        now[0] += 35.0
        await service.origin_control.reset_origin("https://hgdownload.soe.ucsc.edu:443")
        read_2 = await service.read(grant.source_token, 131_072, 512)
        assert read_2 == payload[131_072 : 131_072 + 512]
        assert service.replica_stats().primary_recoveries == 1
        assert hosts_hit[-1] == "hgdownload.soe.ucsc.edu"
    finally:
        await service.aclose()
        await client.aclose()


@pytest.mark.asyncio
async def test_admission_time_failover_uses_mirror_while_preserving_logical_uri():
    payload = _make_bigwig_payload()

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.headers.get("host") or request.url.host
        if host == "hgdownload.soe.ucsc.edu":
            return httpx.Response(503)
        if host == "hgdownload-euro.soe.ucsc.edu":
            return _serve_bytes_response(payload, request, etag='"eu-v1"')
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/adipose.bw",
            expected_format="bigwig",
            provenance_id="ucsc:adipose",
        )
        assert grant.source_uri == "https://hgdownload.soe.ucsc.edu/gbdb/hg38/adipose.bw"
        assert grant.byte_length == len(payload)
        assert service.replica_stats().failovers == 1

        data = await service.read(grant.source_token, 1024, 256)
        assert data == payload[1024 : 1024 + 256]
    finally:
        await service.aclose()
        await client.aclose()


@pytest.mark.asyncio
async def test_mirror_with_mismatched_content_is_rejected_and_never_served():
    primary_payload = _make_bigwig_payload(size=100_000, tag=b"V1")
    tampered_mirror_payload = _make_bigwig_payload(size=100_000, tag=b"V2")
    primary_down = [False]
    mirror_ranges: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.headers.get("host") or request.url.host
        if host == "hgdownload.soe.ucsc.edu":
            if primary_down[0]:
                return httpx.Response(503)
            return _serve_bytes_response(primary_payload, request, etag='"us-v1"')
        if host == "hgdownload-euro.soe.ucsc.edu":
            mirror_ranges.append(request.headers["range"])
            return _serve_bytes_response(tampered_mirror_payload, request, etag='"eu-v2"')
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/a549.bw",
            expected_format="bigwig",
            provenance_id="ucsc:a549",
        )
        primary_down[0] = True
        with pytest.raises(RemoteRangeSourceError) as exc_info:
            await service.read(grant.source_token, 65_536, 512)
        assert exc_info.value.status_code == 503
        assert mirror_ranges == ["bytes=0-63"]
        assert service.replica_stats().rejected_mirrors == 1
        assert service.replica_stats().verified_mirrors == 0
    finally:
        await service.aclose()
        await client.aclose()


@pytest.mark.asyncio
async def test_primary_404_and_source_mutation_never_fail_over_to_mirror():
    primary_payload = _make_bigwig_payload(size=100_000, tag=b"V1")
    mirror_hits = 0
    primary_mode = ["ok"]

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal mirror_hits
        host = request.headers.get("host") or request.url.host
        if host == "hgdownload-euro.soe.ucsc.edu":
            mirror_hits += 1
            return _serve_bytes_response(primary_payload, request, etag='"eu-v1"')
        if primary_mode[0] == "404":
            return httpx.Response(404)
        if primary_mode[0] == "mutated":
            return _serve_bytes_response(primary_payload, request, etag='"us-v2"')
        return _serve_bytes_response(primary_payload, request, etag='"us-v1"')

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/track.bw",
            expected_format="bigwig",
            provenance_id="ucsc:track",
        )

        primary_mode[0] = "404"
        with pytest.raises(RemoteRangeSourceError) as exc_404:
            await service.read(grant.source_token, 65_536, 128)
        assert exc_404.value.status_code == 404
        assert mirror_hits == 0

        primary_mode[0] = "mutated"
        with pytest.raises(RemoteRangeSourceError) as exc_mut:
            await service.read(grant.source_token, 65_536, 128)
        assert exc_mut.value.failure_kind == "source_changed"
        assert mirror_hits == 0
    finally:
        await service.aclose()
        await client.aclose()


def test_origins_health_route_exposes_replica_stats(tmp_path, monkeypatch):
    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", TEST_TOKEN)
    store = ControlPlaneStore(tmp_path / "replica-health.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _req: httpx.Response(200))
    )
    service = ExternalResourcesService(store, client=http_client)
    external_routes.set_service(service)
    app = FastAPI()
    app.include_router(external_router)
    client = TestClient(app, headers={"X-DNAForge-Session": TEST_TOKEN})
    try:
        response = client.get("/external/origins/health")
        assert response.status_code == 200
        body = response.json()
        assert body["replicas"] == {
            "failovers": 0,
            "verified_mirrors": 0,
            "rejected_mirrors": 0,
            "primary_recoveries": 0,
        }
    finally:
        external_routes.set_service(None)  # type: ignore[arg-type]


def test_edge_cache_classification_env_and_url_eligibility(monkeypatch):
    assert classify_origin("https://tracks-cache.dnaforge.com:443") == "cdn"

    monkeypatch.delenv(EDGE_CACHE_ENV_VAR, raising=False)
    monkeypatch.delenv("DNAFORGE_ALLOW_PRIVATE_REMOTE_RANGE_FOR_TESTS", raising=False)
    assert resolve_default_edge_cache_base_url() is None

    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    assert resolve_default_edge_cache_base_url() == DEFAULT_EDGE_CACHE_BASE_URL

    monkeypatch.setenv(EDGE_CACHE_ENV_VAR, "off")
    assert resolve_default_edge_cache_base_url() is None

    monkeypatch.setenv(EDGE_CACHE_ENV_VAR, "https://tracks-cache.dnaforge.com/")
    assert resolve_default_edge_cache_base_url() == "https://tracks-cache.dnaforge.com"

    control = OriginControlPlane()
    router = ReplicaRouter(control, edge_cache_base_url=DEFAULT_EDGE_CACHE_BASE_URL)
    ucsc_url = "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw"
    encode_url = "https://encode-public.s3.amazonaws.com/2024/ENCFF001.bigWig"
    edge_ucsc = router.edge_cache_url(ucsc_url)
    assert (
        edge_ucsc
        == "https://tracks-cache.dnaforge.com/v1/range?url=https%3A%2F%2Fhgdownload.soe.ucsc.edu%2Fgbdb%2Fhg38%2Fsignal.bw"
    )
    assert router.is_edge_cache_url(edge_ucsc)
    assert router.edge_cache_url(edge_ucsc) is None
    assert router.edge_cache_url(encode_url) is not None
    assert router.edge_cache_url(ucsc_url, has_authorization=True) is None
    assert router.edge_cache_url(f"{ucsc_url}?X-Amz-Signature=secret") is None
    assert router.edge_cache_url("https://private.example.org/data.bw") is None
    assert router.candidate_urls(ucsc_url, allowed_hosts=UCSC_REMOTE_RANGE_HOSTS) == (
        edge_ucsc,
        ucsc_url,
        "https://hgdownload-euro.soe.ucsc.edu/gbdb/hg38/signal.bw",
    )


@pytest.mark.asyncio
async def test_edge_cache_preferred_on_admit_and_read_without_weakening_allowlist():
    payload = _make_bigwig_payload()
    hosts_hit: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.headers.get("host") or request.url.host
        hosts_hit.append(host)
        if host == "tracks-cache.dnaforge.com":
            assert request.url.path == "/v1/range"
            assert (
                request.url.params.get("url")
                == "https://hgdownload.soe.ucsc.edu/gbdb/hg38/gc5Base.bw"
            )
            return _serve_bytes_response(payload, request, etag='"edge-v1"')
        return httpx.Response(500)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
        edge_cache_base_url=DEFAULT_EDGE_CACHE_BASE_URL,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/gc5Base.bw",
            expected_format="bigwig",
            provenance_id="ucsc:gc5base",
        )
        assert grant.source_uri == "https://hgdownload.soe.ucsc.edu/gbdb/hg38/gc5Base.bw"
        assert grant.byte_length == len(payload)
        assert service.replica_stats().failovers == 0

        data = await service.read(grant.source_token, 65_536, 1024)
        assert data == payload[65_536 : 65_536 + 1024]
        assert hosts_hit == ["tracks-cache.dnaforge.com", "tracks-cache.dnaforge.com"]

        with pytest.raises(RemoteRangeSourceError):
            await service.admit(
                "https://tracks-cache.dnaforge.com/v1/range?url=https%3A%2F%2Fexample.com%2Fsecret.bw",
                expected_format="bigwig",
                provenance_id="direct-edge-attempt",
            )
    finally:
        await service.aclose()
        await client.aclose()


@pytest.mark.asyncio
async def test_edge_cache_outage_falls_back_to_primary_and_mirror_then_recovers():
    payload = _make_bigwig_payload(size=262_144)
    edge_down = [False]
    primary_down = [False]
    hosts_hit: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.headers.get("host") or request.url.host
        hosts_hit.append(host)
        if host == "tracks-cache.dnaforge.com":
            if edge_down[0]:
                return httpx.Response(503)
            return _serve_bytes_response(payload, request, etag='"v1"')
        if host == "hgdownload.soe.ucsc.edu":
            if primary_down[0]:
                return httpx.Response(503)
            return _serve_bytes_response(payload, request, etag='"v1"')
        if host == "hgdownload-euro.soe.ucsc.edu":
            return _serve_bytes_response(payload, request, etag='"eu-v1"')
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
        edge_cache_base_url=DEFAULT_EDGE_CACHE_BASE_URL,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/signal.bw",
            expected_format="bigwig",
            provenance_id="ucsc:edge-fallback",
        )
        assert hosts_hit == ["tracks-cache.dnaforge.com"]

        edge_down[0] = True
        read_primary = await service.read(grant.source_token, 65_536, 1024)
        assert read_primary == payload[65_536 : 65_536 + 1024]
        assert hosts_hit[-1] == "hgdownload.soe.ucsc.edu"
        assert service.replica_stats().failovers == 0

        primary_down[0] = True
        read_mirror = await service.read(grant.source_token, 131_072, 1024)
        assert read_mirror == payload[131_072 : 131_072 + 1024]
        assert hosts_hit[-1] == "hgdownload-euro.soe.ucsc.edu"
        assert service.replica_stats().failovers == 1

        edge_down[0] = False
        await service.origin_control.reset_origin("https://tracks-cache.dnaforge.com:443")
        read_edge = await service.read(grant.source_token, 196_608, 512)
        assert read_edge == payload[196_608 : 196_608 + 512]
        assert hosts_hit[-1] == "tracks-cache.dnaforge.com"
    finally:
        await service.aclose()
        await client.aclose()


@pytest.mark.asyncio
async def test_edge_cache_admit_error_and_mismatch_fall_back_to_primary():
    payload = _make_bigwig_payload(size=131_072, tag=b"V1")
    tampered_edge = _make_bigwig_payload(size=131_072, tag=b"BAD")
    edge_mode = ["403"]
    hosts_hit: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.headers.get("host") or request.url.host
        hosts_hit.append(host)
        if host == "tracks-cache.dnaforge.com":
            if edge_mode[0] == "403":
                return httpx.Response(403)
            return _serve_bytes_response(tampered_edge, request, etag='"bad"')
        if host == "hgdownload.soe.ucsc.edu":
            return _serve_bytes_response(payload, request, etag='"us-v1"')
        return httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        allowed_hosts=UCSC_REMOTE_RANGE_HOSTS,
        edge_cache_base_url=DEFAULT_EDGE_CACHE_BASE_URL,
    )
    try:
        grant = await service.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/fallback.bw",
            expected_format="bigwig",
            provenance_id="ucsc:edge-403",
        )
        assert grant.source_uri == "https://hgdownload.soe.ucsc.edu/gbdb/hg38/fallback.bw"
        assert hosts_hit == ["tracks-cache.dnaforge.com", "hgdownload.soe.ucsc.edu"]

        edge_mode[0] = "tampered"
        await service.origin_control.reset_origin("https://tracks-cache.dnaforge.com:443")
        data = await service.read(grant.source_token, 65_536, 512)
        assert data == payload[65_536 : 65_536 + 512]
        assert hosts_hit[-1] == "hgdownload.soe.ucsc.edu"
        assert service.replica_stats().rejected_mirrors == 1
    finally:
        await service.aclose()
        await client.aclose()

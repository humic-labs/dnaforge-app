from __future__ import annotations

import asyncio
import socket
from collections.abc import Iterable
from typing import Any

import httpcore
import httpx
import pytest
from fastapi import FastAPI
from httpcore._backends.auto import AutoBackend
from starlette.testclient import TestClient

from src.control_plane.store import ControlPlaneStore
from src.external.origin_control import OriginControlPlane, OriginPolicy
from src.external.public_http import ValidatedOriginPool
from src.external.remote_range import RemoteRangeService
from src.external.service import ExternalResourcesService
from src.routes import external as external_routes
from src.routes.external import router as external_router
from src.security.local_access import LocalAccessMiddleware
from tests.conftest import anonymous_client

BIGWIG_MAGIC = bytes.fromhex("26fc8f88")
SESSION_TOKEN = "phase1-origin-transport-session"


async def _public_resolver(
    _host: str, port: int, *, type: socket.SocketKind
) -> list[tuple]:
    assert type == socket.SOCK_STREAM
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]


class _LoopbackRedirectBackend(httpcore.AsyncNetworkBackend):
    def __init__(self, target_port: int) -> None:
        self._delegate = AutoBackend()
        self._target_port = target_port

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        return await self._delegate.connect_tcp(
            "127.0.0.1",
            self._target_port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise httpcore.ConnectError("unix sockets disabled")

    async def sleep(self, seconds: float) -> None:
        await self._delegate.sleep(seconds)


class _KeepAliveRangeServer:
    def __init__(self, files: dict[str, bytes]) -> None:
        self._files = files
        self.tcp_connections = 0
        self.requests: list[tuple[str, str, dict[str, str]]] = []
        self._server: asyncio.AbstractServer | None = None
        self.port = 0

    async def start(self) -> None:
        self._server = await asyncio.start_server(
            self._handle_client, "127.0.0.1", 0
        )
        sock = self._server.sockets[0]
        self.port = sock.getsockname()[1]

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()

    async def _handle_client(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self.tcp_connections += 1
        try:
            while True:
                request_line = await reader.readline()
                if not request_line:
                    break
                parts = request_line.decode("ascii").strip().split(" ")
                if len(parts) < 2:
                    break
                path = parts[1]
                headers: dict[str, str] = {}
                while True:
                    line = await reader.readline()
                    if not line or line in (b"\r\n", b"\n"):
                        break
                    name, _, value = line.decode("ascii").partition(":")
                    headers[name.strip().lower()] = value.strip()
                byte_range = headers.get("range", "")
                self.requests.append((path, byte_range, headers))
                backing = self._files.get(path)
                if backing is None:
                    response = (
                        b"HTTP/1.1 404 Not Found\r\n"
                        b"Content-Length: 0\r\n"
                        b"Connection: keep-alive\r\n\r\n"
                    )
                    writer.write(response)
                    await writer.drain()
                    continue
                start_text, end_text = byte_range.removeprefix("bytes=").split(
                    "-", maxsplit=1
                )
                start = int(start_text)
                end = min(int(end_text), len(backing) - 1)
                body = backing[start : end + 1]
                header_block = (
                    "HTTP/1.1 206 Partial Content\r\n"
                    f"Content-Range: bytes {start}-{end}/{len(backing)}\r\n"
                    f"Content-Length: {len(body)}\r\n"
                    "Accept-Ranges: bytes\r\n"
                    'ETag: "live-v1"\r\n'
                    "Connection: keep-alive\r\n\r\n"
                ).encode("ascii")
                writer.write(header_block + body)
                await writer.drain()
                if headers.get("connection", "").lower() == "close":
                    break
        except (ConnectionResetError, BrokenPipeError):
            pass
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


@pytest.mark.asyncio
async def test_ucsc_zoom_reads_collapse_into_aligned_pages_and_reuse_persistent_tcp_connections() -> (
    None
):
    file_size = 5 * 1024 * 1024
    files = {
        "/k562.bw": BIGWIG_MAGIC + bytes(range(256)) * ((file_size - 4) // 256) + bytes(4),
        "/a549.bw": BIGWIG_MAGIC + bytes(reversed(range(256))) * ((file_size - 4) // 256) + bytes(4),
        "/adipose.bw": BIGWIG_MAGIC + bytes((i * 7) % 256 for i in range(256)) * ((file_size - 4) // 256) + bytes(4),
    }
    server = _KeepAliveRangeServer(files)
    await server.start()
    backend = _LoopbackRedirectBackend(server.port)
    pool = ValidatedOriginPool(
        resolver=_public_resolver,
        network_backend=backend,
        http2=False,
    )
    client = httpx.AsyncClient()
    service = RemoteRangeService(
        client,
        resolver=_public_resolver,
        network_backend=backend,
        origin_pool=pool,
    )
    try:
        grants = {}
        for path, track_name in (
            ("/k562.bw", "ucsc:hg38:k562"),
            ("/a549.bw", "ucsc:hg38:a549"),
            ("/adipose.bw", "ucsc:hg38:adipose"),
        ):
            grants[path] = await service.admit(
                f"http://hgdownload.soe.ucsc.edu{path}",
                expected_format="bigwig",
                provenance_id=track_name,
            )

        reads = []
        for path in ("/k562.bw", "/a549.bw", "/adipose.bw"):
            grant = grants[path]
            for start, end in (
                (4_140_553, 4_149_001),
                (4_132_237, 4_140_553),
                (4_132_237, 4_149_001),
                (4_130_000, 4_135_000),
                (4_145_000, 4_150_000),
            ):
                reads.append((path, start, end, service.read(grant.source_token, start, end - start)))

        results = await asyncio.gather(*(coro for _, _, _, coro in reads))
        for (path, start, end, _), payload in zip(reads, results, strict=True):
            assert payload == files[path][start:end]

        assert server.tcp_connections <= 2
        assert all(
            headers.get("connection", "").lower() != "close"
            for _, _, headers in server.requests
        )
        page_requests = [
            (path, byte_range)
            for path, byte_range, _ in server.requests
            if byte_range != "bytes=0-63"
        ]
        assert len(page_requests) == 3
        expected_page_start = (4_130_000 // 65_536) * 65_536
        assert all(
            byte_range == f"bytes={expected_page_start}-{expected_page_start + 65_535}"
            for _, byte_range in page_requests
        )
        stats = service.paged_cache_stats()
        assert stats.upstream_fetches == 3
        assert stats.l1_hits + stats.coalesced_pages == 12
    finally:
        await service.aclose()
        await pool.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_origin_circuit_breaker_fast_fails_all_tracks_on_dead_host_while_healthy_origin_continues(
    tmp_path, monkeypatch
) -> None:
    ucsc_blackholed = False
    ucsc_attempts = 0
    s3_body = BIGWIG_MAGIC + bytes(124) + b"encode!!" + bytes(65_536 - 136)
    ucsc_body = BIGWIG_MAGIC + bytes(124) + b"ucscdata" + bytes(131_072 - 136)

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal ucsc_attempts
        host = request.url.host
        byte_range = request.headers["range"]
        if host == "hgdownload.soe.ucsc.edu":
            ucsc_attempts += 1
            if ucsc_blackholed:
                raise httpx.ConnectTimeout("SYN dropped", request=request)
            start, end = (
                int(v) for v in byte_range.removeprefix("bytes=").split("-", maxsplit=1)
            )
            body = ucsc_body[start : end + 1]
            return httpx.Response(
                206,
                content=body,
                headers={
                    "Content-Range": f"bytes {start}-{end}/{len(ucsc_body)}",
                    "ETag": '"ucsc-v1"',
                },
            )
        start, end = (
            int(v) for v in byte_range.removeprefix("bytes=").split("-", maxsplit=1)
        )
        body = s3_body[start : end + 1]
        return httpx.Response(
            206,
            content=body,
            headers={
                "Content-Range": f"bytes {start}-{end}/{len(s3_body)}",
                "ETag": '"s3-v1"',
            },
        )

    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", SESSION_TOKEN)
    monkeypatch.setenv("DNAFORGE_MCP_GRANT_CAPABILITIES", "external-fetch:annotation")
    store = ControlPlaneStore(tmp_path / "phase1-breaker.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = ExternalResourcesService(
        store,
        client=http_client,
        remote_range_resolver=_public_resolver,
    )
    external_routes.set_service(service)
    app = FastAPI()
    app.include_router(external_router)
    app.add_middleware(LocalAccessMiddleware)

    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            headers={"X-DNAForge-Session": SESSION_TOKEN},
        ) as api_client:
            ucsc_grants = []
            for track in ("k562", "a549", "adipose"):
                grant = await service._remote_range.admit(
                    f"https://hgdownload.soe.ucsc.edu/gbdb/hg38/{track}.bw",
                    expected_format="bigwig",
                    provenance_id=f"ucsc:hg38:{track}",
                )
                ucsc_grants.append(grant)
            s3_grant = await service._remote_range.admit(
                "https://encode-public.s3.amazonaws.com/atac1.bigWig",
                expected_format="bigwig",
                provenance_id="ucsc:hg38:atac1",
            )

            ucsc_blackholed = True
            ucsc_attempts_before = ucsc_attempts

            first_fail = await api_client.get(
                "/external/range",
                headers={
                    "Range": "bytes=128-135",
                    "X-DNAForge-Source-Token": ucsc_grants[0].source_token,
                },
            )
            assert first_fail.status_code == 503
            assert first_fail.json()["detail"]["origin_phase"] == "degraded"

            second_fail = await api_client.get(
                "/external/range",
                headers={
                    "Range": "bytes=128-135",
                    "X-DNAForge-Source-Token": ucsc_grants[1].source_token,
                },
            )
            assert second_fail.status_code == 503
            assert second_fail.json()["detail"]["origin_phase"] == "unreachable"
            assert second_fail.json()["detail"]["origin"] == "https://hgdownload.soe.ucsc.edu:443"
            assert "retry-after" in second_fail.headers

            attempts_at_open = ucsc_attempts
            assert attempts_at_open - ucsc_attempts_before == 2

            fast_fail = await api_client.get(
                "/external/range",
                headers={
                    "Range": "bytes=128-135",
                    "X-DNAForge-Source-Token": ucsc_grants[2].source_token,
                },
            )
            assert fast_fail.status_code == 503
            assert ucsc_attempts == attempts_at_open
            detail = fast_fail.json()["detail"]
            assert detail["origin"] == "https://hgdownload.soe.ucsc.edu:443"
            assert detail["origin_phase"] == "unreachable"
            assert detail["failure_class"] == "transient_network"
            assert detail["retry_after_s"] > 0
            assert int(fast_fail.headers["retry-after"]) >= 1

            s3_ok = await api_client.get(
                "/external/range",
                headers={
                    "Range": "bytes=128-135",
                    "X-DNAForge-Source-Token": s3_grant.source_token,
                },
            )
            assert s3_ok.status_code == 206
            assert s3_ok.content == b"encode!!"

            ucsc_blackholed = False
            reset_resp = await api_client.post(
                "/external/origins/reset",
                json={"origin": "https://hgdownload.soe.ucsc.edu"},
            )
            assert reset_resp.status_code == 200

            recovered = await api_client.get(
                "/external/range",
                headers={
                    "Range": "bytes=128-135",
                    "X-DNAForge-Source-Token": ucsc_grants[2].source_token,
                },
            )
            assert recovered.status_code == 206
            assert recovered.content == b"ucscdata"

            health = await api_client.get(
                "/external/origins/health",
                params={"origin": "https://hgdownload.soe.ucsc.edu"},
            )
            assert health.status_code == 200
            assert health.json()["origins"][0]["phase"] == "online"
    finally:
        await service.aclose()
        await http_client.aclose()
        store.close()
        external_routes.set_service(None)  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_range_route_client_disconnect_cancels_upstream_only_when_last_waiter_leaves(
    tmp_path, monkeypatch
) -> None:
    page_body = BIGWIG_MAGIC + bytes(124) + b"abcdefgh" + bytes(131_072 - 136)
    solo_started = asyncio.Event()
    solo_cancelled = asyncio.Event()
    shared_started = asyncio.Event()
    release_shared = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        byte_range = request.headers["range"]
        start, end = (
            int(v) for v in byte_range.removeprefix("bytes=").split("-", maxsplit=1)
        )
        if byte_range == "bytes=0-63":
            return httpx.Response(
                206,
                content=page_body[:64],
                headers={"Content-Range": f"bytes 0-63/{len(page_body)}", "ETag": '"v1"'},
            )
        if start == 0:
            solo_started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                solo_cancelled.set()
                raise
        shared_started.set()
        await release_shared.wait()
        body = page_body[start : end + 1]
        return httpx.Response(
            206,
            content=body,
            headers={
                "Content-Range": f"bytes {start}-{end}/{len(page_body)}",
                "ETag": '"v1"',
            },
        )

    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", SESSION_TOKEN)
    monkeypatch.setenv("DNAFORGE_MCP_GRANT_CAPABILITIES", "external-fetch:annotation")
    store = ControlPlaneStore(tmp_path / "phase1-disconnect.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = ExternalResourcesService(
        store,
        client=http_client,
        remote_range_resolver=_public_resolver,
    )
    external_routes.set_service(service)
    app = FastAPI()
    app.include_router(external_router)
    app.add_middleware(LocalAccessMiddleware)

    def _build_asgi_call(
        *,
        range_header: str,
        token: str,
        disconnect_event: asyncio.Event,
    ) -> tuple[dict[str, Any], Any, Any, list[dict[str, Any]]]:
        scope: dict[str, Any] = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/external/range",
            "raw_path": b"/external/range",
            "query_string": b"",
            "headers": [
                (b"host", b"127.0.0.1:8000"),
                (b"range", range_header.encode("ascii")),
                (b"x-dnaforge-source-token", token.encode("ascii")),
                (b"x-dnaforge-session", SESSION_TOKEN.encode("ascii")),
            ],
            "client": ("127.0.0.1", 50000),
            "server": ("127.0.0.1", 8000),
        }
        sent_request = False
        messages: list[dict[str, Any]] = []

        async def receive() -> dict[str, Any]:
            nonlocal sent_request
            if not sent_request:
                sent_request = True
                return {"type": "http.request", "body": b"", "more_body": False}
            await disconnect_event.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            messages.append(message)

        return scope, receive, send, messages

    try:
        grant = await service._remote_range.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/cancel.bw",
            expected_format="bigwig",
            provenance_id="ucsc:hg38:cancel",
        )

        solo_disconnect = asyncio.Event()
        scope, receive, send, solo_msgs = _build_asgi_call(
            range_header="bytes=128-135",
            token=grant.source_token,
            disconnect_event=solo_disconnect,
        )
        solo_task = asyncio.create_task(app(scope, receive, send))
        await asyncio.wait_for(solo_started.wait(), timeout=2.0)
        solo_disconnect.set()
        await asyncio.wait_for(solo_cancelled.wait(), timeout=2.0)
        await asyncio.wait_for(solo_task, timeout=2.0)
        assert solo_msgs[0]["status"] == 499
        snap = service.origin_health_snapshots("https://hgdownload.soe.ucsc.edu")[0]
        assert snap.active_requests == 0
        assert snap.total_failures == 0

        disc_a = asyncio.Event()
        disc_b = asyncio.Event()
        scope_a, recv_a, send_a, msgs_a = _build_asgi_call(
            range_header="bytes=65536-65543",
            token=grant.source_token,
            disconnect_event=disc_a,
        )
        scope_b, recv_b, send_b, msgs_b = _build_asgi_call(
            range_header="bytes=65540-65547",
            token=grant.source_token,
            disconnect_event=disc_b,
        )
        task_a = asyncio.create_task(app(scope_a, recv_a, send_a))
        await asyncio.wait_for(shared_started.wait(), timeout=2.0)
        task_b = asyncio.create_task(app(scope_b, recv_b, send_b))
        await asyncio.sleep(0.01)

        disc_a.set()
        await asyncio.wait_for(task_a, timeout=2.0)
        assert msgs_a[0]["status"] == 499

        release_shared.set()
        await asyncio.wait_for(task_b, timeout=2.0)
        assert msgs_b[0]["status"] == 206
        body_b = b"".join(
            msg.get("body", b"")
            for msg in msgs_b
            if msg["type"] == "http.response.body"
        )
        assert body_b == page_body[65540:65548]
    finally:
        await service.aclose()
        await http_client.aclose()
        store.close()
        external_routes.set_service(None)  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_range_route_priority_and_track_key_headers_enforce_drr_fairness(
    tmp_path, monkeypatch
) -> None:
    total_size = 8 * 65_536
    file_bytes = BIGWIG_MAGIC + bytes(total_size - 4)
    first_started = asyncio.Event()
    release_first = asyncio.Event()
    served_pages: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        byte_range = request.headers["range"]
        start, end = (
            int(v) for v in byte_range.removeprefix("bytes=").split("-", maxsplit=1)
        )
        if byte_range != "bytes=0-63":
            page_index = start // 65_536
            served_pages.append(page_index)
            if page_index == 0:
                first_started.set()
                await release_first.wait()
            else:
                await asyncio.sleep(0.005)
        body = file_bytes[start : end + 1]
        return httpx.Response(
            206,
            content=body,
            headers={
                "Content-Range": f"bytes {start}-{end}/{total_size}",
                "ETag": '"fair-v1"',
            },
        )

    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", SESSION_TOKEN)
    monkeypatch.setenv("DNAFORGE_MCP_GRANT_CAPABILITIES", "external-fetch:annotation")
    store = ControlPlaneStore(tmp_path / "phase1-drr.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    single_slot = OriginPolicy(
        initial_concurrency=1,
        min_concurrency=1,
        max_concurrency=1,
        pace_per_s=1000.0,
        pace_burst=100.0,
        failure_threshold=3,
        connect_failure_threshold=2,
        base_cooldown_s=10.0,
        max_cooldown_s=300.0,
    )
    service = ExternalResourcesService(
        store,
        client=http_client,
        remote_range_resolver=_public_resolver,
    )
    service._remote_range._origin_control = OriginControlPlane(
        policies={"academic": single_slot},
    )
    external_routes.set_service(service)
    app = FastAPI()
    app.include_router(external_router)
    app.add_middleware(LocalAccessMiddleware)

    try:
        grant = await service._remote_range.admit(
            "https://hgdownload.soe.ucsc.edu/gbdb/hg38/fair.bw",
            expected_format="bigwig",
            provenance_id="ucsc:hg38:fair",
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            headers={"X-DNAForge-Session": SESSION_TOKEN},
        ) as api_client:
            def _fetch(page: int, priority: str, track_key: str):
                start = page * 65_536 + 16
                return asyncio.create_task(
                    api_client.get(
                        "/external/range",
                        headers={
                            "Range": f"bytes={start}-{start + 7}",
                            "X-DNAForge-Source-Token": grant.source_token,
                            "X-DNAForge-Request-Priority": priority,
                            "X-DNAForge-Track-Key": track_key,
                        },
                    )
                )

            blocker = _fetch(0, "core", "init")
            await asyncio.wait_for(first_started.wait(), timeout=2.0)

            t_pref = _fetch(1, "prefetch", "track-p")
            await asyncio.sleep(0.01)
            t_a1 = _fetch(2, "core", "track-a")
            await asyncio.sleep(0.01)
            t_a2 = _fetch(3, "core", "track-a")
            await asyncio.sleep(0.01)
            t_b1 = _fetch(4, "core", "track-b")
            await asyncio.sleep(0.01)

            release_first.set()
            responses = await asyncio.gather(blocker, t_pref, t_a1, t_a2, t_b1)
            assert all(resp.status_code == 206 for resp in responses)
            assert served_pages == [0, 2, 4, 3, 1]
    finally:
        await service.aclose()
        await http_client.aclose()
        store.close()
        external_routes.set_service(None)  # type: ignore[arg-type]


def test_origin_health_reset_and_lifecycle_routes_enforce_session_auth_and_update_state(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", SESSION_TOKEN)
    monkeypatch.setenv("DNAFORGE_MCP_GRANT_CAPABILITIES", "external-fetch:annotation")
    file_bytes = BIGWIG_MAGIC + bytes(124) + b"oksignal" + bytes(2048 - 136)

    def handler(request: httpx.Request) -> httpx.Response:
        byte_range = request.headers["range"]
        start, end = (
            int(v) for v in byte_range.removeprefix("bytes=").split("-", maxsplit=1)
        )
        body = file_bytes[start : end + 1]
        return httpx.Response(
            206,
            content=body,
            headers={
                "Content-Range": f"bytes {start}-{end}/{len(file_bytes)}",
                "ETag": '"v1"',
            },
        )

    store = ControlPlaneStore(tmp_path / "phase1-origins-routes.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = ExternalResourcesService(
        store,
        client=http_client,
        remote_range_resolver=_public_resolver,
    )
    external_routes.set_service(service)
    app = FastAPI()
    app.include_router(external_router)
    app.add_middleware(LocalAccessMiddleware)

    try:
        anon = anonymous_client(app)
        assert anon.get("/external/origins/health").status_code == 401
        assert anon.post("/external/origins/reset", json={}).status_code == 401
        assert (
            anon.post("/external/origins/lifecycle", json={"event": "wake"}).status_code
            == 401
        )

        authed = TestClient(app, headers={"X-DNAForge-Session": SESSION_TOKEN})
        admit = authed.post(
            "/external/indexed-tracks/admit",
            json={
                "source_kind": "url",
                "source": "https://hgdownload.soe.ucsc.edu/gbdb/hg38/test.bw",
                "format_id": "bigwig",
                "provenance_id": "ucsc:hg38:test",
                "granted_capabilities": ["external-fetch:annotation"],
            },
        )
        assert admit.status_code == 200
        token = admit.json()["source_token"]

        read_ok = authed.get(
            "/external/range",
            headers={"Range": "bytes=128-135", "X-DNAForge-Source-Token": token},
        )
        assert read_ok.status_code == 206
        assert read_ok.content == b"oksignal"

        health = authed.get("/external/origins/health")
        assert health.status_code == 200
        body = health.json()
        assert body["origins"][0]["origin"] == "https://hgdownload.soe.ucsc.edu:443"
        assert body["origins"][0]["phase"] == "online"
        assert body["paged_cache"]["upstream_fetches"] == 1

        bad_origin = authed.get(
            "/external/origins/health", params={"origin": "ftp://bad"}
        )
        assert bad_origin.status_code == 422

        offline = authed.post(
            "/external/origins/lifecycle", json={"event": "offline"}
        )
        assert offline.status_code == 200
        assert offline.json()["origins"][0]["phase"] == "offline"

        admit_offline = authed.post(
            "/external/indexed-tracks/admit",
            json={
                "source_kind": "url",
                "source": "https://hgdownload.soe.ucsc.edu/gbdb/hg38/other.bw",
                "format_id": "bigwig",
                "provenance_id": "ucsc:hg38:other",
                "granted_capabilities": ["external-fetch:annotation"],
            },
        )
        assert admit_offline.status_code == 503
        assert admit_offline.json()["detail"]["failure_kind"] == "origin_offline"
        assert admit_offline.json()["detail"]["origin_phase"] == "offline"

        online = authed.post("/external/origins/lifecycle", json={"event": "online"})
        assert online.status_code == 200

        admit_recovered = authed.post(
            "/external/indexed-tracks/admit",
            json={
                "source_kind": "url",
                "source": "https://hgdownload.soe.ucsc.edu/gbdb/hg38/other.bw",
                "format_id": "bigwig",
                "provenance_id": "ucsc:hg38:other",
                "granted_capabilities": ["external-fetch:annotation"],
            },
        )
        assert admit_recovered.status_code == 200
    finally:
        asyncio.run(service.aclose())
        asyncio.run(http_client.aclose())
        store.close()
        external_routes.set_service(None)  # type: ignore[arg-type]


def test_validator_mutation_invalidates_paged_l1_and_returns_409_source_mutated(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", SESSION_TOKEN)
    monkeypatch.setenv("DNAFORGE_MCP_GRANT_CAPABILITIES", "external-fetch:annotation")
    etag = {"value": '"v1"'}
    file_bytes = BIGWIG_MAGIC + bytes(131_072 - 4)

    def handler(request: httpx.Request) -> httpx.Response:
        byte_range = request.headers["range"]
        start, end = (
            int(v) for v in byte_range.removeprefix("bytes=").split("-", maxsplit=1)
        )
        body = file_bytes[start : end + 1]
        return httpx.Response(
            206,
            content=body,
            headers={
                "Content-Range": f"bytes {start}-{end}/{len(file_bytes)}",
                "ETag": etag["value"],
            },
        )

    store = ControlPlaneStore(tmp_path / "phase1-mutate.sqlite3")
    store.initialize()
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    service = ExternalResourcesService(
        store,
        client=http_client,
        remote_range_resolver=_public_resolver,
    )
    external_routes.set_service(service)
    app = FastAPI()
    app.include_router(external_router)
    app.add_middleware(LocalAccessMiddleware)

    try:
        authed = TestClient(app, headers={"X-DNAForge-Session": SESSION_TOKEN})
        admit = authed.post(
            "/external/indexed-tracks/admit",
            json={
                "source_kind": "url",
                "source": "https://hgdownload.soe.ucsc.edu/gbdb/hg38/mutate.bw",
                "format_id": "bigwig",
                "provenance_id": "ucsc:hg38:mutate",
                "granted_capabilities": ["external-fetch:annotation"],
            },
        )
        assert admit.status_code == 200
        token = admit.json()["source_token"]

        page0 = authed.get(
            "/external/range",
            headers={"Range": "bytes=128-135", "X-DNAForge-Source-Token": token},
        )
        assert page0.status_code == 206
        assert service.paged_cache_stats().pinned_pages == 1

        etag["value"] = '"v2"'
        mutated = authed.get(
            "/external/range",
            headers={"Range": "bytes=65536-65543", "X-DNAForge-Source-Token": token},
        )
        assert mutated.status_code == 409
        detail = mutated.json()["detail"]
        assert detail["failure_kind"] == "source_changed"
        assert detail["failure_class"] == "source_mutated"
        assert detail["origin"] == "https://hgdownload.soe.ucsc.edu:443"
        assert service.paged_cache_stats().pinned_pages == 0
        assert (
            service.origin_health_snapshots("https://hgdownload.soe.ucsc.edu")[0].phase
            == "online"
        )
    finally:
        asyncio.run(service.aclose())
        asyncio.run(http_client.aclose())
        store.close()
        external_routes.set_service(None)  # type: ignore[arg-type]

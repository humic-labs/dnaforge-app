from __future__ import annotations

import asyncio
import contextlib
import socket
import struct
import time
from collections.abc import Iterable
from dataclasses import dataclass, field

import httpcore
import httpx
import pytest

from src.external.origin_control import (
    OriginControlPlane,
    OriginPolicy,
    WatchdogBudgets,
)
from src.external.persistent_track_cache import PersistentTrackCache
from src.external.public_http import ValidatedOriginPool
from src.external.remote_range import RemoteRangeService, RemoteRangeSourceError

BIGWIG_MAGIC = bytes.fromhex("26fc8f88")


def _make_bigwig_bytes(size: int = 196_608, tag: bytes = b"V1") -> bytes:
    header = BIGWIG_MAGIC + tag + bytes(64 - 4 - len(tag))
    body = bytes((idx * 29 + 13) % 251 for idx in range(size - 64))
    return header + body


@dataclass
class _ChaosMode:
    kind: str = "ok"
    etag: str = '"chaos-v1"'
    payload: bytes = field(default_factory=_make_bigwig_bytes)
    retry_after_header: str | None = None
    slowloris_delay_s: float = 0.25
    drop_keepalive_after_response: bool = False
    hang_event: asyncio.Event | None = None
    request_count: int = 0
    connection_count: int = 0
    seen_ranges: list[str] = field(default_factory=list)


class _ChaosOriginServer:
    def __init__(self, mode: _ChaosMode | None = None) -> None:
        self.mode = mode or _ChaosMode()
        self._server: asyncio.AbstractServer | None = None
        self._active_writers: set[asyncio.StreamWriter] = set()
        self.port: int = 0

    async def start(self) -> int:
        self._server = await asyncio.start_server(self._handle_client, "127.0.0.1", 0)
        sock = self._server.sockets[0]
        self.port = int(sock.getsockname()[1])
        return self.port

    async def close(self) -> None:
        for writer in list(self._active_writers):
            writer.close()
        self._active_writers.clear()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    def close_all_idle_connections(self) -> None:
        for writer in list(self._active_writers):
            writer.close()

    async def _handle_client(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self.mode.connection_count += 1
        self._active_writers.add(writer)
        try:
            while True:
                try:
                    raw_head = await reader.readuntil(b"\r\n\r\n")
                except (asyncio.IncompleteReadError, ConnectionError, OSError):
                    return
                lines = raw_head.decode("latin-1").split("\r\n")
                if not lines:
                    return
                headers: dict[str, str] = {}
                for line in lines[1:]:
                    if ":" in line:
                        name, value = line.split(":", 1)
                        headers[name.strip().lower()] = value.strip()

                self.mode.request_count += 1
                range_header = headers.get("range", "")
                if range_header:
                    self.mode.seen_ranges.append(range_header)

                kind = self.mode.kind
                if kind == "stall_headers":
                    if self.mode.hang_event is not None:
                        await self.mode.hang_event.wait()
                    else:
                        await asyncio.sleep(30.0)
                    return

                if kind == "503":
                    body = b"Service Unavailable"
                    response = (
                        b"HTTP/1.1 503 Service Unavailable\r\n"
                        b"Content-Length: " + str(len(body)).encode() + b"\r\n"
                        b"Connection: keep-alive\r\n\r\n" + body
                    )
                    writer.write(response)
                    await writer.drain()
                    continue

                if kind == "429":
                    body = b"Too Many Requests"
                    extra = (
                        f"Retry-After: {self.mode.retry_after_header}\r\n".encode()
                        if self.mode.retry_after_header is not None
                        else b""
                    )
                    response = (
                        b"HTTP/1.1 429 Too Many Requests\r\n"
                        + extra
                        + b"Content-Length: "
                        + str(len(body)).encode()
                        + b"\r\nConnection: keep-alive\r\n\r\n"
                        + body
                    )
                    writer.write(response)
                    await writer.drain()
                    continue

                if kind == "captive_portal_html":
                    body = b"<html><body>Please sign in to Wi-Fi</body></html>"
                    response = (
                        b"HTTP/1.1 200 OK\r\n"
                        b"Content-Type: text/html; charset=utf-8\r\n"
                        b"Content-Length: " + str(len(body)).encode() + b"\r\n"
                        b"Connection: keep-alive\r\n\r\n" + body
                    )
                    writer.write(response)
                    await writer.drain()
                    continue

                start, end = _parse_range_header(range_header, len(self.mode.payload))
                chunk = self.mode.payload[start : end + 1]
                head = (
                    f"HTTP/1.1 206 Partial Content\r\n"
                    f"Content-Type: application/octet-stream\r\n"
                    f"Content-Range: bytes {start}-{start + len(chunk) - 1}/{len(self.mode.payload)}\r\n"
                    f"Content-Length: {len(chunk)}\r\n"
                    f"ETag: {self.mode.etag}\r\n"
                    f"Connection: keep-alive\r\n\r\n"
                ).encode("latin-1")

                if kind == "mid_body_rst":
                    writer.write(head + chunk[: max(1, len(chunk) // 4)])
                    await writer.drain()
                    raw_sock = writer.get_extra_info("socket")
                    if raw_sock is not None:
                        with contextlib.suppress(OSError):
                            raw_sock.setsockopt(
                                socket.SOL_SOCKET,
                                socket.SO_LINGER,
                                struct.pack("ii", 1, 0),
                            )
                    writer.transport.abort()
                    return

                if kind == "slowloris":
                    writer.write(head)
                    await writer.drain()
                    for byte_idx in range(0, len(chunk), 4):
                        writer.write(chunk[byte_idx : byte_idx + 4])
                        await writer.drain()
                        await asyncio.sleep(self.mode.slowloris_delay_s)
                    return

                writer.write(head + chunk)
                await writer.drain()

                if self.mode.drop_keepalive_after_response:
                    self.mode.drop_keepalive_after_response = False
                    await asyncio.sleep(0.01)
                    writer.close()
                    return
        except (ConnectionError, OSError, asyncio.CancelledError):
            return
        finally:
            self._active_writers.discard(writer)
            with contextlib.suppress(Exception):
                writer.close()


def _parse_range_header(header: str, total_len: int) -> tuple[int, int]:
    if not header.startswith("bytes="):
        return 0, min(total_len - 1, 63)
    start_s, end_s = header.removeprefix("bytes=").split("-", 1)
    start = int(start_s)
    end = min(total_len - 1, int(end_s))
    return start, end


class _ChaosLoopbackBackend(httpcore.AsyncNetworkBackend):
    def __init__(
        self,
        ip_to_port: dict[str, int],
        *,
        blackhole_ips: set[str] | None = None,
    ) -> None:
        self._delegate = httpcore.AnyIOBackend()
        self._ip_to_port = ip_to_port
        self._blackhole_ips = blackhole_ips if blackhole_ips is not None else set()
        self.attempted_ips: list[str] = []

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[tuple[int, int, int | bytes]] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        self.attempted_ips.append(host)
        if host in self._blackhole_ips:
            await asyncio.sleep(timeout if timeout is not None else 5.0)
            raise httpcore.ConnectTimeout(f"SYN blackhole for {host}")
        mapped_port = self._ip_to_port.get(host)
        if mapped_port is None:
            raise httpcore.ConnectError(f"Unmapped chaos host {host}")
        return await self._delegate.connect_tcp(
            "127.0.0.1",
            mapped_port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[tuple[int, int, int | bytes]] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        return await self._delegate.connect_unix_socket(
            path, timeout=timeout, socket_options=socket_options
        )

    async def sleep(self, seconds: float) -> None:
        await self._delegate.sleep(seconds)


def _fast_policies(
    *,
    connect_s: float = 0.25,
    ttfb_s: float = 0.4,
    idle_read_s: float = 0.12,
    total_s: float = 1.5,
    base_cooldown_s: float = 0.4,
    failure_threshold: int = 2,
) -> dict[str, OriginPolicy]:
    budgets = WatchdogBudgets(
        connect_s=connect_s,
        ttfb_s=ttfb_s,
        idle_read_s=idle_read_s,
        total_s=total_s,
    )
    policy = OriginPolicy(
        initial_concurrency=2,
        min_concurrency=1,
        max_concurrency=4,
        pace_per_s=100.0,
        pace_burst=20.0,
        failure_threshold=failure_threshold,
        connect_failure_threshold=1,
        base_cooldown_s=base_cooldown_s,
        max_cooldown_s=2.0,
        watchdogs=budgets,
    )
    return {
        "academic": policy,
        "cloud_storage": policy,
        "cdn": policy,
        "generic": policy,
    }


def _make_chaos_service(
    host_ips: dict[str, list[str]],
    backend: _ChaosLoopbackBackend,
    *,
    tmp_path=None,
    policies: dict[str, OriginPolicy] | None = None,
    mirror_groups: tuple[tuple[str, ...], ...] = (),
    clock=time.monotonic,
) -> tuple[RemoteRangeService, httpx.AsyncClient]:
    async def resolver(host: str, port: int, *, type: socket.SocketKind = socket.SOCK_STREAM):
        ips = host_ips.get(host.casefold(), [])
        if not ips:
            raise socket.gaierror(socket.EAI_NONAME, f"unknown host {host}")
        records = []
        for ip in ips:
            family = socket.AF_INET6 if ":" in ip else socket.AF_INET
            sockaddr = (ip, port, 0, 0) if family == socket.AF_INET6 else (ip, port)
            records.append((family, type, 0, "", sockaddr))
        return records

    pool = ValidatedOriginPool(
        resolver=resolver,
        network_backend=backend,
        clock=clock,
    )
    control = OriginControlPlane(
        clock=clock,
        policies=policies or _fast_policies(),
        on_flush_origin=pool.flush_origin,
        on_flush_all=pool.flush_all,
    )
    persistent = (
        PersistentTrackCache(tmp_path / "l2-cache", max_bytes=4 * 1024 * 1024)
        if tmp_path is not None
        else None
    )
    client = httpx.AsyncClient()
    service = RemoteRangeService(
        client,
        resolver=resolver,
        clock=clock,
        network_backend=backend,
        origin_pool=pool,
        origin_control=control,
        persistent_cache=persistent,
        mirror_groups=mirror_groups,
    )
    return service, client


@pytest.mark.asyncio
async def test_chaos_syn_blackhole_bounds_connect_latency_and_trips_circuit():
    blackhole_ip = "93.184.216.10"
    backend = _ChaosLoopbackBackend({}, blackhole_ips={blackhole_ip})
    service, client = _make_chaos_service(
        {"blackhole.ucsc.edu": [blackhole_ip]},
        backend,
        policies=_fast_policies(connect_s=0.12, base_cooldown_s=5.0),
    )
    try:
        t0 = time.monotonic()
        with pytest.raises(RemoteRangeSourceError) as exc1:
            await service.admit(
                "http://blackhole.ucsc.edu/track.bw",
                expected_format="bigwig",
                provenance_id="chaos:blackhole",
                allow_any_public_host=True,
            )
        elapsed = time.monotonic() - t0
        assert elapsed < 1.0
        assert exc1.value.retryable is True
        assert exc1.value.origin_phase == "unreachable"

        t1 = time.monotonic()
        with pytest.raises(RemoteRangeSourceError) as exc2:
            await service.admit(
                "http://blackhole.ucsc.edu/track.bw",
                expected_format="bigwig",
                provenance_id="chaos:blackhole-fast-fail",
                allow_any_public_host=True,
            )
        assert (time.monotonic() - t1) < 0.05
        assert exc2.value.origin_phase == "unreachable"
        assert exc2.value.retry_after_s is not None and exc2.value.retry_after_s > 0
    finally:
        await service.aclose()
        await client.aclose()


@pytest.mark.asyncio
async def test_chaos_stale_keepalive_recovers_transparently_without_caller_error():
    payload = _make_bigwig_bytes()
    server = _ChaosOriginServer(_ChaosMode(payload=payload))
    port = await server.start()
    ip = "93.184.216.11"
    backend = _ChaosLoopbackBackend({ip: port})
    service, client = _make_chaos_service({"keepalive.ucsc.edu": [ip]}, backend)
    try:
        grant = await service.admit(
            "http://keepalive.ucsc.edu/signal.bw",
            expected_format="bigwig",
            provenance_id="chaos:keepalive",
            allow_any_public_host=True,
        )
        server.close_all_idle_connections()
        await asyncio.sleep(0.03)

        data = await service.read(grant.source_token, 65_536, 1024)
        assert data == payload[65_536 : 65_536 + 1024]
        snap = service.origin_control.snapshot("http://keepalive.ucsc.edu:80")
        assert snap.phase == "online"
        assert snap.total_failures == 0
    finally:
        await service.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_chaos_mid_body_rst_and_slowloris_never_corrupt_cache(tmp_path):
    payload = _make_bigwig_bytes()
    server = _ChaosOriginServer(_ChaosMode(payload=payload))
    port = await server.start()
    ip = "93.184.216.12"
    backend = _ChaosLoopbackBackend({ip: port})
    service, client = _make_chaos_service(
        {"flaky.ucsc.edu": [ip]},
        backend,
        tmp_path=tmp_path,
        policies=_fast_policies(idle_read_s=0.08, total_s=1.0, failure_threshold=10),
    )
    try:
        grant = await service.admit(
            "http://flaky.ucsc.edu/signal.bw",
            expected_format="bigwig",
            provenance_id="chaos:rst-slow",
            allow_any_public_host=True,
        )

        server.mode.kind = "mid_body_rst"
        with pytest.raises(RemoteRangeSourceError) as rst_exc:
            await service.read(grant.source_token, 65_536, 4096)
        assert rst_exc.value.retryable is True

        server.mode.kind = "slowloris"
        server.mode.slowloris_delay_s = 0.25
        t0 = time.monotonic()
        with pytest.raises(RemoteRangeSourceError) as slow_exc:
            await service.read(grant.source_token, 65_536, 4096)
        assert (time.monotonic() - t0) < 0.7
        assert slow_exc.value.retryable is True

        server.mode.kind = "ok"
        clean_bytes = await service.read(grant.source_token, 65_536, 4096)
        assert clean_bytes == payload[65_536 : 65_536 + 4096]
    finally:
        await service.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_chaos_429_rate_limit_respects_retry_after_and_recovers():
    payload = _make_bigwig_bytes()
    server = _ChaosOriginServer(_ChaosMode(payload=payload))
    port = await server.start()
    ip = "93.184.216.13"
    backend = _ChaosLoopbackBackend({ip: port})
    now = [1000.0]
    service, client = _make_chaos_service(
        {"limited.ucsc.edu": [ip]},
        backend,
        clock=lambda: now[0],
        policies=_fast_policies(base_cooldown_s=2.0),
    )
    try:
        grant = await service.admit(
            "http://limited.ucsc.edu/signal.bw",
            expected_format="bigwig",
            provenance_id="chaos:429",
            allow_any_public_host=True,
        )
        server.mode.kind = "429"
        server.mode.retry_after_header = "4"
        with pytest.raises(RemoteRangeSourceError) as exc1:
            await service.read(grant.source_token, 65_536, 256)
        assert exc1.value.status_code == 429
        assert exc1.value.origin_phase == "rate_limited"
        assert exc1.value.retry_after_s is not None and exc1.value.retry_after_s >= 3.5

        requests_before = server.mode.request_count
        with pytest.raises(RemoteRangeSourceError) as exc2:
            await service.read(grant.source_token, 131_072, 256)
        assert exc2.value.origin_phase == "rate_limited"
        assert server.mode.request_count == requests_before

        now[0] += 5.0
        server.mode.kind = "ok"
        recovered = await service.read(grant.source_token, 131_072, 256)
        assert recovered == payload[131_072 : 131_072 + 256]
        assert service.origin_control.snapshot("http://limited.ucsc.edu:80").phase == "online"
    finally:
        await service.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_chaos_503_storm_isolates_broken_origin_from_healthy_origin():
    payload_ucsc = _make_bigwig_bytes(tag=b"UC")
    payload_s3 = _make_bigwig_bytes(tag=b"S3")
    ucsc_server = _ChaosOriginServer(_ChaosMode(payload=payload_ucsc))
    s3_server = _ChaosOriginServer(_ChaosMode(payload=payload_s3))
    ucsc_port = await ucsc_server.start()
    s3_port = await s3_server.start()

    ucsc_ip = "93.184.216.14"
    s3_ip = "93.184.216.15"
    backend = _ChaosLoopbackBackend({ucsc_ip: ucsc_port, s3_ip: s3_port})
    service, client = _make_chaos_service(
        {"broken.ucsc.edu": [ucsc_ip], "healthy.s3.amazonaws.com": [s3_ip]},
        backend,
        policies=_fast_policies(failure_threshold=2, base_cooldown_s=5.0),
    )
    try:
        grants_ucsc = [
            await service.admit(
                f"http://broken.ucsc.edu/track_{i}.bw",
                expected_format="bigwig",
                provenance_id=f"ucsc:{i}",
                allow_any_public_host=True,
            )
            for i in range(3)
        ]
        grant_s3 = await service.admit(
            "http://healthy.s3.amazonaws.com/atac.bw",
            expected_format="bigwig",
            provenance_id="s3:atac",
            allow_any_public_host=True,
        )

        ucsc_server.mode.kind = "503"
        ucsc_tasks = [
            service.read(g.source_token, 65_536, 512) for g in grants_ucsc
        ]
        s3_task = service.read(grant_s3.source_token, 65_536, 512)

        results = await asyncio.gather(*ucsc_tasks, s3_task, return_exceptions=True)
        assert all(isinstance(item, RemoteRangeSourceError) for item in results[:3])
        assert results[3] == payload_s3[65_536 : 65_536 + 512]
        assert service.origin_control.snapshot("http://broken.ucsc.edu:80").phase == "unreachable"
        assert (
            service.origin_control.snapshot("http://healthy.s3.amazonaws.com:80").phase
            == "online"
        )
    finally:
        await service.aclose()
        await client.aclose()
        await ucsc_server.close()
        await s3_server.close()


@pytest.mark.asyncio
async def test_chaos_captive_portal_html_and_mid_session_mutation_never_poison_cache(tmp_path):
    payload_v1 = _make_bigwig_bytes(tag=b"V1")
    payload_v2 = _make_bigwig_bytes(tag=b"V2")
    server = _ChaosOriginServer(_ChaosMode(payload=payload_v1, etag='"v1"'))
    port = await server.start()
    ip = "93.184.216.16"
    backend = _ChaosLoopbackBackend({ip: port})
    service, client = _make_chaos_service(
        {"portal.ucsc.edu": [ip]},
        backend,
        tmp_path=tmp_path,
        policies=_fast_policies(failure_threshold=10),
    )
    try:
        grant = await service.admit(
            "http://portal.ucsc.edu/signal.bw",
            expected_format="bigwig",
            provenance_id="chaos:portal",
            allow_any_public_host=True,
        )
        page1 = await service.read(grant.source_token, 0, 128)
        assert page1 == payload_v1[:128]
        await service.drain_persistence()

        server.mode.kind = "captive_portal_html"
        with pytest.raises(RemoteRangeSourceError):
            await service.read(grant.source_token, 65_536, 128)

        server.mode.kind = "ok"
        server.mode.payload = payload_v2
        server.mode.etag = '"v2"'
        with pytest.raises(RemoteRangeSourceError) as mut_exc:
            await service.read(grant.source_token, 65_536, 128)
        assert mut_exc.value.failure_kind == "source_changed"
        assert mut_exc.value.retryable is False
        assert service.paged_cache_stats().pinned_pages == 0
        assert service.paged_cache_stats().data_pages == 0
    finally:
        await service.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_chaos_happy_eyeballs_falls_back_from_blackholed_ipv6_to_live_ipv4():
    payload = _make_bigwig_bytes()
    server = _ChaosOriginServer(_ChaosMode(payload=payload))
    port = await server.start()
    dead_v6 = "2606:2800:220:1:248:1893:25c8:1946"
    live_v4 = "93.184.216.17"
    backend = _ChaosLoopbackBackend({live_v4: port}, blackhole_ips={dead_v6})
    service, client = _make_chaos_service(
        {"dualstack.ucsc.edu": [dead_v6, live_v4]},
        backend,
        policies=_fast_policies(connect_s=1.5),
    )
    try:
        grant = await service.admit(
            "http://dualstack.ucsc.edu/signal.bw",
            expected_format="bigwig",
            provenance_id="chaos:dualstack",
            allow_any_public_host=True,
        )
        data = await service.read(grant.source_token, 65_536, 512)
        assert data == payload[65_536 : 65_536 + 512]
        assert dead_v6 in backend.attempted_ips
        assert live_v4 in backend.attempted_ips
    finally:
        await service.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_chaos_lifecycle_hooks_and_client_cancellation_leak_zero_slots():
    payload = _make_bigwig_bytes()
    hang_event = asyncio.Event()
    server = _ChaosOriginServer(_ChaosMode(payload=payload, hang_event=hang_event))
    port = await server.start()
    ip = "93.184.216.18"
    backend = _ChaosLoopbackBackend({ip: port})
    service, client = _make_chaos_service(
        {"lifecycle.ucsc.edu": [ip]},
        backend,
        policies=_fast_policies(ttfb_s=5.0, total_s=10.0),
    )
    try:
        grant = await service.admit(
            "http://lifecycle.ucsc.edu/signal.bw",
            expected_format="bigwig",
            provenance_id="chaos:lifecycle",
            allow_any_public_host=True,
        )

        server.mode.kind = "stall_headers"
        read_task = asyncio.create_task(
            service.read(grant.source_token, 65_536, 512)
        )
        await asyncio.sleep(0.05)
        read_task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await read_task
        await asyncio.sleep(0.02)

        snap_after_cancel = service.origin_control.snapshot("http://lifecycle.ucsc.edu:80")
        assert snap_after_cancel.active_requests == 0
        assert snap_after_cancel.queued_requests == 0

        await service.origin_control.notify_network_change(online=False)
        with pytest.raises(RemoteRangeSourceError) as off_exc:
            await service.read(grant.source_token, 65_536, 512)
        assert off_exc.value.origin_phase == "offline"

        server.mode.kind = "ok"
        await service.origin_control.notify_network_change(online=True)
        await service.origin_control.notify_system_suspend()
        await service.origin_control.notify_system_wake()

        recovered = await service.read(grant.source_token, 65_536, 512)
        assert recovered == payload[65_536 : 65_536 + 512]
        assert service.origin_control.snapshot("http://lifecycle.ucsc.edu:80").phase == "online"
    finally:
        hang_event.set()
        await service.aclose()
        await client.aclose()
        await server.close()


@pytest.mark.asyncio
async def test_chaos_live_tcp_replica_failover_and_tampered_mirror_rejection():
    payload = _make_bigwig_bytes(tag=b"OK")
    tampered_payload = _make_bigwig_bytes(tag=b"XX")

    primary_server = _ChaosOriginServer(_ChaosMode(payload=payload, etag='"us-1"'))
    good_mirror_server = _ChaosOriginServer(_ChaosMode(payload=payload, etag='"eu-1"'))
    bad_mirror_server = _ChaosOriginServer(_ChaosMode(payload=tampered_payload, etag='"bad-1"'))

    primary_port = await primary_server.start()
    good_port = await good_mirror_server.start()
    bad_port = await bad_mirror_server.start()

    ip_primary = "93.184.216.20"
    ip_bad = "93.184.216.21"
    ip_good = "93.184.216.22"
    backend = _ChaosLoopbackBackend(
        {ip_primary: primary_port, ip_bad: bad_port, ip_good: good_port}
    )
    service, client = _make_chaos_service(
        {
            "primary.ucsc.edu": [ip_primary],
            "tampered-mirror.ucsc.edu": [ip_bad],
            "euro-mirror.ucsc.edu": [ip_good],
        },
        backend,
        mirror_groups=(
            ("primary.ucsc.edu", "tampered-mirror.ucsc.edu", "euro-mirror.ucsc.edu"),
        ),
    )
    try:
        grant = await service.admit(
            "http://primary.ucsc.edu/gbdb/hg38/k562.bw",
            expected_format="bigwig",
            provenance_id="chaos:replica",
            allow_any_public_host=True,
        )

        primary_server.mode.kind = "mid_body_rst"
        served = await service.read(grant.source_token, 65_536, 2048)
        assert served == payload[65_536 : 65_536 + 2048]
        stats = service.replica_stats()
        assert stats.rejected_mirrors == 1
        assert stats.verified_mirrors == 1
        assert stats.failovers == 1
    finally:
        await service.aclose()
        await client.aclose()
        await primary_server.close()
        await good_mirror_server.close()
        await bad_mirror_server.close()

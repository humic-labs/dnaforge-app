from __future__ import annotations

import asyncio
import errno
import json
import socket
import ssl
from datetime import datetime, timezone

import httpcore
import httpx
import pytest

from src.external.origin_control import (
    DEFAULT_ORIGIN_POLICIES,
    OriginControlPlane,
    OriginPolicy,
    OriginUnavailableError,
    RequestPriority,
    WatchdogBudgets,
    canonical_origin,
    classify_http_status,
    classify_origin,
    classify_transport_exception,
    parse_retry_after,
)


class _FakeClock:
    def __init__(self, initial: float = 1000.0) -> None:
        self.now = initial

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> float:
        self.now += seconds
        return self.now


def _no_jitter(delay: float) -> float:
    return delay


def test_canonical_origin_normalization_and_classification() -> None:
    assert (
        canonical_origin("https://HGDOWNLOAD.SOE.UCSC.EDU/goldenPath/hg38/bigZips/hg38.2bit")
        == "https://hgdownload.soe.ucsc.edu:443"
    )
    assert canonical_origin("HTTP://Example.COM/path?a=1#frag") == "http://example.com:80"
    assert canonical_origin("https://example.com:8443/x") == "https://example.com:8443"
    assert canonical_origin("https://bücher.example/foo") == "https://xn--bcher-kva.example:443"
    assert canonical_origin("https://[2001:DB8:0:0::1]/data") == "https://[2001:db8::1]:443"
    assert canonical_origin("http://[::1]:9000/track") == "http://[::1]:9000"
    assert canonical_origin("http://127.0.0.1:8080/x") == "http://127.0.0.1:8080"

    with pytest.raises(ValueError):
        canonical_origin("not-a-url")
    with pytest.raises(ValueError):
        canonical_origin("ftp://example.com/file")

    assert classify_origin("https://hgdownload.soe.ucsc.edu/goldenPath/hg38") == "academic"
    assert classify_origin("https://ucsc.edu:443") == "academic"
    assert classify_origin("https://ftp.ebi.ac.uk/pub") == "academic"
    assert classify_origin("https://ftp.ncbi.nlm.nih.gov/genomes") == "academic"
    assert classify_origin("https://data.nih.gov/item") == "academic"
    assert classify_origin("https://rest.ensembl.org/info") == "academic"
    assert classify_origin("https://genomes.stanford.edu/file.bw") == "academic"

    assert classify_origin("https://encode-public.s3.amazonaws.com/file.bigWig") == "cloud_storage"
    assert classify_origin("https://storage.googleapis.com/bucket/file.bam") == "cloud_storage"
    assert classify_origin("https://mybucket.storage.googleapis.com/file.bam") == "cloud_storage"
    assert (
        classify_origin("https://genomics.blob.core.windows.net/container/file.vcf.gz")
        == "cloud_storage"
    )

    assert classify_origin("https://d123456.cloudfront.net/tiles/1") == "cdn"
    assert classify_origin("https://pub-abc.r2.dev/genome.bw") == "cdn"
    assert classify_origin("https://assets.fastly.net/a") == "cdn"
    assert classify_origin("https://cdn.cloudflare.com/b") == "cdn"
    assert classify_origin("https://edge.akamaized.net/c") == "cdn"

    assert classify_origin("https://api.example.org/tracks") == "generic"
    assert classify_origin("https://fakeensembl.org/tracks") == "generic"
    assert classify_origin("https://evilstorage.googleapis.com/tracks") == "generic"
    assert classify_origin("https://[2001:db8::1]:443") == "generic"

    control = OriginControlPlane()
    assert control.policy_for("https://hgdownload.soe.ucsc.edu/x") == DEFAULT_ORIGIN_POLICIES[
        "academic"
    ]
    assert control.policy_for("https://encode-public.s3.amazonaws.com/x") == (
        DEFAULT_ORIGIN_POLICIES["cloud_storage"]
    )
    assert control.policy_for("https://d123.cloudfront.net/x") == DEFAULT_ORIGIN_POLICIES["cdn"]
    assert control.policy_for("https://example.org/x") == DEFAULT_ORIGIN_POLICIES["generic"]


def test_parse_retry_after_delta_http_date_clamping_and_malformed() -> None:
    assert parse_retry_after(None) is None
    assert parse_retry_after("") is None
    assert parse_retry_after("   ") is None
    assert parse_retry_after("not-a-date") is None
    assert parse_retry_after("Tue, 99 Foo 2025 00:00:00 GMT") is None
    assert parse_retry_after("12abc") is None
    assert parse_retry_after("nan") is None
    assert parse_retry_after("inf") is None
    assert parse_retry_after("-inf") is None

    assert parse_retry_after("0") == 0.0
    assert parse_retry_after("15") == 15.0
    assert parse_retry_after("12.5") == 12.5
    assert parse_retry_after(" -7 ") == 0.0
    assert parse_retry_after("999") == 300.0

    target_ts = datetime(2026, 6, 1, 12, 0, 30, tzinfo=timezone.utc).timestamp()
    header = "Mon, 01 Jun 2026 12:00:30 GMT"
    assert parse_retry_after(header, now_wall=target_ts - 45.0) == pytest.approx(45.0)
    assert parse_retry_after(header, now_wall=target_ts + 20.0) == 0.0
    assert parse_retry_after(header, now_wall=target_ts - 600.0) == 300.0
    assert parse_retry_after(
        "Mon, 01 Jun 2026 12:00:30",
        now_wall=target_ts - 12.0,
    ) == pytest.approx(12.0)


def test_http_status_and_transport_exception_classification() -> None:
    assert classify_http_status(429, retry_after="42") == ("rate_limited", 42.0)
    assert classify_http_status(429) == ("rate_limited", None)
    assert classify_http_status(503, retry_after="15") == ("rate_limited", 15.0)
    assert classify_http_status(503) == ("transient_network", None)
    assert classify_http_status(401) == ("auth_required", None)
    assert classify_http_status(403) == ("auth_required", None)
    assert classify_http_status(408) == ("transient_network", None)
    assert classify_http_status(425) == ("transient_network", None)
    assert classify_http_status(500) == ("transient_network", None)
    assert classify_http_status(502, retry_after="5") == ("transient_network", 5.0)
    assert classify_http_status(404) == ("permanent_protocol", None)
    assert classify_http_status(410) == ("permanent_protocol", None)
    assert classify_http_status(416) == ("permanent_protocol", None)
    assert classify_http_status(400) == ("permanent_protocol", None)
    assert classify_http_status(422) == ("permanent_protocol", None)
    assert classify_http_status(200) == ("permanent_protocol", None)

    assert classify_transport_exception(asyncio.CancelledError()) == "cancelled"

    cert_err = ssl.SSLCertVerificationError("certificate verify failed")
    wrapped_cert = httpx.ConnectError("tls failed")
    wrapped_cert.__cause__ = cert_err
    assert classify_transport_exception(wrapped_cert) == "permanent_protocol"
    assert (
        classify_transport_exception(httpx.ConnectError("CERTIFICATE_VERIFY_FAILED"))
        == "permanent_protocol"
    )

    for offline_errno in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN):
        os_err = OSError(offline_errno, "network unreachable")
        wrapped = httpx.ConnectError("connect failed")
        wrapped.__cause__ = os_err
        assert classify_transport_exception(wrapped) == "network_offline"

    eai_again = socket.gaierror(socket.EAI_AGAIN, "temporary dns error")
    wrapped_dns_temp = httpx.ConnectError("dns")
    wrapped_dns_temp.__cause__ = eai_again
    assert classify_transport_exception(wrapped_dns_temp) == "transient_network"

    eai_noname = socket.gaierror(socket.EAI_NONAME, "nxdomain")
    wrapped_dns_perm = httpx.ConnectError("dns")
    wrapped_dns_perm.__cause__ = eai_noname
    assert classify_transport_exception(wrapped_dns_perm) == "permanent_protocol"

    for stale_exc in (
        httpx.RemoteProtocolError("server disconnected"),
        httpx.ReadError("read failed"),
        httpx.WriteError("write failed"),
        httpcore.RemoteProtocolError("server disconnected"),
        httpcore.ReadError("read failed"),
        httpcore.WriteError("write failed"),
        ConnectionResetError("reset by peer"),
        BrokenPipeError("broken pipe"),
    ):
        assert classify_transport_exception(stale_exc, bytes_received=False) == "stale_socket"
        assert classify_transport_exception(stale_exc, bytes_received=True) == "transient_network"

    for transient_exc in (
        httpx.ConnectTimeout("connect timeout"),
        httpx.ReadTimeout("read timeout"),
        httpcore.ConnectTimeout("connect timeout"),
        httpx.ConnectError("refused"),
        httpcore.ConnectError("refused"),
        TimeoutError("timed out"),
    ):
        assert classify_transport_exception(transient_exc) == "transient_network"


async def test_two_connect_timeouts_open_circuit_and_fail_fast_queued_and_new() -> None:
    clock = _FakeClock()
    control = OriginControlPlane(clock=clock, jitter=_no_jitter)
    url = "https://hgdownload.soe.ucsc.edu/goldenPath/hg38/bigZips/hg38.2bit"

    lease1 = await control.acquire(url, priority=RequestPriority.CORE, track_key="t1")
    lease2 = await control.acquire(url, priority=RequestPriority.CORE, track_key="t2")
    assert lease1.watchdogs == WatchdogBudgets()
    assert lease1.watchdogs.connect_s * 2 < 8.0

    queued1 = asyncio.create_task(
        control.acquire(url, priority=RequestPriority.CORE, track_key="t3")
    )
    queued2 = asyncio.create_task(
        control.acquire(url, priority=RequestPriority.PREFETCH, track_key="t4")
    )
    await asyncio.sleep(0)
    assert control.snapshot(url).queued_requests == 2

    clock.advance(lease1.watchdogs.connect_s)
    control.release_failure(
        lease1,
        "transient_network",
        message="connect timeout 1",
        is_connect_failure=True,
    )
    snap_mid = control.snapshot(url)
    assert snap_mid.phase == "degraded"
    assert snap_mid.concurrency_limit == 1
    assert not queued1.done()

    clock.advance(lease2.watchdogs.connect_s)
    control.release_failure(
        lease2,
        "transient_network",
        message="connect timeout 2",
        is_connect_failure=True,
    )

    for task in (queued1, queued2):
        with pytest.raises(OriginUnavailableError) as exc_info:
            await task
        assert exc_info.value.phase == "unreachable"
        assert exc_info.value.failure_class == "transient_network"
        assert exc_info.value.retry_after_s == pytest.approx(10.0)
        assert exc_info.value.status_code == 503

    snap_open = control.snapshot(url)
    assert snap_open.phase == "unreachable"
    assert snap_open.active_requests == 0
    assert snap_open.queued_requests == 0
    assert snap_open.circuit_open_count == 1
    assert snap_open.retry_after_s == pytest.approx(10.0)

    clock.advance(3.0)
    with pytest.raises(OriginUnavailableError) as new_exc:
        await control.acquire(url)
    assert new_exc.value.phase == "unreachable"
    assert new_exc.value.retry_after_s == pytest.approx(7.0)

    payload = snap_open.to_dict()
    assert json.loads(json.dumps(payload))["origin"] == "https://hgdownload.soe.ucsc.edu:443"
    assert len(control.snapshots()) == 1


async def test_half_open_single_probe_success_failure_backoff_and_cancel() -> None:
    clock = _FakeClock()
    control = OriginControlPlane(clock=clock, jitter=_no_jitter)
    origin = "https://hgdownload.soe.ucsc.edu/file.bw"

    for _ in range(2):
        lease = await control.acquire(origin)
        control.release_failure(lease, "transient_network", is_connect_failure=True)
    assert control.snapshot(origin).phase == "unreachable"
    assert control.snapshot(origin).retry_after_s == pytest.approx(10.0)

    clock.advance(10.0)
    probe1 = await control.acquire(origin)
    assert probe1.is_probe is True
    assert control.snapshot(origin).phase == "probing"

    with pytest.raises(OriginUnavailableError) as concurrent_exc:
        await control.acquire(origin)
    assert concurrent_exc.value.phase == "probing"
    assert concurrent_exc.value.retry_after_s == pytest.approx(1.0)

    control.release_failure(probe1, "cancelled")
    assert control.snapshot(origin).phase == "unreachable"
    probe_retry = await control.acquire(origin)
    assert probe_retry.is_probe is True

    control.release_failure(probe_retry, "transient_network", message="still unreachable")
    snap_reopened = control.snapshot(origin)
    assert snap_reopened.phase == "unreachable"
    assert snap_reopened.circuit_open_count == 2
    assert snap_reopened.retry_after_s == pytest.approx(20.0)

    clock.advance(19.0)
    with pytest.raises(OriginUnavailableError) as still_cooling:
        await control.acquire(origin)
    assert still_cooling.value.retry_after_s == pytest.approx(1.0)

    clock.advance(1.0)
    probe2 = await control.acquire(origin)
    assert probe2.is_probe is True
    control.release_success(probe2, rtt_ms=40.0, protocol="h2")

    snap_online = control.snapshot(origin)
    assert snap_online.phase == "online"
    assert snap_online.concurrency_limit == 1
    assert snap_online.consecutive_failures == 0
    assert snap_online.retry_after_s is None
    assert snap_online.protocol == "h2"
    assert snap_online.ewma_rtt_ms == pytest.approx(40.0)


async def test_rate_limited_pauses_origin_halves_aimd_and_ramps_back_up() -> None:
    clock = _FakeClock()
    control = OriginControlPlane(clock=clock, jitter=_no_jitter)
    origin = "https://encode-public.s3.amazonaws.com/dataset.bw"

    assert control.snapshot(origin).concurrency_limit == 8
    lease = await control.acquire(origin)
    lease_fillers = [await control.acquire(origin) for _ in range(7)]
    queued_waiter = asyncio.create_task(control.acquire(origin))
    await asyncio.sleep(0)
    assert control.snapshot(origin).queued_requests == 1

    control.release_failure(lease, "rate_limited", retry_after_s=30.0, message="HTTP 429")
    with pytest.raises(OriginUnavailableError) as waiter_exc:
        await queued_waiter
    assert waiter_exc.value.phase == "rate_limited"
    assert waiter_exc.value.failure_class == "rate_limited"
    assert waiter_exc.value.retry_after_s == pytest.approx(30.0)

    for filler in lease_fillers:
        control.release_success(filler, rtt_ms=25.0)

    snap_rl = control.snapshot(origin)
    assert snap_rl.phase == "rate_limited"
    assert snap_rl.concurrency_limit == 4
    assert snap_rl.retry_after_s == pytest.approx(30.0)

    clock.advance(10.0)
    with pytest.raises(OriginUnavailableError) as blocked:
        await control.acquire(origin)
    assert blocked.value.phase == "rate_limited"
    assert blocked.value.retry_after_s == pytest.approx(20.0)

    clock.advance(20.0)
    probe = await control.acquire(origin)
    assert probe.is_probe is True
    control.release_success(probe, rtt_ms=20.0)
    assert control.snapshot(origin).phase == "online"
    assert control.snapshot(origin).concurrency_limit == 1

    for _ in range(4):
        clock.advance(1.0)
        item = await control.acquire(origin)
        control.release_success(item, rtt_ms=20.0)
    assert control.snapshot(origin).concurrency_limit == 2

    for _ in range(3):
        clock.advance(1.0)
        item = await control.acquire(origin)
        control.release_success(item, rtt_ms=20.0)
    clock.advance(1.0)
    spiked = await control.acquire(origin)
    control.release_success(spiked, rtt_ms=300.0)
    assert control.snapshot(origin).concurrency_limit == 2

    for _ in range(12):
        clock.advance(1.0)
        item = await control.acquire(origin)
        control.release_success(item, rtt_ms=20.0)
    assert control.snapshot(origin).concurrency_limit >= 3


async def test_non_breaker_failures_and_stale_socket_never_trip_circuit() -> None:
    clock = _FakeClock()
    control = OriginControlPlane(clock=clock, jitter=_no_jitter)
    origin = "https://hgdownload.soe.ucsc.edu/missing.bw"

    non_tripping = [
        "permanent_protocol",
        "auth_required",
        "source_mutated",
        "cancelled",
        "stale_socket",
    ]
    for _ in range(3):
        for failure_class in non_tripping:
            clock.advance(1.0)
            lease = await control.acquire(origin)
            control.release_failure(lease, failure_class)
            control.release_failure(lease, failure_class)

    control.record_stale_socket_retry(origin)

    snap = control.snapshot(origin)
    assert snap.phase == "online"
    assert snap.circuit_open_count == 0
    assert snap.consecutive_failures == 0
    assert snap.total_failures == 0
    assert snap.concurrency_limit == 2
    assert snap.stale_socket_retries == 4
    assert snap.total_requests == 15


async def test_rolling_window_transient_failures_age_out() -> None:
    clock = _FakeClock()
    control = OriginControlPlane(clock=clock, jitter=_no_jitter)
    origin = "https://hgdownload.soe.ucsc.edu/slow.bw"

    for offset in (0.0, 4.0, 11.0):
        clock.now = 1000.0 + offset
        lease = await control.acquire(origin)
        control.release_failure(lease, "transient_network", is_connect_failure=False)

    assert control.snapshot(origin).phase == "degraded"
    assert control.snapshot(origin).circuit_open_count == 0

    clock.now = 1012.0
    lease = await control.acquire(origin)
    control.release_failure(lease, "transient_network", is_connect_failure=False)
    assert control.snapshot(origin).phase == "unreachable"
    assert control.snapshot(origin).circuit_open_count == 1


async def test_cross_track_drr_priority_fairness_and_cancel_zero_leak() -> None:
    clock = _FakeClock()
    single_slot_policy = OriginPolicy(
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
    control = OriginControlPlane(
        clock=clock,
        jitter=_no_jitter,
        policies={"generic": single_slot_policy},
    )
    origin = "https://example.org/data.bw"

    holder = await control.acquire(origin, priority=RequestPriority.CORE, track_key="init")
    order: list[str] = []

    async def worker(label: str, priority: RequestPriority, track_key: str) -> None:
        lease = await control.acquire(origin, priority=priority, track_key=track_key)
        order.append(label)
        await asyncio.sleep(0)
        control.release_success(lease)

    tasks = [
        asyncio.create_task(worker("prefetch-1", RequestPriority.PREFETCH, "track-p")),
        asyncio.create_task(worker("a-1", RequestPriority.CORE, "track-a")),
        asyncio.create_task(worker("a-2", RequestPriority.CORE, "track-a")),
        asyncio.create_task(worker("a-3", RequestPriority.CORE, "track-a")),
        asyncio.create_task(worker("b-1", RequestPriority.CORE, "track-b")),
        asyncio.create_task(worker("b-2", RequestPriority.CORE, "track-b")),
    ]
    cancelled_task = asyncio.create_task(
        worker("b-cancel", RequestPriority.CORE, "track-b")
    )
    await asyncio.sleep(0)
    assert control.snapshot(origin).queued_requests == 7

    cancelled_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await cancelled_task
    assert control.snapshot(origin).queued_requests == 6

    control.release_success(holder)
    await asyncio.gather(*tasks)

    assert order == ["a-1", "b-1", "a-2", "b-2", "a-3", "prefetch-1"]
    snap = control.snapshot(origin)
    assert snap.active_requests == 0
    assert snap.queued_requests == 0


async def test_cancellation_during_pace_wait_and_post_handoff_leaks_zero_slots() -> None:
    clock = _FakeClock()
    pace_started = asyncio.Event()
    pace_gate = asyncio.Event()

    async def blocking_sleep(seconds: float) -> None:
        assert seconds > 0.0
        pace_started.set()
        await pace_gate.wait()

    tight_policy = OriginPolicy(
        initial_concurrency=1,
        min_concurrency=1,
        max_concurrency=1,
        pace_per_s=2.0,
        pace_burst=1.0,
        failure_threshold=3,
        connect_failure_threshold=2,
        base_cooldown_s=10.0,
        max_cooldown_s=300.0,
    )
    control = OriginControlPlane(
        clock=clock,
        jitter=_no_jitter,
        policies={"generic": tight_policy},
        sleep=blocking_sleep,
    )
    origin = "https://example.org/paced.bw"

    first = await control.acquire(origin)
    control.release_success(first)

    paced_task = asyncio.create_task(control.acquire(origin))
    await pace_started.wait()
    assert control.snapshot(origin).active_requests == 1
    paced_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await paced_task
    assert control.snapshot(origin).active_requests == 0

    clock.advance(5.0)
    holder = await control.acquire(origin)
    handed_off_task = asyncio.create_task(control.acquire(origin))
    await asyncio.sleep(0)
    control.release_success(holder)
    handed_off_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await handed_off_task
    assert control.snapshot(origin).active_requests == 0
    assert control.snapshot(origin).queued_requests == 0

    clock.advance(1.0)
    final = await control.acquire(origin)
    control.release_success(final)
    assert control.snapshot(origin).active_requests == 0


async def test_lifecycle_hooks_suspend_wake_network_change_and_reset_origin() -> None:
    clock = _FakeClock()
    flushed_all = 0
    flushed_origins: list[str] = []

    async def on_flush_all() -> None:
        nonlocal flushed_all
        flushed_all += 1

    async def on_flush_origin(origin: str) -> None:
        flushed_origins.append(origin)

    control = OriginControlPlane(
        clock=clock,
        jitter=_no_jitter,
        on_flush_all=on_flush_all,
        on_flush_origin=on_flush_origin,
    )
    origin_a = "https://hgdownload.soe.ucsc.edu/a.bw"
    origin_b = "https://example.org/b.bw"

    l1 = await control.acquire(origin_a)
    l2 = await control.acquire(origin_a)
    await control.notify_system_suspend()
    control.release_failure(l1, "transient_network", is_connect_failure=True)
    control.release_failure(l2, "transient_network", is_connect_failure=True)
    assert control.snapshot(origin_a).phase == "online"
    assert control.snapshot(origin_a).total_failures == 0
    assert control.snapshot(origin_a).circuit_open_count == 0

    await control.notify_system_wake()
    assert flushed_all == 1

    for _ in range(2):
        lease = await control.acquire(origin_a)
        control.release_failure(lease, "transient_network", is_connect_failure=True)
    assert control.snapshot(origin_a).phase == "unreachable"
    assert control.snapshot(origin_a).retry_after_s == pytest.approx(10.0)

    await control.notify_system_wake()
    assert flushed_all == 2
    wake_probe = await control.acquire(origin_a)
    assert wake_probe.is_probe is True
    control.release_success(wake_probe)
    assert control.snapshot(origin_a).phase == "online"

    active_b = [await control.acquire(origin_b) for _ in range(4)]
    queued_b = asyncio.create_task(control.acquire(origin_b))
    await asyncio.sleep(0)
    assert control.snapshot(origin_b).queued_requests == 1

    await control.notify_network_change(online=False)
    assert flushed_all == 3
    with pytest.raises(OriginUnavailableError) as offline_waiter:
        await queued_b
    assert offline_waiter.value.phase == "offline"
    assert offline_waiter.value.failure_class == "network_offline"
    assert offline_waiter.value.retry_after_s is None

    with pytest.raises(OriginUnavailableError) as offline_new:
        await control.acquire(origin_a)
    assert offline_new.value.phase == "offline"
    assert offline_new.value.retry_after_s is None

    for lease in active_b:
        control.release_failure(lease, "network_offline")

    await control.notify_network_change(online=True)
    assert flushed_all == 4
    online_probe = await control.acquire(origin_b)
    assert online_probe.is_probe is True
    control.release_success(online_probe)
    assert control.snapshot(origin_b).phase == "online"

    online_probe_a = await control.acquire(origin_a)
    assert online_probe_a.is_probe is True
    control.release_success(online_probe_a)
    assert control.snapshot(origin_a).phase == "online"

    for _ in range(2):
        lease = await control.acquire(origin_a)
        control.release_failure(lease, "transient_network", is_connect_failure=True)
    assert control.snapshot(origin_a).phase == "unreachable"
    assert control.snapshot(origin_a).retry_after_s == pytest.approx(10.0)

    await control.reset_origin(origin_a)
    assert flushed_origins == ["https://hgdownload.soe.ucsc.edu:443"]
    manual_probe = await control.acquire(origin_a)
    assert manual_probe.is_probe is True
    control.release_success(manual_probe)
    assert control.snapshot(origin_a).phase == "online"

    for _ in range(2):
        lease = await control.acquire(origin_a)
        control.release_failure(lease, "transient_network", is_connect_failure=True)
    assert control.snapshot(origin_a).phase == "unreachable"
    await control.reset_origin(None)
    assert flushed_all == 5
    reset_all_probe = await control.acquire(origin_a)
    assert reset_all_probe.is_probe is True
    control.release_success(reset_all_probe)
    assert control.snapshot(origin_a).phase == "online"
